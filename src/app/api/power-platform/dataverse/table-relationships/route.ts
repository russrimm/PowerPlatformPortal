import { getServerTokens } from '@/lib/getServerToken'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache1hour, scopeCacheKey } from '@/lib/cache'
import { isValidDataverseUrl, LOGICAL_NAME_RE } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

export const runtime = 'nodejs'

/**
 * GET /api/power-platform/dataverse/table-relationships
 * Fetch table relationship metadata from Dataverse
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
        instanceUrl: normalizedUrl
      })
    } catch (tokenError: any) {
      console.error('[Table Relationships] Failed to acquire Dataverse token:', tokenError.message)
      return toClientError(tokenError, { fallback: "Failed to acquire Dataverse token", status: 401 })
    }

    const data = await cache1hour(
      scopeCacheKey(`power-platform:dataverse-table-relationships:${normalizedUrl}:${logicalName}`, session),
      async () => {
        const apiUrl = new URL(`${normalizedUrl}/api/data/v9.2/EntityDefinitions`)
        apiUrl.searchParams.set('$filter', `LogicalName eq '${logicalName}'`)
        apiUrl.searchParams.set('$select', 'LogicalName,SchemaName,DisplayName')
        apiUrl.searchParams.set('$expand', [
          'OneToManyRelationships($select=SchemaName,ReferencedEntity,ReferencedAttribute,ReferencingEntity,ReferencingAttribute,IsManaged,IsCustomizable)',
          'ManyToOneRelationships($select=SchemaName,ReferencedEntity,ReferencedAttribute,ReferencingEntity,ReferencingAttribute,IsManaged,IsCustomizable)',
          'ManyToManyRelationships($select=SchemaName,Entity1LogicalName,Entity2LogicalName,IntersectEntityName,IsManaged,IsCustomizable)'
        ].join(','))
        const response = await fetch(apiUrl.toString(), {
          method: 'GET',
          headers: { 'Authorization': `Bearer ${dataverseToken}`, 'Accept': 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0', 'Content-Type': 'application/json', 'Prefer': 'odata.include-annotations="*"' }
        })
        if (!response.ok) {
          const errorText = await response.text()
          throw new Error(`Failed to fetch table relationships: ${response.status} ${errorText.substring(0, 200)}`)
        }
        const result = await response.json()
        if (!result.value || result.value.length === 0) throw new Error(`Table not found: ${logicalName}`)
        const entityDef = result.value[0]
        const relationships = {
          oneToMany: (entityDef.OneToManyRelationships || []).map((rel: any) => ({ schemaName: rel.SchemaName, displayName: rel.SchemaName?.replace(/_/g, ' '), referencedEntity: rel.ReferencedEntity, referencedAttribute: rel.ReferencedAttribute, referencingEntity: rel.ReferencingEntity, referencingAttribute: rel.ReferencingAttribute, relationshipType: 'One-to-many', isManaged: rel.IsManaged?.Value || false, isCustomizable: rel.IsCustomizable?.Value || false })),
          manyToOne: (entityDef.ManyToOneRelationships || []).map((rel: any) => ({ schemaName: rel.SchemaName, displayName: rel.SchemaName?.replace(/_/g, ' '), referencedEntity: rel.ReferencedEntity, referencedAttribute: rel.ReferencedAttribute, referencingEntity: rel.ReferencingEntity, referencingAttribute: rel.ReferencingAttribute, relationshipType: 'Many-to-one', isManaged: rel.IsManaged?.Value || false, isCustomizable: rel.IsCustomizable?.Value || false })),
          manyToMany: (entityDef.ManyToManyRelationships || []).map((rel: any) => ({ schemaName: rel.SchemaName, displayName: rel.SchemaName?.replace(/_/g, ' '), entity1: rel.Entity1LogicalName, entity2: rel.Entity2LogicalName, intersectEntity: rel.IntersectEntityName, relationshipType: 'Many-to-many', isManaged: rel.IsManaged?.Value || false, isCustomizable: rel.IsCustomizable?.Value || false }))
        }
        return { logicalName: entityDef.LogicalName, schemaName: entityDef.SchemaName, displayName: entityDef.DisplayName?.LocalizedLabels?.[0]?.Label || entityDef.LogicalName, relationships }
      }
    )
    return Response.json(data)

  } catch (error: any) {
    console.error('[Table Relationships] Error:', error)
    return toClientError(error, { fallback: "Internal server error", status: 500 })
  }
}
