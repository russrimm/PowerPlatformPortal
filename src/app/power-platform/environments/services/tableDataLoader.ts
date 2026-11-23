import { getErrorMessage, isObjectRecord } from '../types'

export interface TableDataTarget {
  logicalName: string
  displayName?: string | null
  logicalCollectionName?: string | null
  entitySetName?: string | null
}

export interface TableDataModalView {
  open: boolean
  items: unknown[]
  title: string
  loading: boolean
  error: string | null
  columns: string[]
  instanceUrl: string | null
  logicalName: string | null
  entitySetName: string | null
  displayName: string | null
}

interface LoadTableDataOptions {
  table: TableDataTarget
  instanceUrl: string
  toDataverseApiUrl: (url: string) => string
  fetchJson: (url: string) => Promise<unknown>
  setTableDataModal: (state: TableDataModalView) => void
}

function toRecordList(value: unknown): Array<Record<string, unknown>> {
  if (!isObjectRecord(value) || !Array.isArray(value.value)) return []
  return value.value.filter(isObjectRecord)
}

/**
 * Loads up to 100 rows of a Dataverse table (with lookup columns expanded when
 * the provider accepts it) and publishes loading, success, and failure states
 * to the table data modal. Used for the initial open and for Refresh.
 */
export async function loadTableData({
  table,
  instanceUrl,
  toDataverseApiUrl,
  fetchJson,
  setTableDataModal,
}: LoadTableDataOptions): Promise<void> {
  const tableName = table.displayName || table.logicalName
  const base = {
    open: true,
    instanceUrl,
    logicalName: table.logicalName,
    displayName: tableName,
  }

  setTableDataModal({
    ...base,
    items: [],
    title: `${tableName} Data`,
    loading: true,
    error: null,
    columns: [],
    entitySetName: null,
  })

  try {
    const apiUrl = toDataverseApiUrl(instanceUrl)

    // Step 1: Get entity metadata to find EntitySetName and navigation properties (lookups)
    let entitySet = table.logicalCollectionName || table.entitySetName || `${table.logicalName}s`
    let expandClause = ''
    try {
      const metadataParams = new URLSearchParams({
        instanceUrl: apiUrl,
        entitySet: 'EntityDefinitions',
        '$filter': `LogicalName eq '${table.logicalName}'`,
        '$select': 'LogicalName,EntitySetName',
        '$expand': 'ManyToOneRelationships($select=ReferencingEntityNavigationPropertyName)',
      })
      const metadata = toRecordList(await fetchJson(`/api/power-platform/dataverse/query?${metadataParams.toString()}`))[0]

      if (typeof metadata?.EntitySetName === 'string' && metadata.EntitySetName) {
        entitySet = metadata.EntitySetName
      }

      if (Array.isArray(metadata?.ManyToOneRelationships)) {
        const navProperties = metadata.ManyToOneRelationships
          .map((rel: unknown) => (isObjectRecord(rel) ? rel.ReferencingEntityNavigationPropertyName : undefined))
          .filter((name: unknown): name is string => typeof name === 'string' && name.trim() !== '')
          // Filter out properties that can't be expanded (elastic tables, file columns, complex types)
          .filter((name: string) => {
            const lower = name.toLowerCase()
            return !lower.includes('additionalcontext') &&
                   !lower.includes('outputs') &&
                   !lower.includes('inputs') &&
                   !lower.includes('context') &&
                   !lower.startsWith('file_')
          })

        if (navProperties.length > 0) {
          // Limit to first 10 navigation properties to avoid exceeding Dataverse's 15 link-entity limit
          expandClause = navProperties.slice(0, 10).join(',')
        }
      }
    } catch (metaError) {
      console.warn('Failed to fetch entity metadata for expand, proceeding without expand:', metaError)
    }

    // Step 2: Query table data with all lookups expanded
    const params = new URLSearchParams({
      instanceUrl: apiUrl,
      entitySet,
      '$top': '100',
    })

    let items: Array<Record<string, unknown>> = []

    // Try querying with expand clause first, fall back to no expand if it fails
    if (expandClause) {
      params.set('$expand', expandClause)

      try {
        items = toRecordList(await fetchJson(`/api/power-platform/dataverse/query?${params.toString()}`))
      } catch (expandError) {
        // If expand fails (e.g., non-navigable properties), retry without expand
        console.warn('Query with $expand failed, retrying without expand:', getErrorMessage(expandError))
        params.delete('$expand')
        items = toRecordList(await fetchJson(`/api/power-platform/dataverse/query?${params.toString()}`))
      }
    } else {
      items = toRecordList(await fetchJson(`/api/power-platform/dataverse/query?${params.toString()}`))
    }

    // Extract column names from first item, including expanded navigation properties
    const columns = items.length > 0 ? Object.keys(items[0]).filter(k => !k.startsWith('@') && k !== 'odata.etag') : []

    setTableDataModal({
      ...base,
      items,
      title: `${tableName} Data (${items.length} records)`,
      loading: false,
      error: null,
      columns,
      entitySetName: entitySet,
    })
  } catch (e) {
    setTableDataModal({
      ...base,
      items: [],
      title: `${tableName} Data`,
      loading: false,
      error: getErrorMessage(e),
      columns: [],
      entitySetName: null,
    })
  }
}
