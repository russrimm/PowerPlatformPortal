import { NextResponse } from 'next/server'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'

/**
 * GET /api/power-platform/erd-generator/solution
 * Fetch a complete solution with all tables, attributes, and relationships
 * Query params: instanceUrl, solutionUniqueName
 */
export async function GET(request: Request) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

try {
    const { searchParams } = new URL(request.url)
    const instanceUrl = searchParams.get('instanceUrl')
    const solutionUniqueName = searchParams.get('solution')

    if (!instanceUrl || !solutionUniqueName) {
      return NextResponse.json(
        { error: 'Missing instanceUrl or solution parameter' },
        { status: 400 }
      )
    }

    if (!isValidDataverseUrl(instanceUrl)) {
      return NextResponse.json(
        { error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' },
        { status: 400 }
      )
    }

    // Get Dataverse-specific token for this instance
    const accessToken = await getDataverseTokenForUser(instanceUrl)
    if (!accessToken) {
      return NextResponse.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
    }

    const escapedUniqueName = solutionUniqueName.replace(/'/g, "''")

    // Fetch solution details
    const solutionResponse = await fetch(
      `${instanceUrl}/api/data/v9.2/solutions?$filter=uniquename eq '${escapedUniqueName}'&$select=solutionid,uniquename,friendlyname,version,publisherid`,
      {
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Accept': 'application/json',
          'OData-MaxVersion': '4.0',
          'OData-Version': '4.0',
        }
      }
    )

    if (!solutionResponse.ok) {
      throw new Error(`Failed to fetch solution: ${solutionResponse.statusText}`)
    }

    const solutionData = await solutionResponse.json()
    const solution = solutionData.value[0]

    if (!solution) {
      return NextResponse.json({ error: 'Solution not found' }, { status: 404 })
    }

    const solutionId = String(solution.solutionid || '').replace(/[{}]/g, '')
    if (!solutionId) {
      return NextResponse.json({ error: 'Solution missing solutionid' }, { status: 500 })
    }

    // Fetch solution components (tables)
    const componentsResponse = await fetch(
      `${instanceUrl}/api/data/v9.2/solutioncomponents?$filter=_solutionid_value eq ${solutionId} and componenttype eq 1&$select=objectid`,
      {
        headers: {
          'Authorization': `Bearer ${accessToken}`,
          'Accept': 'application/json',
          'OData-MaxVersion': '4.0',
          'OData-Version': '4.0',
        }
      }
    )

    if (!componentsResponse.ok) {
      const details = await componentsResponse.text().catch(() => '')
      throw new Error(
        `Failed to fetch solution components: ${componentsResponse.status} ${componentsResponse.statusText}${details ? ` - ${details}` : ''}`
      )
    }

    const componentsData = await componentsResponse.json()
    const tableIds = componentsData.value.map((c: any) => c.objectid)

    logger.debug(`Solution "${solutionUniqueName}" has ${tableIds.length} table components`)

    if (tableIds.length === 0) {
      console.warn(`Solution "${solutionUniqueName}" contains no tables`)
      return NextResponse.json({
        uniqueName: solution.uniquename,
        displayName: solution.friendlyname,
        version: solution.version,
        publisherPrefix: '',
        tables: []
      })
    }

    logger.debug('Fetching metadata for tables:', tableIds.slice(0, 5), `(${tableIds.length - 5} more...)`)

    // Fetch tables with attributes and relationships
    const tables = await Promise.all(
      tableIds.map(async (tableId: string) => {
        try {
          // Fetch table metadata
          const tableResponse = await fetch(
            `${instanceUrl}/api/data/v9.2/EntityDefinitions(${tableId})?$select=LogicalName,DisplayName,SchemaName,IsIntersect&$expand=Attributes($select=LogicalName,DisplayName,AttributeType,IsPrimaryId,IsPrimaryName,RequiredLevel),OneToManyRelationships($select=SchemaName,ReferencedEntity,ReferencingEntity,ReferencingAttribute),ManyToOneRelationships($select=SchemaName,ReferencedEntity,ReferencingEntity,ReferencingAttribute),ManyToManyRelationships($select=SchemaName,Entity1LogicalName,Entity2LogicalName,IntersectEntityName)`,
            {
              headers: {
                'Authorization': `Bearer ${accessToken}`,
                'Accept': 'application/json',
                'OData-MaxVersion': '4.0',
                'OData-Version': '4.0',
              }
            }
          )

          if (!tableResponse.ok) {
            const details = await tableResponse.text().catch(() => '')
            console.warn(
              `Failed to fetch table ${tableId}: ${tableResponse.status} ${tableResponse.statusText}${details ? ` - ${details}` : ''}`
            )
            return null
          }

          const table = await tableResponse.json()

          // Build lookup targets from Many-to-One relationship metadata.
          // This is more reliable than selecting derived attribute metadata fields.
          const lookupTargetsByAttribute = new Map<string, Set<string>>()
          if (table.ManyToOneRelationships) {
            for (const rel of table.ManyToOneRelationships) {
              const attr = rel.ReferencingAttribute
              const target = rel.ReferencedEntity
              if (!attr || !target) continue
              if (!lookupTargetsByAttribute.has(attr)) lookupTargetsByAttribute.set(attr, new Set<string>())
              lookupTargetsByAttribute.get(attr)!.add(target)
            }
          }

          // Process attributes
          const attributes = table.Attributes
            ?.filter((attr: any) => attr.AttributeType !== 'Virtual')
            .map((attr: any) => ({
              logicalName: attr.LogicalName,
              displayName: attr.DisplayName?.UserLocalizedLabel?.Label || attr.LogicalName,
              type: mapAttributeType(attr.AttributeType),
              lookupTargets: lookupTargetsByAttribute.has(attr.LogicalName)
                ? Array.from(lookupTargetsByAttribute.get(attr.LogicalName)!)
                : undefined,
              isPrimaryId: attr.IsPrimaryId || false,
              isPrimaryName: attr.IsPrimaryName || false,
              isRequired: attr.RequiredLevel?.Value === 'ApplicationRequired' || attr.RequiredLevel?.Value === 'SystemRequired',
            })) || []

          // Process relationships
          const relationships: any[] = []

          // OneToMany relationships
          if (table.OneToManyRelationships) {
            for (const rel of table.OneToManyRelationships) {
              relationships.push({
                schemaName: rel.SchemaName,
                type: 'OneToMany',
                relatedTable: rel.ReferencingEntity,
                lookupColumn: rel.ReferencingAttribute || undefined,
              })
            }
          }

          // ManyToOne relationships
          if (table.ManyToOneRelationships) {
            for (const rel of table.ManyToOneRelationships) {
              relationships.push({
                schemaName: rel.SchemaName,
                type: 'ManyToOne',
                relatedTable: rel.ReferencedEntity,
                lookupColumn: rel.ReferencingAttribute || undefined,
              })
            }
          }

          // ManyToMany relationships
          if (table.ManyToManyRelationships) {
            for (const rel of table.ManyToManyRelationships) {
              const isEntity1 = rel.Entity1LogicalName === table.LogicalName
              relationships.push({
                schemaName: rel.SchemaName,
                type: 'ManyToMany',
                relatedTable: isEntity1 ? rel.Entity2LogicalName : rel.Entity1LogicalName,
                intersectTable: rel.IntersectEntityName,
              })
            }
          }

          return {
            logicalName: table.LogicalName,
            displayName: table.DisplayName?.UserLocalizedLabel?.Label || table.LogicalName,
            schemaName: table.SchemaName,
            isIntersect: table.IsIntersect || false,
            attributes,
            relationships,
          }
        } catch (error) {
          console.error(`Error fetching table ${tableId}:`, error)
          return null
        }
      })
    )

    // Filter out null results and sort by display name
    const validTables = tables
      .filter(t => t !== null)
      .sort((a, b) => (a?.displayName || '').localeCompare(b?.displayName || ''))

    logger.debug(`Successfully fetched ${validTables.length} out of ${tables.length} tables`)
    if (validTables.length > 0) {
      logger.debug('Sample tables:', validTables.slice(0, 3).map(t => ({
        name: t.logicalName,
        attrs: t.attributes.length,
        rels: t.relationships.length
      })))
    }

    return NextResponse.json({
      uniqueName: solution.uniquename,
      displayName: solution.friendlyname,
      version: solution.version,
      publisherPrefix: '',
      tables: validTables,
    })

  } catch (error) {
    console.error('[ERD Generator] Error:', error)
    return toClientError(error, { fallback: "Internal server error", status: 500 })
  }
}

/**
 * Map Dataverse attribute types to simplified types
 */
function mapAttributeType(attributeType: string): string {
  const typeMap: { [key: string]: string } = {
    'String': 'string',
    'Integer': 'int',
    'BigInt': 'bigint',
    'Decimal': 'decimal',
    'Double': 'double',
    'DateTime': 'datetime',
    'Boolean': 'boolean',
    'Lookup': 'lookup',
    'Customer': 'lookup',
    'Owner': 'lookup',
    'Picklist': 'picklist',
    'State': 'state',
    'Status': 'status',
    'Money': 'money',
    'Memo': 'text',
    'Uniqueidentifier': 'guid',
  }
  return typeMap[attributeType] || attributeType.toLowerCase()
}
