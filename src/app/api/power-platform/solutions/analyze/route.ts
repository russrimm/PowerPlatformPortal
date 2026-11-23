/**
 * Exports a solution from Dataverse and analyzes it.
 *
 * `POST /api/power-platform/solutions/analyze`
 *
 * Request:  `{ instanceUrl, solutionName, solutionDisplayName?, managed? }`
 * Response: {@link SolutionAnalysisResponse}
 *
 * Extraction, deterministic analysis, and the AI summary all live in
 * `@/lib/power-platform/solution-analysis` so this route and the upload route
 * produce identical reports. See `./upload/route.ts` for the upload entry point.
 */

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { UNAUTHORIZED_RESPONSE, requireCsrf, requirePermission, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getServerTokens } from '@/lib/getServerToken'
import { analyzeSolutionArchive } from '@/lib/power-platform/solution-analysis'
import { runBeforeDeadline } from '@/lib/power-platform/solution-analysis/deadline'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { parseRetryAfter, sleep } from '@/lib/graphFetch'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import { normalizeDataverseUrl } from '@/lib/validators'
import { DataverseSolutionAnalysisSchema } from '@/lib/schemas/dataverseSolutions'
import { GuidSchema } from '@/lib/schemas/primitives'
import { logger } from '@/lib/logger'

export const maxDuration = 600

// Reserve at least 330 seconds for analysis and 30 seconds for the response.
const EXPORT_BUDGET_MS = 240_000
const ANALYSIS_DEADLINE_MS = 570_000

/** Poll cadence for the async export operation. */
const POLL_INTERVAL_MS = 5_000
const MAX_POLL_ATTEMPTS = 120

/** Dataverse `asyncoperation` terminal state and success status. */
const ASYNC_STATE_COMPLETED = 3
const ASYNC_STATUS_SUCCEEDED = 30

const ExportJobSchema = z.object({
  AsyncOperationId: GuidSchema,
  ExportJobId: GuidSchema,
})
const ExportStatusSchema = z.object({
  statecode: z.number().int(),
  statuscode: z.number().int(),
})
const ExportDownloadSchema = z.object({
  ExportSolutionFile: z.base64().min(1),
})

interface ExportRequest {
  instanceUrl: string
  solutionName: string
  managed: boolean
  token: string
  signal: AbortSignal
}

class ExportError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'ExportError'
  }
}

function dataverseHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'OData-MaxVersion': '4.0',
    'OData-Version': '4.0',
  }
}

async function readExportJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ExportError('Dataverse returned an invalid JSON export response.', 502)
    }
    throw error
  }
}

/**
 * Downloads the solution ZIP.
 *
 * ExportSolutionAsync returns two distinct IDs: AsyncOperationId for polling
 * and ExportJobId for DownloadSolutionExportData. ExportSolution is synchronous
 * and does not return an async operation.
 */
