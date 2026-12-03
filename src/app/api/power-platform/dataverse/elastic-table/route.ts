import { getServerTokens } from '@/lib/getServerToken'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { cache5min } from '@/lib/cache'
import { isValidDataverseUrl } from '@/lib/validators'
import {
  DataverseElasticDeleteMultipleSchema,
} from '@/lib/schemas/dataverse-elastic-delete-multiple'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * GET /api/power-platform/dataverse/elastic-table
 * Query Dataverse elastic tables using Web API with Cosmos DB backend
 * Query params: instanceUrl, entitySetName, $select, $filter, $top, partitionId
 * 
 * Docs: 
 * - https://learn.microsoft.com/power-apps/developer/data-platform/elastic-tables
 * - https://learn.microsoft.com/power-apps/developer/data-platform/use-elastic-tables
 */
export async function GET(request: Request) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

try {
    const { searchParams } = new URL(request.url)
    const instanceUrl = searchParams.get('instanceUrl')
    const entitySetName = searchParams.get('entitySetName')
    
    if (!instanceUrl || !entitySetName) {
      return Response.json({ 
        error: 'Missing required parameters: instanceUrl and entitySetName' 
      }, { status: 400 })
    }

    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
    }

    // Get user's tokens from session for OBO flow
    const tokens = await getServerTokens()
    if (!tokens?.accessToken) {
      return Response.json({ 
        error: 'Unable to obtain user session tokens' 
      }, { status: 401 })
    }

    // Exchange for Dataverse-scoped delegated token using OBO
    let dataverseToken: string
    try {
      dataverseToken = await getDataverseDelegatedToken({
        userAccessToken: tokens.accessToken,
        userIdToken: tokens.idToken ?? undefined,
        refreshToken: tokens.refreshToken ?? undefined,
        instanceUrl: instanceUrl
      })
    } catch (tokenError: any) {
      console.error('[Elastic Table] Failed to acquire Dataverse token:', tokenError.message)
      return toClientError(tokenError, { fallback: "Failed to acquire Dataverse token", status: 401 })
    }

    // Build Dataverse Web API URL
    // Elastic tables are accessed via standard Dataverse Web API, not direct Cosmos DB
    const apiUrl = new URL(`${instanceUrl}/api/data/v9.2/${entitySetName}`)
    
    // Copy OData query parameters including $expand for child table relationships
    const oDataParams = ['$select', '$filter', '$top', '$orderby', '$skip', '$expand', 'partitionId']
    oDataParams.forEach(param => {
      const value = searchParams.get(param)
      if (value) {
        apiUrl.searchParams.set(param, value)
      }
    })
    
    // Default to top 100 if not specified
    if (!apiUrl.searchParams.has('$top')) {
      apiUrl.searchParams.set('$top', '100')
    }

    // Prepare headers for Dataverse Web API request
    const headers: HeadersInit = {
      'Authorization': `Bearer ${dataverseToken}`,
      'Accept': 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
      'Content-Type': 'application/json',
      'Prefer': 'odata.include-annotations="*"'
    }
    
    // Add session token if provided (for consistency in elastic tables)
    const sessionToken = searchParams.get('sessionToken')
    if (sessionToken) {
      headers['MSCRM.SessionToken'] = sessionToken
    }

    // Execute Dataverse Web API query
    const response = await fetch(apiUrl.toString(), {
      method: 'GET',
      headers,
      redirect: 'error',
    })

    if (!response.ok) {
      const errorText = await response.text()
      let errorDetails
      try {
        errorDetails = JSON.parse(errorText)
      } catch {
        errorDetails = { message: errorText }
      }
      
      console.error('[Elastic Table] Dataverse API error:', {
        status: response.status,
        statusText: response.statusText,
        error: errorDetails
      })
      
      // Special handling for elastic child tables
      const errorCode = errorDetails?.error?.code
      const errorMessage = errorDetails?.error?.message || errorDetails.message || response.statusText
      
      if (errorCode === '0x80097259' || errorMessage.includes('elastic child unowned table')) {
        return Response.json({
          error: 'Elastic Child Table Requires Parent',
          message: 'This elastic table is a child table that requires a parent record reference.',
          hint: 'Child tables cannot be queried independently. Use the parent table or specify a parent record ID.',
          technicalDetails: errorMessage,
          entitySetName: entitySetName
        }, { status: 400 })
      }
      
      return Response.json({
        error: 'Dataverse API request failed',
        status: response.status,
        message: errorMessage,
        details: errorDetails
      }, { status: response.status })
    }

    const data = await response.json()
    
    // Capture session token from response for consistency
    const responseSessionToken = response.headers.get('x-ms-session-token')
    
    return Response.json({
      ...data,
      '@sessionToken': responseSessionToken,
      '@odata.context': data['@odata.context'],
      '@note': 'Elastic table data accessed via Dataverse Web API with Cosmos DB backend'
    })

  } catch (error: any) {
    console.error('[Elastic Table] Error:', error)
    return toClientError(error, { fallback: "Internal server error", status: 500 })
  }
}

