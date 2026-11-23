import { getServerTokens } from '@/lib/getServerToken'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache1hour, scopeCacheKey } from '@/lib/cache'
import { isValidDataverseUrl, LOGICAL_NAME_RE } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

export const runtime = 'nodejs'

/**
 * GET /api/power-platform/dataverse/table-columns
 * Fetch table column metadata from Dataverse
 * Query params: instanceUrl, logicalName
 */
export async function GET(request: Request) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

try {
    const { searchParams } = new URL(request.url)
    const instanceUrl = searchParams.get('instanceUrl')
    const logicalName = searchParams.get('logicalName')
    
    if (!instanceUrl || !logicalName) {
      return Response.json({ 
        error: 'Missing required parameters: instanceUrl and logicalName' 
      }, { status: 400 })
    }

    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
    }

    // Interpolated into an OData string literal, so only a Dataverse logical name is accepted.
    if (!LOGICAL_NAME_RE.test(logicalName)) {
      return Response.json({ error: 'Invalid logicalName. Expected a Dataverse table logical name.' }, { status: 400 })
    }

    // Normalize instanceUrl (remove trailing slash)
    const normalizedUrl = instanceUrl.replace(/\/$/, '')

    // Get user's tokens from session for OBO flow
    const tokens = await getServerTokens()
    if (!tokens?.accessToken) {
      console.error('[Table Columns] No access token in session. Redis timeout may have caused session loss.')
      return Response.json({ 
        error: 'Unable to obtain user session tokens',
        details: 'Session may have expired or Redis connection failed. Please refresh the page and try again.'
      }, { status: 401 })
    }

    // Exchange for Dataverse-scoped delegated token using OBO
    let dataverseToken: string
    try {
      dataverseToken = await getDataverseDelegatedToken({
        userAccessToken: tokens.accessToken,
        userIdToken: tokens.idToken ?? undefined,
        refreshToken: tokens.refreshToken ?? undefined,
        instanceUrl: normalizedUrl
      })
    } catch (tokenError: any) {
      console.error('[Table Columns] Failed to acquire Dataverse token:', tokenError.message)
      return toClientError(tokenError, { fallback: "Failed to acquire Dataverse token", status: 401 })
    }

    const data = await cache1hour(
      scopeCacheKey(`power-platform:dataverse-table-columns:${normalizedUrl}:${logicalName}`, session),
      async () => {
        const apiUrl = new URL(`${normalizedUrl}/api/data/v9.2/EntityDefinitions`)
        apiUrl.searchParams.set('$filter', `LogicalName eq '${logicalName}'`)
        apiUrl.searchParams.set('$select', 'LogicalName,SchemaName,DisplayName')
        apiUrl.searchParams.set('$expand', 'Attributes($select=LogicalName,SchemaName,DisplayName,AttributeType,IsPrimaryId,IsPrimaryName,IsValidForCreate,IsValidForUpdate,IsValidForRead,RequiredLevel,IsManaged,IsCustomizable)')
        const response = await fetch(apiUrl.toString(), {
          method: 'GET',
          headers: { 'Authorization': `Bearer ${dataverseToken}`, 'Accept': 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0', 'Content-Type': 'application/json', 'Prefer': 'odata.include-annotations="*"' }
        })
        if (!response.ok) {
          const errorText = await response.text()
          throw new Error(`Failed to fetch table columns: ${response.status} ${errorText.substring(0, 200)}`)
        }
        const result = await response.json()
        if (!result.value || result.value.length === 0) {
          throw new Error(`Table not found: ${logicalName}`)
        }
        const entityDef = result.value[0]
        const columns = (entityDef.Attributes || []).map((attr: any) => ({
          logicalName: attr.LogicalName,
          schemaName: attr.SchemaName,
          displayName: attr.DisplayName?.LocalizedLabels?.[0]?.Label || attr.LogicalName,
          attributeType: attr.AttributeType,
          isPrimaryId: attr.IsPrimaryId || false,
          isPrimaryName: attr.IsPrimaryName || false,
          isValidForCreate: attr.IsValidForCreate || false,
          isValidForUpdate: attr.IsValidForUpdate || false,
          isValidForRead: attr.IsValidForRead || false,
          requiredLevel: attr.RequiredLevel?.Value || 'None',
          maxLength: attr.MaxLength || null,
          isManaged: attr.IsManaged?.Value || false,
          isCustomizable: attr.IsCustomizable?.Value || false
        }))
        return {
          logicalName: entityDef.LogicalName,
          schemaName: entityDef.SchemaName,
          displayName: entityDef.DisplayName?.LocalizedLabels?.[0]?.Label || entityDef.LogicalName,
          columns
        }
      }
    )
    return Response.json(data)

  } catch (error: any) {
    console.error('[Table Columns] Error:', error)
    return toClientError(error, { fallback: "Internal server error", status: 500 })
  }
}
