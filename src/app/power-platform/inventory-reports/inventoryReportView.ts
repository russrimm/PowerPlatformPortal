import { getInventoryReportPreset } from '@/lib/power-platform/inventoryReportCatalog'
import {
  CONSOLIDATED_VIEWS, consolidatedFiltersSchema, resolveConsolidatedReport, type ConsolidatedFilters,
} from '@/lib/power-platform/inventoryConsolidated'
import {
  hasUnsupportedInventoryFilters,
  inventoryReportFiltersSchema,
  inventoryReportSearchParams,
  type InventoryReportFilters,
} from '@/lib/power-platform/inventoryReportContracts'

export type InventoryReportSearch = Record<string, string | string[] | undefined>

export function inventoryReportView(params: InventoryReportSearch) {
  const requestedReport = Array.isArray(params.report) || params.report === '' ? 'invalid-report-selection' : params.report
  const consolidated = resolveConsolidatedReport(requestedReport)
  const reportId = consolidated?.id ?? requestedReport
  let initialConsolidatedFilters: ConsolidatedFilters | undefined
  let initialConsolidatedFiltersError: string | undefined
  if (consolidated) {
    const input = Object.fromEntries(Object.entries(params).filter(([key]) => key !== 'report' && key !== 'tenant'))
    const parsed = consolidatedFiltersSchema.safeParse({ view: consolidated.view, ...input })
    if (!parsed.success || !CONSOLIDATED_VIEWS[consolidated.id].includes(parsed.data.view)) {
      initialConsolidatedFiltersError = 'Invalid report link filters or view. Check the activity window (1-365 days) and filter values. Repeated or unknown parameters are not accepted.'
    } else initialConsolidatedFilters = parsed.data
  }
  const preset = reportId ? getInventoryReportPreset(reportId) : undefined
  let initialPresetFilters: InventoryReportFilters | undefined
  let initialPresetFiltersError: string | undefined
  if (preset) {
    const input = Object.fromEntries(Object.entries(params).filter(([key]) => key !== 'report' && key !== 'tenant'))
    const parsed = inventoryReportFiltersSchema.safeParse(input)
    if (!parsed.success) {
      initialPresetFiltersError = 'Invalid preset link filters. Check the owner GUID, resource type, days (1–365), page size, and asset or environment ID length. Repeated fields, continuation tokens, and unknown parameters are not accepted.'
    } else if (hasUnsupportedInventoryFilters(preset, Object.keys(input))) {
      initialPresetFiltersError = 'This report does not support one or more filters in this link. Return to the report catalog to select a compatible report.'
    } else {
      initialPresetFilters = parsed.data
    }
  }
  return { reportId, initialPresetFilters, initialPresetFiltersError, initialConsolidatedFilters, initialConsolidatedFiltersError }
}

export function inventoryReportHref(reportId?: string, tenantId?: string, filters?: InventoryReportFilters | ConsolidatedFilters): string {
  const preset = reportId ? getInventoryReportPreset(reportId) : undefined
  const consolidated = resolveConsolidatedReport(reportId)
  const params = consolidated && filters && 'view' in filters ? new URLSearchParams(Object.entries(filters))
    : preset && filters && !('view' in filters) ? inventoryReportSearchParams(preset, filters) : new URLSearchParams()
  if (reportId) params.set('report', reportId)
  if (tenantId !== undefined) params.set('tenant', tenantId)
  return `/power-platform/inventory-reports${params.size ? `?${params}` : ''}`
}

export function inventoryReportSearch(params: URLSearchParams): InventoryReportSearch {
  return Object.fromEntries([...new Set(params.keys())].map(key => {
    const values = params.getAll(key)
    return [key, values.length === 1 ? values[0] : values]
  }))
}
