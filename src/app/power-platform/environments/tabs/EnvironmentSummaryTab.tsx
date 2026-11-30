'use client'

import dynamic from 'next/dynamic'
import { formatResourceType } from '@/lib/utils'
import { recoverPortalSession } from '@/lib/clientAuthRecovery'
import { EnvironmentTypeCard } from '../components/EnvironmentTypeCard'
import { PIE_COLORS } from '../constants'
import overviewStyles from '../environmentOverview.module.css'

const CapacityPieChart = dynamic(
  () => import('../components/CapacityPieChart').then(m => ({ default: m.CapacityPieChart })),
  { ssr: false, loading: () => <div className="h-32 animate-pulse rounded bg-(--portal-standard-surface)" /> }
)
const InventoryBarChart = dynamic(
  () => import('../components/InventoryBarChart').then(m => ({ default: m.InventoryBarChart })),
  { ssr: false, loading: () => <div className="h-32 animate-pulse rounded bg-(--portal-standard-surface)" /> }
)
const InventoryChartPanel = dynamic(() => import('../components/InventoryChartPanel'), {
  ssr: false,
  loading: () => <div className="h-32 animate-pulse rounded bg-(--portal-standard-surface)" />,
})

interface InventoryQueryResult<T> {
  loading: boolean
  error: string | null
  data: T[] | null
}

interface EnvironmentSummaryTabProps {
  summaryData: {
    totalCount: number
    envTypeCounts: Record<string, number>
    totalDatabase: number
    totalLog: number
    totalFile: number
  }
  environmentCountQuery?: InventoryQueryResult<{
    friendlyName?: string
    environmentId?: string
    resourceCount?: number
  }>
  ownerCountQuery?: InventoryQueryResult<{
    friendlyName?: string
    ownerId?: string
    resourceCount?: number
  }>
  recentResourcesQuery?: InventoryQueryResult<{
    resourceType?: string
    type?: string
    resourceCount?: number
  }>
  tenantInventoryData: {
    loading: boolean
    error: string | null
    data: Array<{
      type: string
      resourceCount: number
    }>
  }
  environmentsData: {
    value: Array<{
      id?: string
      name?: string
      properties?: {
        capacity?: Array<{
          capacityType?: string
          actualConsumption?: number
        }>
        displayName?: string
        linkedEnvironmentMetadata?: {
          instanceUrl?: string
        }
        instanceApiUrl?: string
        governanceConfiguration?: {
          protectionLevel?: string
        }
      }
    }>
  }
  envTransient: Record<string, {
    detail?: {
      properties?: {
        capacity?: Array<{
          capacityType?: string
          actualConsumption?: number
        }>
        displayName?: string
      }
    }
  }>
  formatBytes: (mb: number) => string
  onGrantSpnAccess?: (environment: any) => void
  grantSpnOps?: Record<string, { loading: boolean; error: string | null; success: string | null; requiresSignout?: boolean }>
}