/**
 * POST /api/power-platform/dataverse/elastic-table
 * Delete multiple rows from an elastic table using the Dataverse Web API DeleteMultiple action.
 *
 * Body:
 * - instanceUrl: string
 * - entitySetName: string (plural entity set name, e.g. contoso_sensordatas)
 * - tableLogicalName: string (logical name, e.g. contoso_sensordata)
 * - primaryIdAttribute: string (primary id column logical name, e.g. contoso_sensordataid)
 * - rows: [{ id: guid, partitionid?: string }]
 */
export async function POST(request: Request) {
  // Verify authentication FIRST
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  // Bulk row deletion is unrecoverable — elastic tables have no recycle bin.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const auditBase = {
    request,
    session,
    operation: 'dataverse.elastic_table.delete_multiple',
    service: 'power-platform' as const,
    targetType: 'dataverse-table',
  }

  // Hoisted so the outer catch can still say what was being deleted.
  let auditDetails: Record<string, unknown> = {}
  let targetId: string | undefined

  try {
    const rawBody = await request.json()
    const parsed = DataverseElasticDeleteMultipleSchema.safeParse(rawBody)
    if (!parsed.success) {
      return Response.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      )
    }

    const {
      instanceUrl,
      entitySetName,
      tableLogicalName,
      primaryIdAttribute,
      rows,
    } = parsed.data

    targetId = tableLogicalName
    auditDetails = {
      instanceUrl,
      tableLogicalName,
      requestedCount: rows.length,
    }

    const tokens = await getServerTokens()
    if (!tokens?.accessToken) {
      return Response.json(
        { error: 'Unable to obtain user session tokens' },
        { status: 401 }
      )
    }

    let dataverseToken: string
    try {
      dataverseToken = await getDataverseDelegatedToken({
        userAccessToken: tokens.accessToken,
        userIdToken: tokens.idToken ?? undefined,
        refreshToken: tokens.refreshToken ?? undefined,
        instanceUrl,
      })
    } catch (tokenError: any) {
      console.error(
        '[Elastic Table DeleteMultiple] Failed to acquire Dataverse token:',
        tokenError?.message ?? tokenError
      )
      await logSensitiveActionFailure({
        ...auditBase,
        targetId,
        error: tokenError,
        details: auditDetails,
      })
      return toClientError(tokenError, { fallback: 'Failed to acquire Dataverse token', status: 401 })
    }

    const apiUrl = `${instanceUrl}/api/data/v9.2/${entitySetName}/Microsoft.Dynamics.CRM.DeleteMultiple`

    const odataType = `Microsoft.Dynamics.CRM.${tableLogicalName}`
    const targets = rows.map((row) => {
      const target: Record<string, unknown> = {
        '@odata.type': odataType,
        [primaryIdAttribute]: row.id,
      }

      if (row.partitionid) {
        target.partitionid = row.partitionid
      }

      return target
    })

    const response = await fetch(apiUrl, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${dataverseToken}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        'Content-Type': 'application/json; charset=utf-8',
        // Helps return per-row status details for elastic bulk ops when errors occur.
        Prefer: 'odata.include-annotations="*"',
      },
      body: JSON.stringify({ Targets: targets }),
    })

    if (response.status === 204) {
      await logSensitiveActionSuccess({
        ...auditBase,
        targetId,
        details: { ...auditDetails, affectedCount: rows.length },
      })
      return Response.json({ success: true, deleted: rows.length })
    }

    const text = await response.text()
    let details: unknown = undefined
    try {
      details = text ? JSON.parse(text) : undefined
    } catch {
      details = text
    }

    // Dataverse reports a rejected bulk delete as a status code, not a throw,
    // so a bare try/catch would have logged this as a success.
    await logSensitiveActionFailure({
      ...auditBase,
      targetId,
      error: { statusCode: response.status, message: text.substring(0, 200) },
      details: { ...auditDetails, affectedCount: 0 },
    })

    return Response.json(
      {
        error: 'Dataverse DeleteMultiple failed',
        status: response.status,
        details,
      },
      { status: response.status }
    )
  } catch (error: any) {
    console.error('[Elastic Table DeleteMultiple] Error:', error)
    await logSensitiveActionFailure({ ...auditBase, targetId, error, details: auditDetails })
    return toClientError(error, { fallback: 'Internal server error', status: 500 })
  }
}
