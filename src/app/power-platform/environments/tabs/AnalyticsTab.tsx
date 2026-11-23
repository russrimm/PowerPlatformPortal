'use client'

import { formatResourceType } from '@/lib/utils'
import dynamic from 'next/dynamic'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { PIE_COLORS } from '../constants'

// Dynamic import for charts - loaded only when needed
const StoragePieChart = dynamic(() => import('../../../components/charts/StoragePieChart'), {
  ssr: false,
  loading: () => <div className="h-[200px] flex items-center justify-center text-sm text-(--portal-standard-muted)">Loading chart...</div>
})

interface InventoryQueryItem {
  friendlyName?: string
  environmentId?: string
  ownerId?: string
  resourceType?: string
  type?: string
  resourceCount?: number
}

interface InventoryQueryResult {
  loading: boolean
  error: string | null
  data: InventoryQueryItem[] | null
}

interface InventoryQueryResults {
  environmentCount: InventoryQueryResult
  ownerCount: InventoryQueryResult
  recentResources: InventoryQueryResult
}

interface AnalyticsTabProps {
  inventoryQueryResults: InventoryQueryResults
}

interface CountRow {
  label: string
  title: string
  count: number
}

function buildCountColumns(header: string): DataTableColumn<CountRow>[] {
  return [
    { key: 'label', header, rowHeader: true, className: 'text-xs wrap-anywhere', cell: (row) => <span title={row.title}>{row.label}</span> },
    { key: 'count', header: 'Count', numeric: true, className: 'text-xs font-mono', cell: (row) => row.count.toLocaleString() },
  ]
}

/**
 * Analytics Tab Component - displays resource analytics charts
 * 
 * Shows three analytics panels:
 * - Resources by Environment (Top 10) - pie chart and table
 * - Resources by Owner (Top 10) - pie chart and table
 * - Resources Created in Past 7d - pie chart and table
 * 
 * Each panel includes:
 * - Loading spinner
 * - Error display
 * - Pie chart visualization (using StoragePieChart)
 * - Data table with scrollable list
 */