export default function EnvironmentSummaryTab({
  summaryData,
  environmentCountQuery,
  ownerCountQuery,
  recentResourcesQuery,
  tenantInventoryData,
  environmentsData,
  envTransient,
  formatBytes,
  onGrantSpnAccess,
  grantSpnOps
}: EnvironmentSummaryTabProps) {
  const environmentCount = environmentCountQuery ?? { loading: false, error: null, data: null }
  const ownerCount = ownerCountQuery ?? { loading: false, error: null, data: null }
  const recentResources = recentResourcesQuery ?? { loading: false, error: null, data: null }

  // Prepare environment types data
  const envTypes = [
    { name: 'Production', count: summaryData.envTypeCounts.Production || 0, color: 'green' },
    { name: 'Sandbox', count: summaryData.envTypeCounts.Sandbox || 0, color: 'amber' },
    { name: 'Developer', count: summaryData.envTypeCounts.Developer || 0, color: 'cyan' },
    { name: 'Teams', count: summaryData.envTypeCounts.Teams || 0, color: 'blue' },
    { name: 'Trial', count: summaryData.envTypeCounts.Trial || 0, color: 'red' },
  ]

  // Prepare storage data for top 5 environments
  const envStorageData = environmentsData.value
    .map(env => {
      let dbMB = 0, logMB = 0, fileMB = 0
      const envKey = (env.id || env.name) as string
      const props = (envKey && envTransient[envKey]?.detail?.properties) || env.properties || {}
      
      if (Array.isArray(props.capacity)) {
        props.capacity.forEach(cap => {
          const type = String(cap.capacityType || '').toLowerCase()
          const actual = Number(cap.actualConsumption) || 0
          
          if (type.includes('database')) dbMB += actual
          else if (type.includes('log')) logMB += actual
          else if (type.includes('file')) fileMB += actual
        })
      }
      
      const displayName = props.displayName || env.name || 'Unknown'
      return {
        name: displayName.length > 30 ? displayName.substring(0, 30) + '...' : displayName,
        displayName,
        storage: dbMB + logMB + fileMB
      }
    })
    .filter(env => env.storage > 0)
    .sort((a, b) => b.storage - a.storage)
    .slice(0, 5)

  // Calculate capacity status (derived from existing data)
  const getTotalCapacity = () => summaryData.totalDatabase + summaryData.totalLog + summaryData.totalFile
  const totalCapacityMB = getTotalCapacity()
  
  // Derived capacity health indicator (can be customized with actual thresholds if available)
  const getCapacityStatus = () => {
    // These thresholds can be configured based on tenant capacity limits when available
    // For now, provide visual categorization based on total consumption scale
    const totalGB = totalCapacityMB / 1024
    
    if (totalGB < 100) return { label: 'Healthy', color: 'text-[var(--portal-standard-success-text)]', bgColor: 'bg-(--portal-standard-success-text)/10', borderColor: 'border-(--portal-standard-success-text)/30', icon: '✓' }
    if (totalGB < 500) return { label: 'Moderate', color: 'text-[var(--portal-standard-info-text)]', bgColor: 'bg-(--portal-standard-info-text)/10', borderColor: 'border-(--portal-standard-info-text)/30', icon: 'i' }
    if (totalGB < 1000) return { label: 'Elevated', color: 'text-[var(--portal-standard-warning-text)]', bgColor: 'bg-(--portal-standard-warning-text)/10', borderColor: 'border-(--portal-standard-warning-text)/30', icon: '⚡' }
    return { label: 'Review Needed', color: 'text-[var(--portal-standard-warning-text)]', bgColor: 'bg-(--portal-standard-warning-text)/10', borderColor: 'border-(--portal-standard-warning-text)/30', icon: '!' }
  }
  
  const capacityStatus = getCapacityStatus()

  // Compute managed vs unmanaged counts
  const managedCount = environmentsData.value.filter(
    env => env.properties?.governanceConfiguration?.protectionLevel === 'Standard'
  ).length
  const unmanagedCount = environmentsData.value.length - managedCount

  return (
    <section aria-label="Environment Overview dashboard" className={`${overviewStyles.dashboard} min-w-0 space-y-2 lg:space-y-0`}>
      <h2 className="sr-only">Environment Overview</h2>
      {/* Total Environments Count + Capacity Status */}
      <div className="portal-card border border-white/10 rounded-2xl px-3 py-2 lg:py-1 hover:border-(--portal-standard-border)/70 dark:hover:border-white/20 transition-all duration-300">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex items-center gap-2">
            <h3 className="text-[11px] font-medium text-(--portal-standard-muted) uppercase tracking-wide">Total Environments</h3>
            <span className="text-xl font-bold text-(--portal-standard-text) tabular-nums">{summaryData.totalCount}</span>
            <span className="text-[11px] font-medium text-(--portal-standard-muted)">active</span>
          </div>
          <div className="flex basis-full flex-wrap items-center gap-1.5 min-w-0 sm:basis-auto sm:flex-1">
            {envTypes.map((envType) => (
              <EnvironmentTypeCard key={envType.name} name={envType.name} count={envType.count} color={envType.color} />
            ))}
          </div>
          <div
            className={`flex items-center gap-2 px-2.5 py-1 rounded-lg border ${capacityStatus.bgColor} ${capacityStatus.borderColor} shrink-0`}
            title={`Capacity status: ${capacityStatus.label}`}
          >
            <span className={`text-sm font-bold ${capacityStatus.color}`} aria-hidden="true">{capacityStatus.icon}</span>
            <div className="flex items-baseline gap-1.5">
              <span className="text-[10px] font-medium text-(--portal-standard-muted) uppercase tracking-wide">Capacity</span>
              <span className={`text-sm font-bold ${capacityStatus.color}`}>{capacityStatus.label}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Analytics Grid - Enhanced Spacing and Hierarchy */}
      <div className={`${overviewStyles.summaryRow} grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3`}>
        {/* Capacity Consumption Chart */}
        <div className="portal-card @container min-w-0 rounded-2xl border p-3 lg:p-2">
          <h3 className="text-sm font-semibold text-[var(--portal-standard-text)] mb-2 lg:mb-1" title="Breakdown by type">Capacity Consumption</h3>
          <CapacityPieChart
            totalDatabase={summaryData.totalDatabase}
            totalLog={summaryData.totalLog}
            totalFile={summaryData.totalFile}
            formatBytes={formatBytes}
          />
        </div>

        {/* Resource Inventory Chart */}
        <div className="portal-card min-w-0 rounded-2xl border p-3 lg:p-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 mb-2 lg:mb-1">
            <h3 className="text-sm font-semibold text-[var(--portal-standard-text)]">Resource Inventory</h3>
            <span className="text-[11px] text-[var(--portal-standard-muted)]">
              {(() => {
                if (tenantInventoryData.data?.length > 0) {
                  const uniqueTypes = new Set(tenantInventoryData.data.map(item => item.type))
                  const totalResources = tenantInventoryData.data.reduce((sum, item) => sum + (item.resourceCount || 0), 0)
                  return `${totalResources.toLocaleString()} · ${uniqueTypes.size} types`
                } else if (tenantInventoryData.error) {
                  return 'Access required'
                }
                return ''
              })()}
            </span>
          </div>
          {tenantInventoryData.loading && (
            <div className="min-h-40 flex items-center justify-center">
              <div className="flex flex-col items-center gap-3">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-(--portal-standard-info-text)"></div>
                <p className="text-sm text-(--portal-standard-muted)">Loading inventory...</p>
              </div>
            </div>
          )}
          {!tenantInventoryData.loading && tenantInventoryData.error && onGrantSpnAccess && (
            <div className="space-y-4">
              <div className="p-4 bg-(--portal-standard-warning-text)/10 border border-(--portal-standard-warning-text)/30 rounded-lg">
                <div className="flex items-start gap-3">
                  <span className="text-2xl">⚠️</span>
                  <div className="flex-1">
                    <p className="text-sm font-medium text-amber-200 mb-1">
                      Access Required
                    </p>
                    <p className="text-xs text-(--portal-standard-warning-text)/80 mb-3">
                      {tenantInventoryData.error}
                    </p>
                    <p className="text-xs text-(--portal-standard-muted) mb-3">
                      Grant System Administrator access to any Dataverse environment below:
                    </p>
                  </div>
                </div>
              </div>
              
              {/* Show environments with Dataverse to grant access */}
              <div className="space-y-2 max-h-80 overflow-y-auto">
                {environmentsData.value
                  .filter(env => {
                    const props = env.properties || {}
                    return props.linkedEnvironmentMetadata?.instanceUrl || props.instanceApiUrl
                  })
                  .slice(0, 10)
                  .map(env => {
                    const envId = env.id || env.name
                    const props = env.properties || {}
                    const displayName = props.displayName || env.name || 'Unknown'
                    const grantOp = grantSpnOps?.[envId as string]
                    
                    // If signout required, show different UI
                    if (grantOp?.requiresSignout) {
                      return (
                        <div
                          key={envId}
                          className="w-full p-3 rounded-lg bg-amber-800/20 border border-(--portal-standard-warning-text)/50"
                        >
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2 flex-1 min-w-0">
                              <span className="text-base">🔐</span>
                              <span className="text-sm font-medium text-amber-100 truncate">
                                {displayName}
                              </span>
                            </div>
                            <div className="text-xs shrink-0">
                              <div className="flex flex-col gap-1 items-end">
                                <span className="text-(--portal-standard-warning-text)">{grantOp.error}</span>
                                <button
                                  type="button"
                                  onClick={recoverPortalSession}
                                  className="px-2 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded text-xs font-medium"
                                >
                                  Sign in again
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      )
                    }
                    
                    return (
                      <button
                        key={envId}
                        type="button"
                        onClick={() => onGrantSpnAccess(env)}
                        disabled={grantOp?.loading}
                        className="w-full p-3 rounded-lg bg-blue-800/20 border border-(--portal-standard-info-text)/50 hover:border-(--portal-standard-info-text) hover:bg-blue-800/30 transition-all duration-200 text-left disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2 flex-1 min-w-0">
                            <span className="text-base">🔐</span>
                            <span className="text-sm font-medium text-blue-100 truncate">
                              {displayName}
                            </span>
                          </div>
                          <div className="text-xs text-(--portal-standard-info-text) shrink-0">
                            {grantOp?.loading ? (
                              <span className="flex items-center gap-2">
                                <span className="inline-block w-3 h-3 border-2 border-(--portal-standard-info-text) border-t-transparent rounded-full animate-spin"></span>
                                Granting...
                              </span>
                            ) : grantOp?.success ? (
                              <span className="text-(--portal-standard-success-text)">✓ {grantOp.success}</span>
                            ) : grantOp?.error ? (
                              <span className="text-(--portal-standard-danger-text)">✗ {grantOp.error}</span>
                            ) : (
                              'Grant Access'
                            )}
                          </div>
                        </div>
                      </button>
                    )
                  })}
                {environmentsData.value.filter(env => {
                  const props = env.properties || {}
                  return props.linkedEnvironmentMetadata?.instanceUrl || props.instanceApiUrl
                }).length === 0 && (
                  <div className="text-center py-4 text-(--portal-standard-muted) text-sm">
                    No Dataverse environments found
                  </div>
                )}
              </div>
            </div>
          )}
          {!tenantInventoryData.loading && !tenantInventoryData.error && (
            <InventoryBarChart data={tenantInventoryData.data || []} maxItems={5} />
          )}
        </div>

        {/* Top 5 Environments by Storage */}
        <div className="portal-card min-w-0 rounded-2xl border p-3 lg:p-2">
          <h3 className="text-sm font-semibold text-[var(--portal-standard-text)] mb-2 lg:mb-1" title="Highest capacity usage">Top Storage Consumers</h3>
          {envStorageData.length === 0 ? (
            <div className="min-h-40 flex items-center justify-center text-[var(--portal-standard-muted)] text-sm">
              <div className="text-center">
                <div className="text-3xl mb-2 opacity-50">📊</div>
                <p>No storage data available</p>
              </div>
            </div>
          ) : (
            <ol className={`${overviewStyles.storageList} space-y-1`}>
              {envStorageData.map((env, index) => {
                const maxStorage = envStorageData[0].storage
                const percentage = (env.storage / maxStorage) * 100
                
                // Color gradient based on rank
                const getBarColor = (idx: number) => {
                  if (idx === 0) return 'from-orange-500 to-amber-400'
                  if (idx === 1) return 'from-blue-500 to-portal-accent-cyan-solid-hover'
                  if (idx === 2) return 'from-portal-accent-purple-solid to-pink-400'
                  return 'from-gray-500 to-gray-400'
                }
                
                return (
                  <li
                    key={index}
                    className="py-0.5 lg:py-0"
                    aria-label={`${env.displayName}: ${formatBytes(env.storage)}`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1 lg:mb-0.5">
                      <div className="flex items-center gap-1.5 flex-1 min-w-0">
                        <span className="shrink-0 text-[10px] font-semibold text-[var(--portal-standard-muted)]">
                          {index + 1}
                        </span>
                        <span className="text-xs font-medium text-[var(--portal-standard-text)] truncate" title={env.displayName}>
                          {env.name}
                        </span>
                      </div>
                      <span className="shrink-0 text-xs font-semibold text-[var(--portal-standard-text)] tabular-nums">
                        {formatBytes(env.storage)}
                      </span>
                    </div>
                    <div className="relative h-1 bg-(--portal-standard-border)/70 rounded-full overflow-hidden" aria-hidden="true">
                      <div 
                        className={`absolute inset-y-0 left-0 bg-gradient-to-r ${getBarColor(index)} rounded-full transition-all duration-500 group-hover:shadow-lg`}
                        style={{ width: `${percentage}%` }}
                      />
                    </div>
                  </li>
                )
              })}
            </ol>
          )}
        </div>

        {/* Managed vs Unmanaged Environments Donut */}
        <div className="portal-card @container min-w-0 rounded-2xl border p-3 lg:p-2">
          <h3 className="text-sm font-semibold text-[var(--portal-standard-text)] mb-2 lg:mb-1" title="Managed vs Unmanaged">Managed Environments</h3>
          {environmentsData.value.length === 0 ? (
            <div className="min-h-40 flex items-center justify-center text-[var(--portal-standard-muted)] text-sm">No environment data</div>
          ) : (
            <div className="flex flex-1 min-h-40 flex-col items-center justify-center gap-2 lg:min-h-32 @min-[13rem]:flex-row">
              {/* SVG donut */}
              {(() => {
                const total = environmentsData.value.length
                const managedPct = total > 0 ? (managedCount / total) * 100 : 0
                const r = 70
                const circumference = 2 * Math.PI * r
                const managedDash = (managedPct / 100) * circumference
                const unmanagedDash = circumference - managedDash
                return (
                  <div className="relative flex shrink-0 items-center justify-center">
                    <svg width="112" height="112" viewBox="0 0 160 160" className="-rotate-90" aria-hidden="true">
                      {/* Unmanaged arc */}
                      <circle
                        cx="80" cy="80" r={r}
                        fill="none"
                        stroke="#374151"
                        strokeWidth="20"
                        strokeDasharray={`${circumference} ${circumference}`}
                      />
                      {/* Managed arc */}
                      <circle
                        cx="80" cy="80" r={r}
                        fill="none"
                        stroke="#10b981"
                        strokeWidth="20"
                        strokeDasharray={`${managedDash} ${unmanagedDash}`}
                        strokeLinecap="round"
                      />
                    </svg>
                    {/* Center label */}
                    <div className="absolute flex flex-col items-center">
                      <span className="text-xl font-bold text-[var(--portal-standard-text)]">{managedCount}</span>
                      <span className="text-xs text-(--portal-standard-muted)">Managed</span>
                    </div>
                  </div>
                )
              })()}
              {/* Legend */}
              <div className="grid w-full grid-cols-2 gap-2 @min-[13rem]:w-auto @min-[13rem]:min-w-0 @min-[13rem]:flex-1 @min-[13rem]:grid-cols-1">
                <div className="flex items-center justify-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0"></span>
                  <span className="text-xs text-(--portal-standard-text)">Managed <span className="font-bold text-(--portal-standard-success-text)">{managedCount}</span></span>
                </div>
                <div className="flex items-center justify-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-slate-400 dark:bg-(--portal-standard-border)/60 shrink-0"></span>
                  <span className="text-xs text-(--portal-standard-text)">Unmanaged <span className="font-bold text-(--portal-standard-muted)">{unmanagedCount}</span></span>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Resource Analytics - moved from Environment Analytics tab */}
      <div className={`${overviewStyles.analyticsRow} grid grid-cols-1 lg:grid-cols-3 gap-3`}>
        <InventoryChartPanel
          title="By Environment (Top 10)"
          loading={environmentCount.loading}
          error={environmentCount.error}
          data={environmentCount.data}
          getItemName={(item) => { const i = item as { friendlyName?: string; environmentId?: string }; return i.friendlyName || i.environmentId || 'Unknown' }}
          getItemValue={(item) => (item as { resourceCount?: number }).resourceCount || 0}
          tableHeaderName="Environment"
          emptyMessage="No data available"
          pieColors={[...PIE_COLORS]}
          variant="neutral"
          maxItems={10}
          showTable={false}
        />

        <InventoryChartPanel
          title="By Owner (Top 10)"
          loading={ownerCount.loading}
          error={ownerCount.error}
          data={ownerCount.data}
          getItemName={(item) => { const i = item as { friendlyName?: string; ownerId?: string }; return i.friendlyName || i.ownerId || 'Unknown' }}
          getItemValue={(item) => (item as { resourceCount?: number }).resourceCount || 0}
          tableHeaderName="Owner"
          emptyMessage="No data available"
          pieColors={[...PIE_COLORS]}
          variant="neutral"
          maxItems={10}
          showTable={false}
        />

        <InventoryChartPanel
          title="Created (Past 30d)"
          loading={recentResources.loading}
          error={recentResources.error}
          data={recentResources.data}
          getItemName={(item) => { const i = item as { resourceType?: string; type?: string }; return formatResourceType(i.resourceType || i.type || '') || 'Unknown' }}
          getItemValue={(item) => (item as { resourceCount?: number }).resourceCount || 0}
          tableHeaderName="Type"
          emptyMessage="No resources created in past 30 days"
          pieColors={[...PIE_COLORS]}
          variant="neutral"
          maxItems={10}
          showTable={false}
        />
      </div>
    </section>
  )
}
