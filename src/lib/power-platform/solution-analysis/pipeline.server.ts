import 'server-only'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { fetchWithTimeout, isUpstreamTimeoutError } from '@/lib/fetchWithTimeout'
import { sleep } from '@/lib/graphFetch'
import { GuidSchema } from '@/lib/schemas/primitives'
import { resolveTenantSolutionEnvironment } from '@/lib/tenants/solutions'
import { z } from 'zod'
import { analyzeMetadataOnly, analyzeSolutionArchive } from './index'
import { readLiveMetadata, type LiveReadResult } from './live-metadata.server'
import type { SolutionAnalysisResponse } from './types'

/**
 * Orchestrates one read-only solution analysis for a selected tenant,
 * environment and solution.
 *
 * Calls made (all with the signed-in user's delegated token, redirects refused,
 * origin taken from fresh environment discovery, never from the browser):
 *
 *   - metadata reads: see `live-metadata.server.ts`
 *   - package (optional, unmanaged solutions only):
 *       POST ExportSolutionAsync        { SolutionName, Managed: false }
 *       GET  asyncoperations(<id>)      ?$select=statecode,statuscode  (poll)
 *       POST DownloadSolutionExportData { ExportJobId }
 *
 * The export creates a Dataverse export job and downloads the package; it does
 * not change the solution. Nothing is imported, published or deleted.
 */

export type AnalysisStage = 'connect' | 'metadata' | 'export' | 'analyze' | 'done'

export interface PipelineInput {
  tenantId: string
  environmentId: string
  solutionId: string
  includePackage: boolean
  signal: AbortSignal
  onStage: (stage: AnalysisStage, detail: string) => void
  /** Absolute deadline (epoch ms) for the whole run. */
  deadline: number
}

export class ExportUnavailableError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'ExportUnavailableError'
  }
}

const EXPORT_BUDGET_MS = 240_000
const POLL_INTERVAL_MS = 5_000
const MAX_POLLS = 48
const MAX_PACKAGE_BYTES = 100 * 1024 * 1024
const MAX_RESPONSE_BYTES = Math.ceil((MAX_PACKAGE_BYTES * 4) / 3) + 4096
const ASYNC_COMPLETED = 3
const ASYNC_SUCCEEDED = 30

const ExportJob = z.object({ AsyncOperationId: GuidSchema, ExportJobId: GuidSchema })
const ExportStatus = z.object({ statecode: z.number().int(), statuscode: z.number().int() })
const ExportDownload = z.object({ ExportSolutionFile: z.base64().min(1) })

function headers(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'OData-MaxVersion': '4.0',
    'OData-Version': '4.0',
    'Content-Type': 'application/json',
  }
}

/** Reads a body but stops at the byte cap so a hostile response cannot exhaust memory. */
async function readBounded(response: Response, maxBytes: number): Promise<string> {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw new ExportUnavailableError('The package is larger than the supported size.', 413)
  }
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new ExportUnavailableError('The package is larger than the supported size.', 413)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

async function post<T>(origin: string, path: string, token: string, body: object, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
  const response = await fetchWithTimeout(`${origin}/api/data/v9.2/${path}`, {
    method: 'POST', redirect: 'error', cache: 'no-store', signal, headers: headers(token), body: JSON.stringify(body),
  }, { timeoutMs: 120_000 })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new ExportUnavailableError('Dataverse did not accept the export request.', response.status)
  }
  const parsed = schema.safeParse(JSON.parse(await readBounded(response, MAX_RESPONSE_BYTES)))
  if (!parsed.success) throw new ExportUnavailableError('Dataverse returned an unexpected export response.', 502)
  return parsed.data
}

