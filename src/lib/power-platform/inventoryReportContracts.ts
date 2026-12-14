import { z } from 'zod'

export const INVENTORY_RESOURCE_TYPES = [
  'microsoft.powerapps/canvasapps',
  'microsoft.powerapps/modeldrivenapps',
  'microsoft.powerapps/codeapps',
  'microsoft.powerapps/apps',
  'microsoft.powerautomate/cloudflows',
  'microsoft.powerautomate/agentflows',
  'microsoft.powerautomate/m365agentflows',
  'microsoft.copilotstudio/agents',
  'microsoft.powerplatform/environments',
  'microsoft.powerplatform/environmentgroups',
  'microsoft.powerplatformconnector/connectors',
  'microsoft.powerpages/sites',
] as const

// Documented by Microsoft as preview, so field availability can change.
// https://learn.microsoft.com/en-us/power-platform/admin/inventory-schema#power-pages-sites-preview
export const PREVIEW_INVENTORY_RESOURCE_TYPES: ReadonlySet<string> = new Set(['microsoft.powerpages/sites'])

export const inventoryReportFiltersSchema = z.object({
  asset: z.string().max(512).default(''),
  search: z.string().max(512).default(''),
  environmentId: z.string().max(512).default(''),
  ownerId: z.union([z.uuid(), z.literal('')]).default(''),
  resourceType: z.enum(['All', ...INVENTORY_RESOURCE_TYPES]).default('All'),
  days: z.string().regex(/^[1-9]\d{0,2}$/).refine(value => Number(value) <= 365).default('30'),
  createdAfter: z.union([z.iso.date(), z.literal('')]).default(''),
  createdBefore: z.union([z.iso.date(), z.literal('')]).default(''),
  pageSize: z.enum(['100', '250', '500', '1000']).default('100'),
}).strict()

export type InventoryReportFilters = z.infer<typeof inventoryReportFiltersSchema>

// Power Platform's numeric enum is 0 = truncated, 1 = not truncated;
// ARG-style Boolean/string representations retain their usual meaning.
// https://learn.microsoft.com/en-us/rest/api/power-platform/resourcequery/resource-query/query-resources
export const inventoryResultTruncatedSchema = z.union([
  z.boolean(), z.literal(0), z.literal(1), z.literal('true'), z.literal('false'),
]).transform(value => value === true || value === 0 || value === 'true')

export interface InventoryReportPreset {
  id: string
  name: string
  description: string
  category: 'Counts and distribution' | 'Resource inventory' | 'Agents' | 'Connectors' | 'Environments and governance' | 'Usage and lifecycle'
  supportsEnvironment: boolean
  supportsOwner: boolean
  supportsDays?: boolean
  supportsResourceType?: boolean
  /** Free-text contains match across the resource name, display name, and ID. */
  supportsSearch?: boolean
  /** Created-on date range, inclusive of both days. */
  supportsCreatedRange?: boolean
  /** The report returns one row per item and is meaningful only for a single asset. */
  requiresAsset?: boolean
  sourceUrl: string
  /** Accessible name for `sourceUrl`; defaults to the inventory schema label. */
  sourceLabel?: string
  notice: string
}

const CAPABILITY_FILTERS = [
  ['environmentId', 'supportsEnvironment'],
  ['ownerId', 'supportsOwner'],
  ['resourceType', 'supportsResourceType'],
  ['days', 'supportsDays'],
  ['search', 'supportsSearch'],
  ['createdAfter', 'supportsCreatedRange'],
  ['createdBefore', 'supportsCreatedRange'],
] as const

export function hasUnsupportedInventoryFilters(preset: InventoryReportPreset, suppliedKeys: Iterable<string>): boolean {
  const keys = new Set(suppliedKeys)
  return CAPABILITY_FILTERS.some(([field, capability]) => keys.has(field) && !preset[capability])
}

/** True when the preset needs an asset ID or name and the filters do not carry one. */
export function isMissingRequiredInventoryAsset(preset: InventoryReportPreset, filters: InventoryReportFilters): boolean {
  return preset.requiresAsset === true && filters.asset.trim() === ''
}

export function inventoryReportSearchParams(preset: InventoryReportPreset, filters: InventoryReportFilters): URLSearchParams {
  const params = new URLSearchParams({ asset: filters.asset, pageSize: filters.pageSize })
  for (const [field, capability] of CAPABILITY_FILTERS) {
    if (preset[capability]) params.set(field, filters[field])
  }
  return params
}

export const inventoryPresetPageSchema = z.object({
  reportId: z.string(),
  tenantId: z.uuid(),
  retrievedAt: z.iso.datetime(),
  data: z.array(z.record(z.string(), z.unknown())).max(1000),
  columns: z.array(z.string()),
  skipToken: z.string().max(32768).nullable(),
  hasMore: z.boolean(),
  resultTruncated: z.boolean(),
  /** Provider-reported number of rows matching the query across all pages; for an aggregate report this counts groups. */
  totalRecords: z.number().int().nonnegative().nullish(),
  aggregate: z.boolean().optional(),
  kql: z.string(),
  notice: z.string(),
})

export type InventoryPresetPage = z.infer<typeof inventoryPresetPageSchema>
