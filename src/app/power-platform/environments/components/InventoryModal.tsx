'use client'

import dynamic from 'next/dynamic'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

// Charts are lazy-loaded so recharts stays out of this modal's bundle. Matches
// the boundary AnalyticsTab and EnvironmentsClient already use.
const chartLoading = () => (
  <div className="h-[200px] flex items-center justify-center text-sm text-(--portal-standard-muted)">
    Loading chart...
  </div>
)

const StoragePieChart = dynamic(() => import('@/app/components/charts/StoragePieChart'), {
  ssr: false,
  loading: chartLoading,
})

const InventoryTypeBarChart = dynamic(() => import('./InventoryTypeBarChart'), {
  ssr: false,
  loading: chartLoading,
})

interface InventoryItem {
  type?: string
  resourceCount?: number
}

interface InventoryData {
  data: InventoryItem[]
}

interface QueryResult {
  loading: boolean
  error: string | null
  data: any[]
}

interface InventoryQueryResults {
  environmentCount: QueryResult
  ownerCount: QueryResult
  recentResources: QueryResult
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

interface InventoryModalProps {
  modal: {
    open: boolean
    data: InventoryData | null
    title: string
    loading: boolean
    error: string | null
    view: string
  }
  setModal: (modal: { open: boolean; data: InventoryData | null; title: string; loading: boolean; error: string | null; view: string }) => void
  inventorySearchTerm: string
  setInventorySearchTerm: (term: string) => void
  inventorySortBy: string
  setInventorySortBy: (sortBy: string) => void
  inventorySortDir: string
  setInventorySortDir: (dir: string) => void
  inventoryQueryResults: InventoryQueryResults
  formatResourceType: (type: string) => string
}

export default function InventoryModal({
  modal,
  setModal,
  inventorySearchTerm,
  setInventorySearchTerm,
  inventorySortBy,
  setInventorySortBy,
  inventorySortDir,
  setInventorySortDir,
  inventoryQueryResults,
  formatResourceType
}: InventoryModalProps) {
  if (!modal.open) return null

  return (
    <Dialog open={modal.open} onOpenChange={(open) => {
      if (!open) {
        setModal({ open: false, data: null, title: '', loading: false, error: null, view: 'summary' })
        setInventorySearchTerm('')
      }
    }}>
      <DialogContent
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="bg-(--portal-standard-panel) rounded-lg shadow-2xl w-full max-w-7xl h-[90vh] overflow-hidden flex flex-col"
      >
        <div className="bg-gradient-to-r from-blue-500 to-portal-accent-teal-solid-hover dark:from-blue-700 dark:to-portal-accent-teal-solid-hover text-white px-6 py-4 flex items-center justify-between">
          <DialogTitle className="text-xl font-semibold">{modal.title}</DialogTitle>
          <button
              type="button"
              onClick={() => {
                setModal({ open: false, data: null, title: '', loading: false, error: null, view: 'summary' })
                setInventorySearchTerm('')
              }}
              className="text-white hover:text-gray-200 text-2xl leading-none"
              aria-label="Close"
            >
              ×
            </button>
        </div>
        <div className="flex-1 overflow-auto p-6">
          {modal.loading && (
            <div className="flex items-center justify-center py-12">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-(--portal-standard-info-text) dark:border-blue-400"></div>
            </div>
          )}
          {modal.error && (
            <div className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 text-(--portal-standard-danger-text) px-4 py-3 rounded">
              <div className="font-semibold mb-1">Error loading inventory</div>
              <div className="text-sm">{modal.error}</div>
            </div>
          )}
          {!modal.loading && !modal.error && modal.data && (
            <div>
              {/* Search and Sort Controls */}
              <div className="mb-4 flex items-center gap-3">
                <input
                  aria-label="Search resource types"
                  type="text"
                  placeholder="Search resource types..."
                  value={inventorySearchTerm}
                  onChange={(e) => setInventorySearchTerm(e.target.value)}
                  className="flex-1 px-4 py-2 border border-(--portal-standard-border) rounded-lg bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent"
                />
                <select
                  value={inventorySortBy}
                  onChange={(e) => setInventorySortBy(e.target.value)}
                  className="px-3 py-2 border border-(--portal-standard-border) rounded-lg bg-(--portal-standard-panel) text-(--portal-standard-text)"
                  aria-label="Sort by"
                >
                  <option value="count">Sort by Count</option>
                  <option value="type">Sort by Type</option>
                </select>
                <button
                  type="button"
                  onClick={() => setInventorySortDir(inventorySortDir === 'asc' ? 'desc' : 'asc')}
                  className="px-3 py-2 border border-(--portal-standard-border) rounded-lg bg-(--portal-standard-panel) hover:bg-(--portal-standard-border)/30"
                >
                  {inventorySortDir === 'asc' ? '↑' : '↓'}
                </button>
              </div>
              {modal.data.data && modal.data.data.length > 0 ? (
                <div className="mb-6">
                  {(() => {
                    // Aggregate by resource type across all environments
                    const aggregatedData = modal.data.data.reduce((acc, item) => {
                      const type = item.type || ''
                      if (!acc[type]) {
                        acc[type] = { type, resourceCount: 0 }
                      }
                      const existing = acc[type]
                      if (existing) {
                        existing.resourceCount = (existing.resourceCount || 0) + (item.resourceCount || 0)
                      }
                      return acc
                    }, {} as Record<string, InventoryItem>)
                    
                    const aggregatedArray = Object.values(aggregatedData)
                    
                    return (
                      <InventoryTypeBarChart
                        data={aggregatedArray
                          .filter(item => !inventorySearchTerm || item.type?.toLowerCase().includes(inventorySearchTerm.toLowerCase()))
                          .sort((a, b) => {
                            if (inventorySortBy === 'count') {
                              const diff = (b.resourceCount || 0) - (a.resourceCount || 0)
                              return inventorySortDir === 'asc' ? -diff : diff
                            } else {
                              const aType = a.type || ''
                              const bType = b.type || ''
                              const comp = aType.localeCompare(bType)
                              return inventorySortDir === 'asc' ? comp : -comp
                            }
                          })
                          .map(item => ({
                            name: formatResourceType(item.type || ''),
                            count: item.resourceCount || 0,
                            fullType: item.type
                          }))}
                      />
                    )
                  })()}
                </div>
              ) : (
                <div className="text-center py-12 text-(--portal-standard-muted)">
                  No inventory data available
                </div>
              )}

              {/* Live Query Results with Pie Charts */}
              <div className="mt-6 pt-6 border-t border-(--portal-standard-border)">
                <h4 className="text-lg font-semibold text-(--portal-standard-text) mb-4">Resource Analytics</h4>
                
                {/* Query Results Grid */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  
                  {/* Resources by Environment */}
                  <div className="bg-(--portal-standard-surface) rounded-lg p-4">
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
                              {(() => {
                                const COLORS = ['#6366f1', '#8b5cf6', '#ec4899', '#f43f5e', '#f97316', '#eab308', '#84cc16', '#22c55e', '#14b8a6', '#06b6d4']
                                const data = inventoryQueryResults.environmentCount.data.map((item: any, index: number) => ({
                                  name: item.environmentId || 'Unknown',
                                  value: item.resourceCount || 0,
                                  fill: COLORS[index % COLORS.length]
                                }))
                                
                                return (
                                  <StoragePieChart 
                                    data={data}
                                    dataKey="value"
                                    nameKey="name"
                                    outerRadius={60}
                                    height={192}
                                    colors={COLORS}
                                  />
                                )
                              })()}
                            </div>
                            
                            {/* Data Table */}
                            <div className="max-h-48 overflow-y-auto">
                              <DataTable<CountRow>
                                caption="Resources by environment"
                                columns={buildCountColumns('Environment')}
                                rows={inventoryQueryResults.environmentCount.data.map((item: any) => ({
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
                  <div className="bg-(--portal-standard-surface) rounded-lg p-4">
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
                              {(() => {
                                const COLORS = ['#6366f1', '#8b5cf6', '#ec4899', '#f43f5e', '#f97316', '#eab308', '#84cc16', '#22c55e', '#14b8a6', '#06b6d4']
                                const data = inventoryQueryResults.ownerCount.data.map((item: any, index: number) => ({
                                  name: item.ownerId || 'Unknown',
                                  value: item.resourceCount || 0,
                                  fill: COLORS[index % COLORS.length]
                                }))
                                
                                return (
                                  <StoragePieChart 
                                    data={data}
                                    dataKey="value"
                                    nameKey="name"
                                    outerRadius={60}
                                    height={192}
                                    colors={COLORS}
                                  />
                                )
                              })()}
                            </div>
                            
                            {/* Data Table */}
                            <div className="max-h-48 overflow-y-auto">
                              <DataTable<CountRow>
                                caption="Resources by owner"
                                columns={buildCountColumns('Owner')}
                                rows={inventoryQueryResults.ownerCount.data.map((item: any) => ({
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
                  <div className="bg-(--portal-standard-surface) rounded-lg p-4">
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
                              {(() => {
                                const COLORS = ['#6366f1', '#8b5cf6', '#ec4899', '#f43f5e', '#f97316', '#eab308', '#84cc16', '#22c55e', '#14b8a6', '#06b6d4']
                                const data = inventoryQueryResults.recentResources.data.map((item: any, index: number) => ({
                                  name: item.resourceType || item.type || 'Unknown',
                                  value: item.resourceCount || 0,
                                  fill: COLORS[index % COLORS.length]
                                }))
                                
                                return (
                                  <StoragePieChart 
                                    data={data}
                                    dataKey="value"
                                    nameKey="name"
                                    outerRadius={60}
                                    height={192}
                                    colors={COLORS}
                                  />
                                )
                              })()}
                            </div>
                            
                            {/* Data Table */}
                            <div className="max-h-48 overflow-y-auto">
                              <DataTable<CountRow>
                                caption="Recent resources"
                                columns={buildCountColumns('Type')}
                                rows={inventoryQueryResults.recentResources.data.map((item: any) => ({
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
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
