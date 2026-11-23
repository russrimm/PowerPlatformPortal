import InventoryReportsClient from './InventoryReportsClient'
import { verifyAuth } from '@/lib/api-auth'
import { getRequestedTenantId } from '@/lib/dal/tenant-context'
import { inventoryReportView, type InventoryReportSearch } from './inventoryReportView'

export interface InventoryReportPageProps {
  searchParams: Promise<InventoryReportSearch>
}

export interface InventoryReportEntryProps extends InventoryReportPageProps {
  reportId?: string
}

export default async function InventoryReportEntry({ searchParams, reportId: fixedReportId }: InventoryReportEntryProps) {
  const session = await verifyAuth()
  const params = await searchParams
  const requestedTenantId = session
    ? await getRequestedTenantId(Array.isArray(params.tenant) ? 'invalid-tenant-selection' : params.tenant)
    : null
  const { reportId, initialPresetFilters, initialPresetFiltersError, initialConsolidatedFilters, initialConsolidatedFiltersError } = inventoryReportView(
    fixedReportId ? { ...params, report: fixedReportId } : params,
  )
  return <InventoryReportsClient
    key={JSON.stringify([reportId, requestedTenantId, initialPresetFilters, initialPresetFiltersError, initialConsolidatedFilters, initialConsolidatedFiltersError])}
    requestedTenantId={requestedTenantId ?? undefined} initialSelectedReportId={reportId} autoRun={!!reportId}
    initialPresetFilters={initialPresetFilters} initialPresetFiltersError={initialPresetFiltersError}
    initialConsolidatedFilters={initialConsolidatedFilters} initialConsolidatedFiltersError={initialConsolidatedFiltersError} />
}
