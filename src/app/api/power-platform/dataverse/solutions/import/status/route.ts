import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { buildDataverseUrl, dataverseGet } from '@/lib/power-platform/dataverseRead.server'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseImportStatusQuerySchema } from '@/lib/schemas/dataverseSolutions'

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
  raw?: string
}

/**
 * GET /api/power-platform/dataverse/solutions/import/status
 *
 * Polls the status of an async solution import operation.
 *
 * Query parameters:
 * - instanceUrl: The TARGET Dataverse instance URL
 * - asyncOperationId: The async operation ID from the import response
 *
 * Returns:
 * - isComplete: boolean
 * - isSuccessful: boolean
 * - percentComplete: number (0-100)
 * - message: string
 * - statecode / statuscode for debugging
 */
export const GET = withRouteTemplate(async ({ request }) => {
  const { searchParams } = new URL(request.url)
  const parsed = DataverseImportStatusQuerySchema.safeParse(Object.fromEntries(searchParams))
  if (!parsed.success) {
    return Response.json({ error: 'Invalid import status request', issues: parsed.error.issues }, { status: 400 })
  }

  const { instanceUrl, asyncOperationId, importJobId } = parsed.data
  try {
    const token = await getUserDataverseToken(instanceUrl)

    const select = 'statecode,statuscode,message,friendlymessage,errorcode,completedon,createdon'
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
          await new Promise(resolve => setTimeout(resolve, 1000))
          continue
        }
        throw err
      }
    }

    if (!statusRes) {
      throw lastError instanceof Error ? lastError : new Error('Failed to get import status')
    }

    const text = await statusRes.text()
    let json: AsyncOperationStatus
    try { json = JSON.parse(text) as AsyncOperationStatus } catch { json = { raw: text } }

    if (!statusRes.ok) {
      return Response.json({ error: 'Failed to get import status' }, { status: statusRes.status })
    }

    const statecode = json.statecode ?? -1
    const statuscode = json.statuscode ?? -1

    // statecode 3 = Completed; statuscode 30 = Succeeded, 31 = Failed, 32 = Canceled
    const isComplete = statecode === 3
    const isSuccessful = isComplete && statuscode === 30
    const isFailed = isComplete && (statuscode === 31 || statuscode === 32)

    const message = json.friendlymessage || json.message || (isSuccessful ? 'Import completed successfully.' : isFailed ? 'Import failed.' : 'Import in progress…')

    // Real progress comes from the import job; without one the percentage stays unknown rather than invented.
    let percentComplete: number | null = isSuccessful ? 100 : null
    if (!isComplete && importJobId) {
      try {
        const job = await dataverseGet<{ progress?: number }>(
          buildDataverseUrl(instanceUrl, `importjobs(${importJobId})`, { $select: 'progress' }),
          token,
          { formattedValues: false, timeoutMs: 10_000 },
        )
        if (typeof job.progress === 'number' && Number.isFinite(job.progress)) {
          percentComplete = Math.min(100, Math.max(0, Math.round(job.progress)))
        }
      } catch {
        percentComplete = null
      }
    }

    return Response.json({
      isComplete,
      isSuccessful,
      isFailed,
      statecode,
      statuscode,
      message,
      percentComplete,
    })
  } catch (e) {
    console.error('[Import Status] Request failed:', e instanceof Error ? e.name : typeof e)
    throw e
  }
}, {
  permission: 'portal.read',
  errorMessage: 'Failed to get import status',
})
