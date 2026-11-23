'use client'

import { formatResourceType } from '@/lib/utils'

interface CapacityItem {
  capacityType?: string
  actualConsumption?: number
}

interface EnvironmentProperties {
  displayName?: string
  capacity?: CapacityItem[]
}

interface Environment {
  id?: string
  name: string
  properties?: EnvironmentProperties
}

interface EnvironmentDetail {
  properties?: EnvironmentProperties
}

interface EnvironmentTransient {
  detail?: EnvironmentDetail
}

interface EnvironmentData {
  value: Environment[]
}

interface SummaryData {
  totalCount: number
  envTypeCounts: {
    Production: number
    Sandbox: number
    Developer: number
    Teams: number
    Trial: number
  }
  totalDatabase: number
  totalLog: number
  totalFile: number
}

interface TenantInventoryItem {
  type: string
  resourceCount: number
}

interface TenantInventoryData {
  loading: boolean
  error: string | null
  data: TenantInventoryItem[] | null
}

interface SummaryTabProps {
  summaryData: SummaryData
  environmentsData: EnvironmentData
  envTransient: Record<string, EnvironmentTransient>
  tenantInventoryData: TenantInventoryData
}

/**
 * Summary Tab Component - displays environment overview statistics
 * 
 * Shows:
 * - Total environment counts by type (Production, Sandbox, Developer, Teams, Trial)
 * - Total capacity consumption (Database, Log, File)
 * - Resource inventory (top 8 resource types)
 * - Top 5 environments by storage usage
 */
