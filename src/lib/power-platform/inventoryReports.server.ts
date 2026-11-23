import 'server-only'

import { z } from 'zod'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { fetchWithRetry } from '@/lib/graphFetch'
import { INVENTORY_QUERY_URL } from '@/lib/power-platform-inventory-api'
import { authorizeInventoryTenant } from './inventoryAccess.server'
import { inventoryResultTruncatedSchema, type InventoryReportFilters, type InventoryReportPreset, type InventoryPresetPage } from './inventoryReportContracts'
import { buildInventoryPresetQuery } from './inventoryReportQueries'
import { inventoryQueryKql } from './inventoryQuery'

export class InventoryReportError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

const providerPageSchema = z.object({
  data: z.array(z.record(z.string(), z.unknown())).max(1000),
  skipToken: z.string().max(32768).nullish(),
  resultTruncated: inventoryResultTruncatedSchema.optional(),
})
const aggregateCountSchema = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
  .pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER))

export async function getInventoryPresetPage(
  preset: InventoryReportPreset,
  filters: InventoryReportFilters,
  options: { tenant?: string; skipToken?: string; signal?: AbortSignal } = {},
): Promise<InventoryPresetPage> {
  const { tenantId } = await authorizeInventoryTenant(options.tenant)
  const { query, columns, aggregate } = buildInventoryPresetQuery(preset.id, tenantId, filters)
  const token = await getPowerPlatformTokenForUser()
  const signal = AbortSignal.any([AbortSignal.timeout(90_000), ...(options.signal ? [options.signal] : [])])
  const response = await fetchWithRetry(INVENTORY_QUERY_URL, {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    signal,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...query,
      Options: { Top: Number(filters.pageSize), ...(options.skipToken ? { SkipToken: options.skipToken } : {}) },
    }),
  }, { maxAttempts: 2, timeoutMs: 20_000, maxResponseBytes: 10 * 1024 * 1024, label: 'Power Platform inventory' })
  if (!response.ok) throw new InventoryReportError(response.status, 'Inventory query failed.')

  const page = providerPageSchema.safeParse(await response.json())
  if (!page.success || page.data.data.length > Number(filters.pageSize)) {
    throw new InventoryReportError(502, 'Invalid inventory response.')
  }
  const cursor = page.data.skipToken || null
  if (cursor && cursor === options.skipToken) {
    throw new InventoryReportError(502, 'Inventory continuation repeated.')
  }
  const data = page.data.data.map(row => {
    if (typeof row.tenantId !== 'string' || row.tenantId.toLowerCase() !== tenantId.toLowerCase()) {
      throw new InventoryReportError(502, 'Inventory response did not match the authorized tenant.')
    }
    if (!aggregate && (typeof row.id !== 'string' || !row.id)) {
      throw new InventoryReportError(502, 'Inventory resource identity was missing.')
    }
    if (aggregate) {
      const count = aggregateCountSchema.safeParse(row.resourceCount)
      if (!count.success) throw new InventoryReportError(502, 'Invalid inventory aggregate.')
      row.resourceCount = count.data
    }
    // Return only the curated projection, never unexpected provider fields.
    return Object.fromEntries(columns.map(column => [column, row[column] ?? null]))
  })
  return {
    reportId: preset.id, tenantId, retrievedAt: new Date().toISOString(),
    data, columns, skipToken: cursor, hasMore: cursor !== null,
    resultTruncated: !!cursor || page.data.resultTruncated === true,
    kql: inventoryQueryKql(query), notice: preset.notice,
  }
}