async function exportSolution({
  instanceUrl,
  solutionName,
  managed,
  token,
  signal,
}: ExportRequest): Promise<Buffer> {
  signal.throwIfAborted()
  const exportRes = await fetch(`${instanceUrl}/api/data/v9.2/ExportSolutionAsync`, {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { ...dataverseHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      SolutionName: solutionName,
      Managed: managed,
    }),
  })

  if (!exportRes.ok) {
    throw new ExportError(
      `Export initiation failed (HTTP ${exportRes.status}).`,
      exportRes.status,
    )
  }

  const exportData = ExportJobSchema.safeParse(await readExportJson(exportRes))
  if (!exportData.success) {
    throw new ExportError('Export response did not contain valid operation and export job IDs.', 502)
  }

  const { AsyncOperationId: asyncOperationId, ExportJobId: exportJobId } = exportData.data

  logger.debug('[Solution Analyze] Export running asynchronously, operation %s', asyncOperationId)

  let lastStatus: number | null = null
  let lastError: string | null = null
  let pollDelay = POLL_INTERVAL_MS
  const startedAt = Date.now()

  for (let attempt = 1; attempt <= MAX_POLL_ATTEMPTS; attempt += 1) {
    await sleep(pollDelay, signal)
    signal.throwIfAborted()
    pollDelay = POLL_INTERVAL_MS

    const statusRes = await fetch(
      `${instanceUrl}/api/data/v9.2/asyncoperations(${asyncOperationId})?$select=statecode,statuscode`,
      { headers: dataverseHeaders(token), redirect: 'error', cache: 'no-store', signal },
    )

    if (!statusRes.ok) {
      lastError = `Status check failed (HTTP ${statusRes.status}).`
      if (statusRes.status !== 408 && statusRes.status !== 429 && statusRes.status < 500) {
        throw new ExportError(lastError, statusRes.status)
      }
      pollDelay = Math.max(POLL_INTERVAL_MS, parseRetryAfter(statusRes.headers.get('Retry-After')) ?? 0)
      logger.warn('[Solution Analyze] %s (attempt %d)', lastError, attempt)
      continue
    }

    const statusData = ExportStatusSchema.safeParse(await readExportJson(statusRes))
    if (!statusData.success) {
      throw new ExportError('Export status response was invalid.', 502)
    }
    const status = statusData.data
    lastStatus = status.statuscode

    if (status.statecode !== ASYNC_STATE_COMPLETED) continue

    if (status.statuscode !== ASYNC_STATUS_SUCCEEDED) {
      throw new ExportError(`Export did not succeed (status ${status.statuscode}).`, 502)
    }

    signal.throwIfAborted()
    logger.debug('[Solution Analyze] Export completed after %d seconds', (Date.now() - startedAt) / 1000)

    const downloadRes = await fetch(
      `${instanceUrl}/api/data/v9.2/DownloadSolutionExportData`,
      {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { ...dataverseHeaders(token), 'Content-Type': 'application/json' },
        body: JSON.stringify({ ExportJobId: exportJobId }),
      },
    )

    if (!downloadRes.ok) {
      throw new ExportError(
        `Download failed (HTTP ${downloadRes.status}).`,
        downloadRes.status,
      )
    }

    const downloadData = ExportDownloadSchema.safeParse(await readExportJson(downloadRes))
    if (!downloadData.success) {
      throw new ExportError('Download response did not contain a solution file.', 502)
    }
    return Buffer.from(downloadData.data.ExportSolutionFile, 'base64')
  }

  const elapsedMinutes = ((MAX_POLL_ATTEMPTS * POLL_INTERVAL_MS) / 60_000).toFixed(1)
  throw new ExportError(
    `Export timed out after ${elapsedMinutes} minutes. Last status: ${lastStatus ?? 'unknown'}${lastError ? `. ${lastError}` : ''}`,
    408,
  )
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const csrfFailure = requireCsrf(request)
  if (csrfFailure) return csrfFailure

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const startedAt = Date.now()
  let stage: 'request' | 'export' | 'analysis' = 'request'
  try {
    const parsed = DataverseSolutionAnalysisSchema.safeParse(await request.json())
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid solution analysis request.' },
        { status: 400 },
      )
    }

    const { solutionName, solutionDisplayName, managed } = parsed.data
    // Environment metadata may contain a trailing slash. Normalize before
    // token acquisition and every API call, not just URL validation.
    const instanceUrl = normalizeDataverseUrl(parsed.data.instanceUrl)
    if (!instanceUrl) {
      return NextResponse.json(
        { success: false, error: 'Invalid instanceUrl. Expected a canonical Dataverse URL.' },
        { status: 400 },
      )
    }

    logger.debug(
      '[Solution Analyze] Exporting %s (%s)',
      solutionName,
      managed ? 'managed' : 'unmanaged',
    )

    stage = 'export'
    const fileName = `${solutionName}${managed ? '_managed' : ''}.zip`
    const buffer = await runBeforeDeadline(
      startedAt + EXPORT_BUDGET_MS,
      new ExportError('The Dataverse export exceeded the four-minute analysis export budget.', 408),
      async (signal) => {
        const { accessToken, idToken, refreshToken } = await getServerTokens()
        signal.throwIfAborted()
        const token = await getDataverseDelegatedToken({
          userAccessToken: accessToken,
          userIdToken: idToken,
          refreshToken,
          instanceUrl,
        })
        signal.throwIfAborted()
        if (!token) throw new DelegatedAuthRequiredError('obo_failed')
        return exportSolution({ instanceUrl, solutionName, managed, token, signal })
      },
    )

    logger.debug(
      '[Solution Analyze] Downloaded %s (%s MB)',
      fileName,
      (buffer.length / 1024 / 1024).toFixed(2),
    )

    stage = 'analysis'
    const result = await analyzeSolutionArchive(buffer, {
      source: 'dataverse-export',
      fileName,
      deadline: startedAt + ANALYSIS_DEADLINE_MS,
    })

    return NextResponse.json({
      ...result,
      metadata: {
        ...result.metadata,
        // Flattened for the existing environments AnalysisModal.
        solutionName,
        solutionDisplayName: solutionDisplayName || solutionName,
        managed,
        filename: fileName,
        size: buffer.length,
        version: result.metadata.manifest.version,
        publisher: result.metadata.manifest.publisher,
      },
    })
  } catch (error) {
    if (stage === 'request' && error instanceof SyntaxError) {
      return toClientError(error, {
        fallback: 'Invalid solution analysis request.',
        status: 400,
        extra: { success: false },
        logPrefix: 'Solution Analyze',
      })
    }

    if (stage === 'export') {
      return toClientError(error, {
        fallback: error instanceof ExportError && error.status === 408
          ? 'The export exceeded the four-minute analysis export budget. Export the solution in Power Apps and upload the ZIP for analysis.'
          : error instanceof ExportError && error.status === 400
            ? 'Dataverse rejected the solution export. Only unmanaged source solutions can be exported, not installed managed solutions or the Default Solution. Try exporting in Power Apps or upload an existing solution ZIP for analysis.'
            : 'Could not export the solution from Dataverse. Try exporting in Power Apps or upload an existing solution ZIP for analysis.',
        extra: { success: false, stage: 'export' },
        logPrefix: 'Solution Analyze',
      })
    }

    return toClientError(error, {
      fallback: 'Failed to analyze solution',
      extra: { success: false },
      logPrefix: 'Solution Analyze',
    })
  }
}
