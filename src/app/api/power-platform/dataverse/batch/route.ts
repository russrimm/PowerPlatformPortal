import { NextResponse } from 'next/server'

import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { toClientError } from '@/lib/api-errors'
import { parseDataverseBatchResponse } from '@/lib/dataverse/batchResponse'
import { DataverseBatchRequestSchema } from '@/lib/schemas/dataverseBatch'
import type { DataverseBatchRequest } from '@/lib/schemas/dataverseBatch'
import { logger } from '@/lib/logger'
import { logSensitiveAction } from '@/lib/securityAudit'
import { withRouteTemplate } from '@/lib/routeTemplate'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * Execute Dataverse Web API Batch Operations
 * POST /api/power-platform/dataverse/batch
 * 
 * Batch multiple requests into a single HTTP call for better performance.
 * Docs: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api
 */

export const POST = withRouteTemplate(async ({ request, session }) => {
  let targetId: string | undefined
  let submittedRequests: DataverseBatchRequest['requests'] | undefined
  try {
    const rawBody: unknown = await request.json()
    const parsed = DataverseBatchRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid Dataverse batch request', issues: parsed.error.issues },
        { status: 400 },
      )
    }

    const { requests, instanceUrl } = parsed.data
    targetId = new URL(instanceUrl).hostname

    const token = await getUserDataverseToken(instanceUrl)

    const batchId = `batch_${crypto.randomUUID()}`
    const changesetId = `changeset_${crypto.randomUUID()}`
    const baseUrl = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2`
    let batchBody = ''

    // Preserve the existing atomic writes-first contract, including Content-ID references.
    const readRequests = requests.filter((batchRequest) => batchRequest.method === 'GET')
    const writeRequests = requests.filter((batchRequest) => batchRequest.method !== 'GET')

    if (writeRequests.length > 0) {
      batchBody += `--${batchId}\r\n`
      batchBody += `Content-Type: multipart/mixed; boundary=${changesetId}\r\n\r\n`

      writeRequests.forEach((batchRequest) => {
        batchBody += `--${changesetId}\r\n`
        batchBody += `Content-Type: application/http\r\n`
        batchBody += `Content-Transfer-Encoding: binary\r\n`
        batchBody += `Content-ID: ${batchRequest.id}\r\n\r\n`
        batchBody += `${batchRequest.method} ${baseUrl}${batchRequest.url} HTTP/1.1\r\n`
        batchBody += `Content-Type: application/json\r\n`
        batchBody += `OData-Version: 4.0\r\n`
        batchBody += `OData-MaxVersion: 4.0\r\n`

        if (batchRequest.headers) {
          Object.entries(batchRequest.headers).forEach(([key, value]) => {
            batchBody += `${key}: ${value}\r\n`
          })
        }

        batchBody += `\r\n`

        if (batchRequest.body !== undefined) {
          batchBody += JSON.stringify(batchRequest.body)
        }

        batchBody += `\r\n`
      })

      batchBody += `--${changesetId}--\r\n`
    }

    readRequests.forEach((batchRequest) => {
      batchBody += `--${batchId}\r\n`
      batchBody += `Content-Type: application/http\r\n`
      batchBody += `Content-Transfer-Encoding: binary\r\n\r\n`
      batchBody += `${batchRequest.method} ${baseUrl}${batchRequest.url} HTTP/1.1\r\n`
      batchBody += `Accept: application/json\r\n`
      batchBody += `OData-Version: 4.0\r\n`
      batchBody += `OData-MaxVersion: 4.0\r\n`

      if (batchRequest.headers) {
        Object.entries(batchRequest.headers).forEach(([key, value]) => {
          batchBody += `${key}: ${value}\r\n`
        })
      }

      batchBody += `\r\n`
    })

    batchBody += `--${batchId}--\r\n`

    const batchUrl = `${baseUrl}/$batch`
    submittedRequests = requests
    const response = await fetch(batchUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/mixed; boundary=${batchId}`,
        'OData-Version': '4.0',
        'OData-MaxVersion': '4.0',
      },
      body: batchBody,
    })

    const responseText = await response.text()

    // Dataverse can return multipart results even when the outer status is an error.
    let result = parseDataverseBatchResponse(responseText, response.headers.get('content-type') ?? '', requests)
    if (!response.ok && result.success) {
      result = parseDataverseBatchResponse('', '', requests)
    }
    if (!result.success) {
      logger.error('[Dataverse Batch] Operations did not all succeed:', {
        upstreamStatus: response.status,
        outcome: result.outcome,
        changesetOutcome: result.changesetOutcome,
      })
    }
    const counts = (outcome: string) => result.responses.filter(item => item.outcome === outcome).length
    const committedWrites = result.changesetOutcome === 'committed' ? writeRequests.length : 0
    await logSensitiveAction({
      request,
      session,
      operation: 'dataverse.batch',
      service: 'power-platform',
      resultStatus: result.success ? 'success' : 'failure',
      targetType: 'dataverse-environment',
      targetId,
      details: {
        upstreamStatus: response.status,
        changedFieldsCount: committedWrites,
        affectedCount: counts('success'),
        requestedCount: requests.length,
        failedCount: counts('failure'),
        status: result.outcome,
        reason: `changeset:${result.changesetOutcome};rolled_back:${counts('rolled_back')};skipped:${counts('skipped')};unparseable:${counts('unparseable')}`,
        action: `batch:${requests.length}`,
      },
    })

    return NextResponse.json(
      {
        ...result,
        upstreamStatus: response.status,
        ...(!result.success ? { error: result.outcome === 'unparseable'
          ? 'Batch outcome could not be verified. Reconcile records before retrying.'
          : 'Batch operations did not all succeed. Inspect individual outcomes before retrying.' } : {}),
      },
      { status: result.success ? 200 : result.outcome === 'unparseable' ? 502 : 422 },
    )
  } catch (error: unknown) {
    await logSensitiveAction({
      request,
      session,
      operation: 'dataverse.batch',
      service: 'power-platform',
      resultStatus: 'failure',
      targetType: 'dataverse-environment',
      targetId,
      details: { status: submittedRequests ? 'unparseable' : 'failure' },
    })
    return toClientError(error, {
      fallback: submittedRequests
        ? 'Batch outcome could not be verified. Reconcile records before retrying.'
        : 'Dataverse batch request failed',
      logPrefix: 'Dataverse Batch',
      extra: submittedRequests
        ? { ...parseDataverseBatchResponse('', '', submittedRequests) }
        : { success: false },
    })
  }
}, {
  permission: 'portal.write',
  requireCsrf: true,
  errorMessage: 'Dataverse batch request failed',
})
