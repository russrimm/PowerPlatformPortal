import { NextResponse, NextRequest } from 'next/server'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { parseJsonBody } from '@/lib/parseBody'
import { DataverseTableDataUpdateSchema } from '@/lib/schemas/dataverseOperations'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'

/**
 * POST /api/power-platform/table-data/update
 * Update a Dataverse table record
 * Body: {
 *   instanceUrl: string,  // Dataverse environment URL
 *   logicalName: string,  // Table logical name
 *   recordId: string,     // Record ID to update
 *   data: object          // Fields to update { field: value, ... }
 * }
 */
export async function POST(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  try {
    const { value: body, error: bodyError } = await parseJsonBody(request, DataverseTableDataUpdateSchema)
    if (bodyError) return bodyError
    const { instanceUrl, logicalName, recordId, data } = body

    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) {
      return NextResponse.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
    }

    // Construct the Dataverse Web API URL
    // Format: {instanceUrl}/api/data/v9.2/{entitySetName}({recordId})
    const entitySetName = logicalName.endsWith('s') ? logicalName : `${logicalName}s`
    const updateUrl = `${instanceUrl}/api/data/v9.2/${entitySetName}(${recordId})`

    const auditBase = {
      request,
      session,
      operation: 'dataverse.table_data.update',
      service: 'power-platform' as const,
      targetType: 'dataverse_record',
      targetId: String(recordId),
    }
    // Record which columns were written, never the row values themselves.
    const auditDetails = {
      instanceHost: new URL(instanceUrl).hostname,
      entitySetName,
      payloadFields: Object.keys(data ?? {}).sort(),
    }

    logger.debug('[Table Data Update] URL:', updateUrl)

    // Call Dataverse Web API to update the record
    const response = await fetch(updateUrl, {
      method: 'PATCH',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        'Prefer': 'return=representation' // Return updated record
      },
      body: JSON.stringify(data)
    })

    // Dataverse returns 204 No Content on successful PATCH or 200 with representation
    if (response.status === 204 || response.status === 200) {
      let updatedRecord = null
      if (response.status === 200) {
        try {
          updatedRecord = await response.json()
        } catch {
          // Ignore JSON parsing errors
        }
      }

      await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })

      return NextResponse.json({
        success: true,
        updated: true,
        recordId,
        data: updatedRecord
      })
    }

    // Dataverse error bodies can carry org URLs, record IDs and column values, so
    // they stay in the server log and the caller gets a static message.
    let errorData: unknown
    try {
      errorData = await response.json()
    } catch {
      errorData = { error: `HTTP ${response.status}: ${response.statusText}` }
    }

    console.error('[Table Data Update] Error:', errorData)

    await logSensitiveActionFailure({
      ...auditBase,
      error: new Error(`Upstream returned ${response.status}`),
      details: { ...auditDetails, upstreamStatus: response.status },
    })

    return NextResponse.json(
      { error: 'Dataverse rejected the record update' },
      { status: response.status }
    )

  } catch (error) {
    console.error('[Table Data Update] Exception:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'dataverse.table_data.update',
      service: 'power-platform',
      targetType: 'dataverse_record',
      error,
    })
    return toClientError(error, { fallback: 'Internal server error' })
  }
}
