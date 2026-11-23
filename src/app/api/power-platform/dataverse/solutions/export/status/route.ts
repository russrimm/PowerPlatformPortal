import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { DataverseAsyncOperationQuerySchema } from '@/lib/schemas/dataverseSolutions'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic';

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
 * GET /api/power-platform/dataverse/solutions/export/status
 *
 * Checks the status of an async solution export operation.
 *
 * Query parameters:
 * - instanceUrl: The Dataverse instance URL
 * - asyncOperationId: The async operation ID from the export request
 *
 * Returns:
 * - statecode: 0 (Ready), 1 (Suspended), 2 (Locked), 3 (Completed)
 * - statuscode: 30 (Succeeded), 31 (Failed), 32 (Canceled)
 * - message: Status message
 * - percentComplete: Progress percentage
 * - isComplete: Boolean indicating if operation is complete
 * - isSuccessful: Boolean indicating if operation succeeded
 */
export const GET = withRouteTemplate(async ({ request }) => {
  try {
    const { searchParams } = new URL(request.url)
    const parsed = DataverseAsyncOperationQuerySchema.safeParse(Object.fromEntries(searchParams))
    if (!parsed.success) {
      return Response.json({ error: 'Invalid export status request', issues: parsed.error.issues }, { status: 400 })
    }

    const { instanceUrl, asyncOperationId } = parsed.data
    const token = await getUserDataverseToken(instanceUrl)

    // Note: percentcomplete does not exist on asyncoperation entity according to Dataverse schema
    const select = 'statecode,statuscode,message,friendlymessage,errorcode,completedon,createdon';
    
    const base = instanceUrl.replace(/\/$/, '');
    const apiUrl = `${base}/api/data/v9.2/asyncoperations(${asyncOperationId})?$select=${select}`;
    
    // Retry logic for network timeouts
    let statusRes: Response | undefined;
    let lastError: unknown;
    const maxRetries = 2;
    
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        statusRes = await fetch(apiUrl, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
            Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"',
          },
          signal: AbortSignal.timeout(20000), // 20 second timeout
        });
        break; // Success, exit retry loop
      } catch (err) {
        lastError = err;
        const timeoutErr = err as TimeoutLike
        if (attempt < maxRetries && (timeoutErr.name === 'TimeoutError' || timeoutErr.cause?.code === 'UND_ERR_CONNECT_TIMEOUT')) {
          logger.debug(`Export status fetch timeout (attempt ${attempt + 1}/${maxRetries + 1}), retrying...`);
          await new Promise(resolve => setTimeout(resolve, 1000)); // Wait 1s before retry
          continue;
        }
        throw err; // Max retries exceeded or non-timeout error
      }
    }

    if (!statusRes) {
      throw lastError instanceof Error ? lastError : new Error('Failed to retrieve export status')
    }

    const text = await statusRes.text();
    let json: AsyncOperationStatus;
    try {
      json = JSON.parse(text) as AsyncOperationStatus;
    } catch {
      json = { raw: text };
    }

    if (!statusRes.ok) {
      return Response.json({ error: 'Failed to retrieve export status' }, { status: statusRes.status })
    }

    // statecode: 3 = Completed, statuscode: 30 = Succeeded
    const isComplete = json.statecode === 3;
    const isSuccessful = isComplete && json.statuscode === 30;
    const isFailed = isComplete && json.statuscode === 31;
    const isCanceled = isComplete && json.statuscode === 32;

    let status = 'In Progress';
    if (isSuccessful) status = 'Succeeded';
    if (isFailed) status = 'Failed';
    if (isCanceled) status = 'Canceled';

    return Response.json({
      statecode: json.statecode,
      statuscode: json.statuscode,
      status,
      message: json.friendlymessage || json.message || '',
      errorcode: json.errorcode,
      percentComplete: null, // Property does not exist in asyncoperation entity
      completedOn: json.completedon,
      createdOn: json.createdon,
      isComplete,
      isSuccessful,
      isFailed,
      isCanceled,
    });

  } catch (e) {
    console.error('[Export Status] Request failed:', e instanceof Error ? e.name : typeof e)
    const error = e as TimeoutLike
    
    // Provide more helpful error messages for common issues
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
  errorMessage: 'Failed to retrieve export status',
})
