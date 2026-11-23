import 'server-only'
import { z } from 'zod'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { fetchWithRetry } from '@/lib/graphFetch'
import { INVENTORY_QUERY_URL } from '@/lib/power-platform-inventory-api'
import { authorizeInventoryTenant } from './inventoryAccess.server'
import { inventoryResultTruncatedSchema } from './inventoryReportContracts'
import { InventoryReportError } from './inventoryReports.server'
import { inventoryLiteral, inventoryQueryKql, inventoryWhere, type InventoryQuery } from './inventoryQuery'
import { reconcileInventoryRecords, type ConsolidatedReportId, type ConsolidatedSnapshot } from './inventoryConsolidated'

const PAGE_SIZE = 1000
const MAX_PAGES = 25
const pageSchema = z.object({
  data: z.array(z.record(z.string(), z.unknown())).max(PAGE_SIZE),
  skipToken: z.string().max(32768).nullish(),
  resultTruncated: inventoryResultTruncatedSchema.optional(),
})

export function buildConsolidatedInventoryQuery(tenantId: string): InventoryQuery {
  const fields = [
    'displayName', 'ownerId', 'owner', 'createdBy', 'createdByName', 'createdAt',
    'lastModifiedAt', 'isManaged', 'isQuarantined', 'environmentType', 'environmentGroupId',
    'lastUsed', 'subType', 'status', 'createdIn',
  ]
  return {
    TableName: 'PowerPlatformResources',
    Clauses: [
      inventoryWhere('tenantId', '=~', [inventoryLiteral(tenantId)]),
      { $type: 'extend', FieldName: 'properties', Expression: 'parse_json(properties)' },
      { $type: 'project', FieldList: [
        'id', 'tenantId', 'name', 'type', 'location',
        ...fields.map(field => `${field} = properties.${field}`),
        'reportedEnvironmentId = tostring(properties.environmentId)',
        'usageResourceId = tostring(properties.resourceId)',
        'usageResourceType = tostring(properties.resourceType)',
      ] },
      { $type: 'orderby', FieldNamesAscDesc: { id: 'asc' } },
    ],
  }
}

export async function getConsolidatedInventorySnapshot(
  reportId: ConsolidatedReportId, options: { tenant?: string; signal?: AbortSignal } = {},
): Promise<ConsolidatedSnapshot> {
  const { tenantId } = await authorizeInventoryTenant(options.tenant)
  const token = await getPowerPlatformTokenForUser()
  const query = buildConsolidatedInventoryQuery(tenantId)
  const signal = AbortSignal.any([AbortSignal.timeout(100_000), ...(options.signal ? [options.signal] : [])])
  const rows: Record<string, unknown>[] = []
  const seen = new Set<string>()
  let skipToken: string | undefined
  let pages = 0
  let reason: ConsolidatedSnapshot['coverage']['reason'] = 'page-limit'
  while (pages < MAX_PAGES) {
    const response = await fetchWithRetry(INVENTORY_QUERY_URL, {
      method: 'POST', cache: 'no-store', redirect: 'error', signal,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...query, Options: { Top: PAGE_SIZE, ...(skipToken ? { SkipToken: skipToken } : {}) } }),
    }, { maxAttempts: 2, timeoutMs: 20_000, maxResponseBytes: 10 * 1024 * 1024, label: 'Consolidated Power Platform inventory' })
    if (!response.ok) throw new InventoryReportError(response.status, 'Inventory access failed. Verify the selected tenant, Power Platform administrator role, and delegated consent.')
    const parsed = pageSchema.safeParse(await response.json())
    if (!parsed.success) throw new InventoryReportError(502, 'The inventory provider returned an invalid page.')
    for (const row of parsed.data.data) {
      if (typeof row.tenantId !== 'string' || row.tenantId.toLowerCase() !== tenantId.toLowerCase()
        || typeof row.id !== 'string' || !row.id || typeof row.type !== 'string' || !row.type) {
        throw new InventoryReportError(502, 'Inventory identity or tenant did not match the authorized query.')
      }
    }
    rows.push(...parsed.data.data)
    pages++
    const cursor = parsed.data.skipToken || undefined
    if (!cursor) {
      reason = parsed.data.resultTruncated === true ? 'provider-truncation'
        : parsed.data.resultTruncated === false ? 'complete' : 'not-reported'
      break
    }
    if (seen.has(cursor)) throw new InventoryReportError(502, 'Inventory continuation repeated. Refresh before continuing.')
    seen.add(cursor)
    skipToken = cursor
  }
  const { resources, ...reconciliation } = reconcileInventoryRecords(rows)
  return {
    reportId, tenantId, retrievedAt: new Date().toISOString(), resources, kql: inventoryQueryKql(query),
    coverage: { complete: reason === 'complete', reason, pages, returnedRows: rows.length, ...reconciliation },
  }
}
