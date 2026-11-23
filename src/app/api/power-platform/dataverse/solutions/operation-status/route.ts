import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseAsyncOperationQuerySchema } from '@/lib/schemas/dataverseSolutions'

export const dynamic = 'force-dynamic'

interface TimeoutLike {
  name?: string
  cause?: {
    code?: string
  }
}

interface AsyncOperationStatus {
  statecode?: number
  statuscode?: number
  message?: string
  friendlymessage?: string
  errorcode?: string
  completedon?: string
  createdon?: string
  raw?: string
}

/**
 * GET /api/power-platform/dataverse/solutions/operation-status
 *
 * Polls the status of any async Dataverse operation (import, stage-upgrade, delete-promote, etc.)
 *
 * Query parameters:
 * - instanceUrl: The Dataverse instance URL (required)
 * - asyncOperationId: The async operation GUID (required)
 *
 * Returns:
 * - statecode: 0 (Ready), 1 (Suspended), 2 (Locked), 3 (Completed)
 * - statuscode: 30 (Succeeded), 31 (Failed), 32 (Canceled)
 * - status: Human-readable status string
 * - isComplete: Boolean — operation has finished (success or failure)
 * - isSuccessful: Boolean — operation completed successfully
 * - isFailed: Boolean — operation failed
 * - isCanceled: Boolean — operation was canceled
 * - message: Friendly message from Dataverse
 * - errorCode: Error code if failed
 */
export const GET = withRouteTemplate(async ({ request }) => {
  try {
    const { searchParams } = new URL(request.url)
    const parsed = DataverseAsyncOperationQuerySchema.safeParse(Object.fromEntries(searchParams))
    if (!parsed.success) {
      return Response.json({ error: 'Invalid operation status request', issues: parsed.error.issues }, { status: 400 })
    }

    const { instanceUrl, asyncOperationId } = parsed.data
    const token = await getUserDataverseToken(instanceUrl)

    const select = 'statecode,statuscode,message,friendlymessage,errorcode,completedon,createdon,operationtype'
    const base = instanceUrl.replace(/\/$/, '')
    const apiUrl = `${base}/api/data/v9.2/asyncoperations(${asyncOperationId})?$select=${select}`

    let statusRes: Response | undefined
    let lastError: unknown
    for (let attempt = 0; attempt <= 2; attempt++) {
      try {
        statusRes = await fetch(apiUrl, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
            Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"',
          },
          signal: AbortSignal.timeout(20000),
        })
        break
      } catch (err) {
        lastError = err
        const timeoutErr = err as TimeoutLike
        if (attempt < 2 && (timeoutErr.name === 'TimeoutError' || timeoutErr.cause?.code === 'UND_ERR_CONNECT_TIMEOUT')) {
          await new Promise((resolve) => setTimeout(resolve, 1000))
          continue
        }
        throw err
      }
    }

    if (!statusRes) {
      throw lastError instanceof Error ? lastError : new Error('Failed to retrieve operation status')
    }

    const text = await statusRes.text()
    let json: AsyncOperationStatus
    try {
      json = JSON.parse(text) as AsyncOperationStatus
    } catch {
      json = { raw: text }
    }

    if (!statusRes.ok) {
      return Response.json({ error: 'Failed to retrieve operation status' }, { status: statusRes.status })
    }

    const isComplete = json.statecode === 3
    const isSuccessful = isComplete && json.statuscode === 30
    const isFailed = isComplete && json.statuscode === 31
    const isCanceled = isComplete && json.statuscode === 32

    let status = 'In Progress'
    if (isSuccessful) status = 'Succeeded'
    if (isFailed) status = 'Failed'
    if (isCanceled) status = 'Canceled'

    return Response.json({
      statecode: json.statecode,
      statuscode: json.statuscode,
      status,
      message: json.friendlymessage || json.message || '',
      errorCode: json.errorcode,
      completedOn: json.completedon,
      createdOn: json.createdon,
      isComplete,
      isSuccessful,
      isFailed,
      isCanceled,
    })
  } catch (e) {
    console.error('[Operation Status] Request failed:', e instanceof Error ? e.name : typeof e)
    const error = e as TimeoutLike
    if (error.name === 'TimeoutError' || error.cause?.code === 'UND_ERR_CONNECT_TIMEOUT') {
      return Response.json(
        { error: 'Connection timeout', message: 'Unable to reach Dataverse instance. Please try again.' },
        { status: 504 },
      )
    }
    throw e
  }
}, {
  permission: 'portal.read',
  errorMessage: 'Failed to retrieve operation status',
})