export default function SummaryTab({
  summaryData,
  environmentsData,
  envTransient,
  tenantInventoryData
}: SummaryTabProps) {
  /**
   * Formats bytes (in MB) to human-readable format
   */
  const formatBytes = (mb: number): string => {
    if (mb === 0) return '0 MB'
    const gb = mb / 1024
    return gb < 1 ? `${mb.toFixed(2)} MB` : `${gb.toFixed(2)} GB`
  }

  return (
    <div className="space-y-6">
      {/* Summary Cards Grid */}
      <div className="bg-(--portal-standard-panel) rounded-lg shadow-sm border border-(--portal-standard-border) p-6">
        <h2 className="text-xl font-semibold text-(--portal-standard-text) dark:text-white mb-6">Environment Summary</h2>
        
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Total Environments */}
          <div>
            <h3 className="text-base font-semibold text-(--portal-standard-text) dark:text-white mb-4">Total Environments</h3>
            <div className="space-y-3">
              {(() => {
                const envTypes = [
                  { 
                    name: 'Production', 
                    count: summaryData.envTypeCounts.Production, 
                    bgColor: 'bg-green-600 dark:bg-green-500',
                    textColor: 'text-(--portal-standard-success-text)'
                  },
                  { 
                    name: 'Sandbox', 
                    count: summaryData.envTypeCounts.Sandbox, 
                    bgColor: 'bg-orange-600 dark:bg-orange-500',
                    textColor: 'text-(--portal-standard-warning-text)'
                  },
                  { 
                    name: 'Developer', 
                    count: summaryData.envTypeCounts.Developer, 
                    bgColor: 'bg-portal-accent-teal-solid dark:bg-portal-accent-teal-chart',
                    textColor: 'text-portal-accent-teal-fg'
                  },
                  { 
                    name: 'Teams', 
                    count: summaryData.envTypeCounts.Teams, 
                    bgColor: 'bg-portal-accent-cyan-solid dark:bg-portal-accent-cyan-chart',
                    textColor: 'text-portal-accent-cyan-fg'
                  },
                  { 
                    name: 'Trial', 
                    count: summaryData.envTypeCounts.Trial, 
                    bgColor: 'bg-red-600 dark:bg-red-500',
                    textColor: 'text-(--portal-standard-danger-text)'
                  },
                ].filter(item => item.count > 0)
                
                const maxCount = Math.max(...envTypes.map(t => t.count), 1)
                
                return (
                  <>
                    {envTypes.map((envType, idx) => {
                      const widthPercentage = (envType.count / maxCount) * 100
                      return (
                        <div key={idx} className="space-y-1">
                          <div className="flex items-center justify-between px-2">
                            <div className="text-xs font-medium text-(--portal-standard-text)">{envType.name}</div>
                            <div className={`text-base font-bold ${envType.textColor}`}>{envType.count}</div>
                          </div>
                          <div 
                            className={`${envType.bgColor} rounded-full h-2 transition-all duration-300`} 
                            style={{ width: `${widthPercentage}%` }}
                          ></div>
                        </div>
                      )
                    })}
                    <div className="flex items-center justify-between px-3 py-2 bg-(--portal-standard-info-bg) rounded-lg mt-3">
                      <div className="text-xs font-medium text-(--portal-standard-text)">All Environments</div>
                      <div className="text-2xl font-bold text-(--portal-standard-info-text)">{summaryData.totalCount}</div>
                    </div>
                  </>
                )
              })()}
            </div>
          </div>

          {/* Total Capacity Consumption */}
          <div>
            <h3 className="text-base font-semibold text-(--portal-standard-text) dark:text-white mb-4">Total Capacity Consumption</h3>
            <div className="space-y-3">
              {(() => {
                const { totalDatabase, totalLog, totalFile } = summaryData
                
                const capacityItems = [
                  { label: 'Database', value: totalDatabase, bgColor: 'bg-portal-accent-purple-solid dark:bg-portal-accent-purple-chart', textColor: 'text-portal-accent-purple-fg' },
                  { label: 'Log', value: totalLog, bgColor: 'bg-orange-600 dark:bg-orange-500', textColor: 'text-(--portal-standard-warning-text)' },
                  { label: 'File', value: totalFile, bgColor: 'bg-portal-accent-cyan-solid dark:bg-portal-accent-cyan-chart', textColor: 'text-portal-accent-cyan-fg' }
                ]
                const maxCapacity = Math.max(...capacityItems.map(c => c.value), 1)
                
                return capacityItems.map((item, idx) => {
                  const widthPercentage = (item.value / maxCapacity) * 100
                  return (
                    <div key={idx} className="space-y-1">
                      <div className="flex items-center justify-between px-2">
                        <div className="text-xs font-medium text-(--portal-standard-text)">{item.label}</div>
                        <div className={`text-base font-bold ${item.textColor}`}>{formatBytes(item.value)}</div>
                      </div>
                      <div 
                        className={`${item.bgColor} rounded-full h-2 transition-all duration-300`} 
                        style={{ width: `${widthPercentage}%` }}
                      ></div>
                    </div>
                  )
                })
              })()}
            </div>
          </div>
          
          {/* Resource Inventory */}
          <div>
            <h3 className="text-base font-semibold text-(--portal-standard-text) dark:text-white mb-4">Resource Inventory</h3>
            {tenantInventoryData.loading && (
              <div className="flex justify-center py-8">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-portal-accent-indigo-border"></div>
              </div>
            )}
            {!tenantInventoryData.loading && tenantInventoryData.data && tenantInventoryData.data.length > 0 && (
              <div className="space-y-3">
                {(() => {
                  const sortedData = [...tenantInventoryData.data]
                    .sort((a, b) => (b.resourceCount || 0) - (a.resourceCount || 0))
                    .slice(0, 8)
                  
                  const maxCount = Math.max(...sortedData.map(r => r.resourceCount || 0), 1)
                  const colors = [
                    'bg-(--portal-standard-action) dark:bg-blue-500',
                    'bg-green-600 dark:bg-green-500',
                    'bg-amber-600 dark:bg-amber-500',
                    'bg-red-600 dark:bg-red-500',
                    'bg-portal-accent-purple-solid dark:bg-portal-accent-purple-chart',
                    'bg-pink-600 dark:bg-pink-500',
                    'bg-portal-accent-indigo-solid dark:bg-portal-accent-indigo-chart',
                    'bg-portal-accent-cyan-solid dark:bg-portal-accent-cyan-chart'
                  ]
                  
                  return (
                    <>
                      {sortedData.map((resource, idx) => {
                        const count = resource.resourceCount || 0
                        const widthPercentage = (count / maxCount) * 100
                        const displayName = formatResourceType(resource.type)
                        const truncatedName = displayName.length > 30 
                          ? displayName.substring(0, 30) + '...' 
                          : displayName
                        
                        return (
                          <div key={idx} className="space-y-1">
                            <div className="flex items-center justify-between px-2">
                              <div className="text-xs font-medium text-(--portal-standard-text) truncate" title={displayName}>
                                {truncatedName}
                              </div>
                              <div className="text-xs font-bold text-(--portal-standard-text) ml-2">
                                {count.toLocaleString()}
                              </div>
                            </div>
                            <div 
                              className={`${colors[idx]} rounded-full h-2 transition-all duration-300`}
                              style={{ width: `${widthPercentage}%` }}
                            ></div>
                          </div>
                        )
                      })}
                      {tenantInventoryData.data.length > 8 && (
                        <div className="text-xs text-(--portal-standard-muted) text-center pt-2">
                          Showing top 8 of {tenantInventoryData.data.length} resource types
                        </div>
                      )}
                    </>
                  )
                })()}
              </div>
            )}
            {!tenantInventoryData.loading && (!tenantInventoryData.data || tenantInventoryData.data.length === 0) && (
              <div className="text-center py-8 text-(--portal-standard-muted) text-sm">
                Resource inventory unavailable
              </div>
            )}
          </div>
        </div>
        
        {/* Top 5 Environments by Storage */}
        <div className="mt-6 pt-6 border-t border-(--portal-standard-border)">
          <h3 className="text-base font-semibold text-(--portal-standard-text) dark:text-white mb-4">Top 5 Environments by Storage</h3>
          {(() => {
            const envStorageData = environmentsData.value
              .map(env => {
                let dbMB = 0, logMB = 0, fileMB = 0
                const envKey = env.id || env.name
                const props = (envTransient[envKey]?.detail?.properties) || env.properties || {}
                
                if (Array.isArray(props.capacity)) {
                  props.capacity.forEach(cap => {
                    const type = String(cap.capacityType || '').toLowerCase()
                    const actual = Number(cap.actualConsumption) || 0
                    
                    if (type.includes('database')) dbMB += actual
                    else if (type.includes('log')) logMB += actual
                    else if (type.includes('file')) fileMB += actual
                  })
                }
                
                return {
                  name: props.displayName || env.name || 'Unknown',
                  totalStorage: dbMB + logMB + fileMB
                }
              })
              .filter(env => env.totalStorage > 0)
              .sort((a, b) => b.totalStorage - a.totalStorage)
              .slice(0, 5)
            
            if (envStorageData.length === 0) {
              return <div className="text-center py-4 text-(--portal-standard-muted) text-sm">No storage data</div>
            }
            
            const storageColors = ['bg-(--portal-standard-action)', 'bg-green-600', 'bg-amber-600', 'bg-red-600', 'bg-portal-accent-purple-solid']
            const maxStorage = Math.max(...envStorageData.map(e => e.totalStorage))
            
            return (
              <div className="space-y-3">
                {envStorageData.map((item, idx) => {
                  const widthPercentage = (item.totalStorage / maxStorage) * 100
                  const displayName = item.name.length > 40 ? item.name.substring(0, 40) + '...' : item.name
                  return (
                    <div key={idx} className="space-y-1">
                      <div className="flex items-center justify-between px-2">
                        <div className="text-xs font-medium text-(--portal-standard-text) truncate" title={item.name}>{displayName}</div>
                        <div className="text-xs font-bold text-(--portal-standard-text)">{formatBytes(item.totalStorage)}</div>
                      </div>
                      <div 
                        className={`${storageColors[idx]} rounded-full h-2 transition-all duration-300`}
                        style={{ width: `${widthPercentage}%` }}
                      ></div>
                    </div>
                  )
                })}
              </div>
            )
          })()}
        </div>
      </div>
    </div>
  )
}
