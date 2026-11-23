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
  // Observed in live tenant inventory but not listed in Microsoft's inventory schema.
  'microsoft.powerpages/sites',
] as const

export const UNDOCUMENTED_INVENTORY_RESOURCE_TYPES: ReadonlySet<string> = new Set(['microsoft.powerpages/sites'])

export const inventoryReportFiltersSchema = z.object({
  asset: z.string().max(512).default(''),
  environmentId: z.string().max(512).default(''),
  ownerId: z.union([z.uuid(), z.literal('')]).default(''),
  resourceType: z.enum(['All', ...INVENTORY_RESOURCE_TYPES]).default('All'),
  days: z.string().regex(/^[1-9]\d{0,2}$/).refine(value => Number(value) <= 365).default('30'),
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
] as const

export function hasUnsupportedInventoryFilters(preset: InventoryReportPreset, suppliedKeys: Iterable<string>): boolean {
  const keys = new Set(suppliedKeys)
  return CAPABILITY_FILTERS.some(([field, capability]) => keys.has(field) && !preset[capability])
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
  kql: z.string(),
  notice: z.string(),
})

export type InventoryPresetPage = z.infer<typeof inventoryPresetPageSchema>
