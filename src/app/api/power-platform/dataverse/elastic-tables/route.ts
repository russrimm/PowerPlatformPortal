import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { getDataverseTokenForUser } from '@/lib/graphClient'
import { isValidDataverseUrl, normalizeDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'

export const runtime = 'nodejs'

/**
 * GET /api/power-platform/dataverse/elastic-tables?instanceUrl=...
 *
 * Lists every elastic (Cosmos DB backed) table in a Dataverse environment so the
 * elastic log viewer can browse any of them, not just `flowlog`.
 *
 * `EntityMetadata.TableType` is a string that is `Elastic` for elastic tables and
 * `Standard` otherwise:
 * https://learn.microsoft.com/power-apps/developer/data-platform/create-elastic-tables
 *
 * Server-side `$filter` on TableType is not documented as supported, so the filter
 * is attempted first and falls back to filtering the projection client-side.
 */

interface LocalizedLabel {
  Label?: string
}

interface LocalizedValue {
  LocalizedLabels?: LocalizedLabel[]
  UserLocalizedLabel?: LocalizedLabel
}

interface EntityDefinition {
  LogicalName?: string
  SchemaName?: string
  EntitySetName?: string
  LogicalCollectionName?: string
  DisplayName?: LocalizedValue
  DisplayCollectionName?: LocalizedValue
  Description?: LocalizedValue
  PrimaryIdAttribute?: string
  PrimaryNameAttribute?: string
  IsManaged?: boolean
  IsCustomEntity?: boolean
  TableType?: string
}

interface ElasticTable {
  logicalName: string
  schemaName: string | null
  entitySetName: string
  displayName: string
  displayCollectionName: string | null
  description: string | null
  primaryIdAttribute: string | null
  primaryNameAttribute: string | null
  isManaged: boolean
  isCustomEntity: boolean
}

const SELECT_COLUMNS = [
  'LogicalName',
  'SchemaName',
  'EntitySetName',
  'LogicalCollectionName',
  'DisplayName',
  'DisplayCollectionName',
  'Description',
  'PrimaryIdAttribute',
  'PrimaryNameAttribute',
  'IsManaged',
  'IsCustomEntity',
  'TableType',
].join(',')

function label(value: LocalizedValue | undefined): string | null {
  return value?.UserLocalizedLabel?.Label || value?.LocalizedLabels?.[0]?.Label || null
}

function toElasticTable(entity: EntityDefinition): ElasticTable | null {
  const logicalName = entity.LogicalName
  // Without an entity set name there is no queryable Web API collection, so the
  // viewer could not read the table even though the metadata row exists.
  const entitySetName = entity.EntitySetName || entity.LogicalCollectionName
  if (!logicalName || !entitySetName) return null

  return {
    logicalName,
    schemaName: entity.SchemaName || null,
    entitySetName,
    displayName: label(entity.DisplayName) || logicalName,
    displayCollectionName: label(entity.DisplayCollectionName),
    description: label(entity.Description),
    primaryIdAttribute: entity.PrimaryIdAttribute || null,
    primaryNameAttribute: entity.PrimaryNameAttribute || null,
    isManaged: entity.IsManaged === true,
    isCustomEntity: entity.IsCustomEntity === true,
  }
}

export async function GET(request: Request) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(request.url)
    const instanceUrl = searchParams.get('instanceUrl')

    if (!instanceUrl) {
      return Response.json({ error: 'Missing required parameter: instanceUrl' }, { status: 400 })
    }
    if (!isValidDataverseUrl(instanceUrl)) {
      return Response.json(
        { error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' },
        { status: 400 }
      )
    }

    const normalizedUrl = normalizeDataverseUrl(instanceUrl)!
    const dataverseToken = await getDataverseTokenForUser(normalizedUrl)

    const data = await cache10min(
      scopeCacheKey(`power-platform:dataverse-elastic-tables:${normalizedUrl}`, session),
      async () => {
        const headers = {
          Authorization: `Bearer ${dataverseToken}`,
          Accept: 'application/json',
          'OData-MaxVersion': '4.0',
          'OData-Version': '4.0',
          'Content-Type': 'application/json',
        }

        const base = `${normalizedUrl}/api/data/v9.2/EntityDefinitions`

        const fetchDefinitions = async (useServerFilter: boolean) => {
          const url = new URL(base)
          url.searchParams.set('$select', SELECT_COLUMNS)
          if (useServerFilter) {
            url.searchParams.set('$filter', "TableType eq 'Elastic'")
          }

          const response = await fetch(url.toString(), { method: 'GET', headers })
          if (!response.ok) {
            const text = await response.text()
            return { ok: false as const, status: response.status, text }
          }
          const json = (await response.json()) as { value?: EntityDefinition[] }
          return { ok: true as const, value: Array.isArray(json.value) ? json.value : [] }
        }

        let filteredServerSide = true
        let result = await fetchDefinitions(true)

        if (!result.ok) {
          // A rejected $filter is a query-shape problem, not an auth problem, so
          // retrying unfiltered is worthwhile. Anything else is a real failure.
          if (result.status !== 400) {
            throw new Error(
              `Failed to list elastic tables: ${result.status} ${result.text.substring(0, 200)}`
            )
          }
          logger.debug('[Elastic Tables] Server-side TableType filter rejected, retrying unfiltered')
          filteredServerSide = false
          result = await fetchDefinitions(false)
          if (!result.ok) {
            throw new Error(
              `Failed to list elastic tables: ${result.status} ${result.text.substring(0, 200)}`
            )
          }
        }

        const tables = result.value
          // Re-check TableType even when the server filtered, so a silently ignored
          // $filter cannot leak standard tables into the elastic-only list.
          .filter((entity) => entity.TableType === 'Elastic')
          .map(toElasticTable)
          .filter((table): table is ElasticTable => table !== null)
          .sort((a, b) => a.displayName.localeCompare(b.displayName))

        return { value: tables, count: tables.length, filteredServerSide }
      }
    )

    return Response.json(data)
  } catch (error) {
    console.error('[Elastic Tables] Error:', error)
    return toClientError(error, {
      fallback: 'Failed to list elastic tables',
      logPrefix: 'Elastic Tables',
    })
  }
}