export default function AnalyticsTab({ inventoryQueryResults }: AnalyticsTabProps) {
  return (
    <div className="space-y-6">
      {/* Resource Analytics */}
      <div className="bg-(--portal-standard-panel) rounded-lg shadow-sm border border-(--portal-standard-border) p-6">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Resources by Environment */}
          <div className="bg-(--portal-standard-surface) rounded-lg p-4 min-h-[400px] flex flex-col">
            <h5 className="font-semibold text-(--portal-standard-text) mb-3">By Environment (Top 10)</h5>
            {inventoryQueryResults.environmentCount.loading && (
              <div className="flex items-center justify-center py-8">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-(--portal-standard-info-text) dark:border-blue-400"></div>
              </div>
            )}
            {inventoryQueryResults.environmentCount.error && (
              <div className="text-sm text-(--portal-standard-danger-text) py-4">
                {inventoryQueryResults.environmentCount.error}
              </div>
            )}
            {!inventoryQueryResults.environmentCount.loading && !inventoryQueryResults.environmentCount.error && inventoryQueryResults.environmentCount.data && (
              <>
                {inventoryQueryResults.environmentCount.data.length === 0 ? (
                  <div className="text-sm text-(--portal-standard-muted) py-4">No data available</div>
                ) : (
                  <>
                    {/* Pie Chart */}
                    <div className="h-48 mb-4">
                      <StoragePieChart 
                        data={inventoryQueryResults.environmentCount.data.map((item) => ({
                          name: item.friendlyName || item.environmentId || 'Unknown',
                          value: item.resourceCount || 0
                        }))}
                        dataKey="value"
                        nameKey="name"
                        outerRadius={60}
                        height={192}
                        colors={PIE_COLORS}
                      />
                    </div>
                    
                    {/* Data Table */}
                    <div className="max-h-96 overflow-y-auto">
                      <DataTable<CountRow>
                        caption="Resources by environment"
                        columns={buildCountColumns('Environment')}
                        rows={inventoryQueryResults.environmentCount.data.map((item) => ({
                          label: item.friendlyName || item.environmentId || 'Unknown',
                          title: item.friendlyName || item.environmentId || '',
                          count: item.resourceCount || 0,
                        }))}
                        getRowKey={(row, idx) => `${idx}-${row.label}`}
                      />
                    </div>
                  </>
                )}
              </>
            )}
          </div>

          {/* Resources by Owner */}
          <div className="bg-(--portal-standard-surface) rounded-lg p-4 min-h-[400px] flex flex-col">
            <h5 className="font-semibold text-(--portal-standard-text) mb-3">By Owner (Top 10)</h5>
            {inventoryQueryResults.ownerCount.loading && (
              <div className="flex items-center justify-center py-8">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-(--portal-standard-info-text) dark:border-blue-400"></div>
              </div>
            )}
            {inventoryQueryResults.ownerCount.error && (
              <div className="text-sm text-(--portal-standard-danger-text) py-4">
                {inventoryQueryResults.ownerCount.error}
              </div>
            )}
            {!inventoryQueryResults.ownerCount.loading && !inventoryQueryResults.ownerCount.error && inventoryQueryResults.ownerCount.data && (
              <>
                {inventoryQueryResults.ownerCount.data.length === 0 ? (
                  <div className="text-sm text-(--portal-standard-muted) py-4">No data available</div>
                ) : (
                  <>
                    {/* Pie Chart */}
                    <div className="h-48 mb-4">
                      <StoragePieChart 
                        data={inventoryQueryResults.ownerCount.data.map((item) => ({
                          name: item.friendlyName || item.ownerId || 'Unknown',
                          value: item.resourceCount || 0
                        }))}
                        dataKey="value"
                        nameKey="name"
                        outerRadius={60}
                        height={192}
                        colors={PIE_COLORS}
                      />
                    </div>
                    
                    {/* Data Table */}
                    <div className="max-h-96 overflow-y-auto">
                      <DataTable<CountRow>
                        caption="Resources by owner"
                        columns={buildCountColumns('Owner')}
                        rows={inventoryQueryResults.ownerCount.data.map((item) => ({
                          label: item.friendlyName || item.ownerId || 'Unknown',
                          title: item.friendlyName || item.ownerId || '',
                          count: item.resourceCount || 0,
                        }))}
                        getRowKey={(row, idx) => `${idx}-${row.label}`}
                      />
                    </div>
                  </>
                )}
              </>
            )}
          </div>

          {/* Recent Resources (7d) */}
          <div className="bg-(--portal-standard-surface) rounded-lg p-4 min-h-[400px] flex flex-col">
            <h5 className="font-semibold text-(--portal-standard-text) mb-3">Created (Past 7d)</h5>
            {inventoryQueryResults.recentResources.loading && (
              <div className="flex items-center justify-center py-8">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-(--portal-standard-info-text) dark:border-blue-400"></div>
              </div>
            )}
            {inventoryQueryResults.recentResources.error && (
              <div className="text-sm text-(--portal-standard-danger-text) py-4">
                {inventoryQueryResults.recentResources.error}
              </div>
            )}
            {!inventoryQueryResults.recentResources.loading && !inventoryQueryResults.recentResources.error && inventoryQueryResults.recentResources.data && (
              <>
                {inventoryQueryResults.recentResources.data.length === 0 ? (
                  <div className="text-sm text-(--portal-standard-muted) py-4">No resources created in past 7 days</div>
                ) : (
                  <>
                    {/* Pie Chart */}
                    <div className="h-48 mb-4">
                      <StoragePieChart 
                        data={inventoryQueryResults.recentResources.data.map((item) => ({
                          name: formatResourceType(item.resourceType || item.type || '') || 'Unknown',
                          value: item.resourceCount || 0
                        }))}
                        dataKey="value"
                        nameKey="name"
                        outerRadius={60}
                        height={192}
                        colors={PIE_COLORS}
                      />
                    </div>
                    
                    {/* Data Table */}
                    <div className="max-h-96 overflow-y-auto">
                      <DataTable<CountRow>
                        caption="Recent resources"
                        columns={buildCountColumns('Type')}
                        rows={inventoryQueryResults.recentResources.data.map((item) => ({
                          label: item.resourceType || item.type || 'Unknown',
                          title: item.resourceType || item.type || '',
                          count: item.resourceCount || 0,
                        }))}
                        getRowKey={(row, idx) => `${idx}-${row.label}`}
                      />
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