async function exportPackage(origin: string, token: string, uniqueName: string, signal: AbortSignal, deadline: number): Promise<Buffer> {
  const job = await post(origin, 'ExportSolutionAsync', token, { SolutionName: uniqueName, Managed: false }, ExportJob, signal)
  const stop = Math.min(deadline, Date.now() + EXPORT_BUDGET_MS)
  for (let attempt = 0; attempt < MAX_POLLS && Date.now() < stop; attempt += 1) {
    await sleep(POLL_INTERVAL_MS, signal)
    signal.throwIfAborted()
    const response = await fetchWithTimeout(
      `${origin}/api/data/v9.2/asyncoperations(${job.AsyncOperationId})?$select=statecode,statuscode`,
      { redirect: 'error', cache: 'no-store', signal, headers: headers(token) },
      { timeoutMs: 30_000 },
    )
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      if (response.status === 408 || response.status === 429 || response.status >= 500) continue
      throw new ExportUnavailableError('The export status could not be read.', response.status)
    }
    const status = ExportStatus.safeParse(JSON.parse(await readBounded(response, 64 * 1024)))
    if (!status.success) throw new ExportUnavailableError('Dataverse returned an unexpected export status.', 502)
    if (status.data.statecode !== ASYNC_COMPLETED) continue
    if (status.data.statuscode !== ASYNC_SUCCEEDED) throw new ExportUnavailableError('The export did not succeed.', 502)
    const file = await post(origin, 'DownloadSolutionExportData', token, { ExportJobId: job.ExportJobId }, ExportDownload, signal)
    return Buffer.from(file.ExportSolutionFile, 'base64')
  }
  throw new ExportUnavailableError('The export did not finish within the time budget.', 408)
}

function skipReason(result: LiveReadResult): string | null {
  const name = result.uniqueName ?? ''
  if (result.isManaged === true) {
    return 'This is an installed managed solution. Dataverse does not allow exporting it, so only Dataverse metadata was analyzed. Analyze the unmanaged source solution (or upload its export) for formulas, flows and themes.'
  }
  if (/^(Default|Active|Basic)$/i.test(name)) {
    return 'System solutions cannot be exported, so only Dataverse metadata was analyzed.'
  }
  return null
}

/** Runs the full analysis. Package export failures degrade to a labeled metadata-only report. */
export async function runSolutionAnalysis(input: PipelineInput): Promise<SolutionAnalysisResponse> {
  input.onStage('connect', 'Checking access to the selected environment')
  const { origin, token } = await resolveTenantSolutionEnvironment({ tenantId: input.tenantId, environmentId: input.environmentId })
  input.signal.throwIfAborted()

  input.onStage('metadata', 'Reading solution metadata from Dataverse')
  const read = await readLiveMetadata({ origin, token, solutionId: input.solutionId, signal: input.signal })
  input.signal.throwIfAborted()

  const common = {
    live: read.live,
    liveEnvironmentVariables: read.environmentVariables,
    liveConnectionReferences: read.connectionReferences,
  }
  const fileName = `${read.uniqueName ?? 'solution'}.zip`

  let reason: string | null = null
  if (!input.includePackage) reason = 'Package analysis was turned off for this run, so only Dataverse metadata was analyzed.'
  else reason = skipReason(read)

  if (reason === null && read.uniqueName) {
    input.onStage('export', 'Exporting the unmanaged solution through Dataverse (read-only) and waiting for it to finish')
    try {
      const buffer = await exportPackage(origin, token, read.uniqueName, input.signal, input.deadline)
      input.signal.throwIfAborted()
      input.onStage('analyze', 'Analyzing the package')
      const result = await analyzeSolutionArchive(buffer, { source: 'dataverse-export', fileName, ...common })
      input.onStage('done', 'Analysis complete')
      return result
    } catch (error) {
      if (input.signal.aborted) throw error
      if (error instanceof ExportUnavailableError && error.status === 401) throw new DelegatedAuthRequiredError('token_expired')
      reason = error instanceof ExportUnavailableError && error.status === 403
        ? 'Your account is not allowed to export this solution, so only Dataverse metadata was analyzed.'
        : error instanceof ExportUnavailableError && error.status === 400
          ? 'Dataverse refused to export this solution, so only Dataverse metadata was analyzed.'
          : error instanceof ExportUnavailableError && error.status === 408
            ? 'The package export did not finish within the time budget, so only Dataverse metadata was analyzed.'
            : isUpstreamTimeoutError(error)
              ? 'The package export timed out, so only Dataverse metadata was analyzed.'
              : 'The package could not be exported or read, so only Dataverse metadata was analyzed.'
    }
  }

  input.onStage('analyze', 'Analyzing Dataverse metadata')
  const result = analyzeMetadataOnly({ source: 'dataverse-metadata', fileName, packageSkippedReason: reason ?? undefined, ...common })
  input.onStage('done', 'Analysis complete')
  return result
}
