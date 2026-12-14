'use client'

import dynamic from 'next/dynamic'
import {
  TrashIcon,
  MapPinIcon,
  ServerStackIcon,
  ArchiveBoxIcon,
  NoSymbolIcon,
  StarIcon,
  ShieldCheckIcon,
} from '@heroicons/react/24/outline'
import React, { useEffect, useState } from 'react'
import { useConfirm } from '@/components/ui/use-confirm'
import { useToast } from '@/app/components/Toast'
import { formatAbsoluteDateTime } from '@/lib/time'

const EnvironmentCapacityDonut = dynamic(
  () => import('./EnvironmentCapacityDonut').then(m => ({ default: m.EnvironmentCapacityDonut })),
  { ssr: false, loading: () => <div className="h-32 animate-pulse rounded bg-(--portal-standard-surface)" /> }
)

// Types
interface StorageCapacity {
  capacityType: string
  actualConsumption: number
  ratedConsumption?: number
  capacityUnit: string
}

interface Environment {
  id: string
  name: string
  properties: {
    displayName: string
    environmentSku: string
    isDefault?: boolean
    databaseType?: string
    azureRegion?: string
    capacity?: StorageCapacity[]
    states?: {
      management?: { id: string }
    }
    governanceConfiguration?: {
      protectionLevel?: string
    }
    isEarlyAccess?: boolean
    securityGroupId?: string
    linkedEnvironmentMetadata?: {
      instanceUrl?: string
      resourceId?: string
      domainName?: string
      version?: string
    }
  }
}

interface EnvironmentCardProps {
  environment: Environment
  viewMode?: 'card' | 'list'
  storageHistory?: Array<{
    date: string
    database: number | null
    log: number | null
    file: number | null
  }>
  flowCount?: number
  desktopFlowCount?: number
  appsCount?: number
  canvasAppsCount?: number
  modelDrivenAppsCount?: number
  codeAppsCount?: number
  managedAppsCount?: number
  appBuilderAppsCount?: number
  /** The Power Apps inventory query failed: app counts are unknown, not zero. */
  appCountsUnavailable?: boolean
  agentsCount?: number
  powerPagesCount?: number
  isExpanded?: boolean
  onFlowsClick: () => void
  onDesktopFlowsClick: () => void
  onFlowsLegacyClick: () => void
  onAppsClick: () => void
  onModelDrivenAppsClick: () => void
  onAppKindClick?: (kind: 'code' | 'managed' | 'app-builder') => void
  onAgentsClick: () => void
  onSolutionsClick: () => void
  onConnectorsClick: () => void
  onConnectionsClick: () => void
  onPowerPagesClick: () => void
  onTeamsClick: () => void
  onTablesClick: () => void
  onTranscriptsClick: () => void
  onAuditClick: () => void
  onPowerAppLaunchesClick: () => void
  onDataverseAnalyticsClick: () => void
  onCodeAppsCspClick: () => void
  onThreatDetectionClick: () => void
  onEnvironmentVariablesClick: () => void
  onConnectionReferencesClick: () => void
  onOrgSettingsClick: () => void
  onExpand: () => void
  onGrantSpnAccess?: () => void
  grantSpnOp?: { loading: boolean; error: string | null; success: string | null }
  onApplyAdminRole?: () => void
  applyAdminRoleOp?: { loading: boolean; error: string | null; success: string | null }
  orgData?: Record<string, unknown> | null
  onDelete?: () => void
}

// Helper function to format bytes
function formatBytes(bytes: number, decimals = 2): string {
  if (bytes === 0) return '0 MB'
  const k = 1024
  const dm = decimals < 0 ? 0 : decimals
  const sizes = ['MB', 'GB', 'TB']
  const i = Math.max(0, Math.min(Math.floor(Math.log(bytes / (1024 * 1024)) / Math.log(k)), sizes.length - 1))
  return `${parseFloat((bytes / Math.pow(k, i + 2)).toFixed(dm))} ${sizes[i]}`
}

// Helper to infer status from storage usage
function inferStorageStatus(actualMB: number, ratedMB?: number): 'healthy' | 'warning' | 'critical' | 'unknown' {
  if (!ratedMB || ratedMB === 0) return 'unknown'
  const percentage = (actualMB / ratedMB) * 100
  if (percentage >= 95) return 'critical'
  if (percentage >= 80) return 'warning'
  return 'healthy'
}

// Reusable components
function StatusDot({ status }: { status: 'healthy' | 'warning' | 'critical' | 'unknown' }) {
  const colors = {
    healthy: 'bg-green-500',
    warning: 'bg-amber-500',
    critical: 'bg-red-500',
    unknown: 'bg-gray-500'
  }
  return <div className={`w-2 h-2 rounded-full ${colors[status]}`} />
}

function SemanticBadge({
  label,
  variant = 'neutral'
}: {
  label: string
  variant?: 'managed' | 'earlyRelease' | 'neutral'
}) {
  const styles = {
    managed: 'bg-(--portal-standard-info-text)/15 text-(--portal-standard-info-text) border-(--portal-standard-info-text)/30',
    earlyRelease: 'bg-(--portal-standard-warning-text)/15 text-(--portal-standard-warning-text) border-(--portal-standard-warning-text)/30',
    neutral: 'bg-slate-500/10 text-(--portal-standard-text) border-slate-500/20 dark:border-white/10'
  }

  return (
    <span className={`inline-flex items-center px-2 py-0.5 text-xs font-medium rounded border ${styles[variant]}`}>
      {label}
    </span>
  )
}

export function EnvironmentCardNew({ 
  environment, 
  viewMode = 'card',
  storageHistory = [],
  flowCount,
  desktopFlowCount,
  canvasAppsCount,
  modelDrivenAppsCount,
  codeAppsCount,
  managedAppsCount,
  appBuilderAppsCount,
  appCountsUnavailable = false,
  agentsCount,
  powerPagesCount,
  isExpanded = false,
  onFlowsClick,
  onDesktopFlowsClick,
  onFlowsLegacyClick,
  onAppsClick,
  onModelDrivenAppsClick,
  onAppKindClick,
  onAgentsClick,
  onSolutionsClick,
  onConnectorsClick,
  onConnectionsClick,
  onPowerPagesClick,
  onTeamsClick,
  onTablesClick,
  onTranscriptsClick,
  onAuditClick,
  onPowerAppLaunchesClick,
  onDataverseAnalyticsClick,
  onCodeAppsCspClick,
  onThreatDetectionClick,  onEnvironmentVariablesClick,
  onConnectionReferencesClick,
  onOrgSettingsClick,
  onExpand,
  onApplyAdminRole,
  applyAdminRoleOp,
  orgData,
  onDelete,
}: EnvironmentCardProps) {
  const props = environment.properties
  const environmentId = environment.name || environment.id
  const organizationId = props.linkedEnvironmentMetadata?.resourceId
  const environmentUrl = props.linkedEnvironmentMetadata?.instanceUrl
  const securityGroupId = props.securityGroupId
  const isDefault = props.isDefault
  const hasDataverse = props.databaseType?.toLowerCase() === 'commondataservice'
  const isManagedFromProps = props.states?.management?.id != null
  const isEarlyRelease = props.isEarlyAccess
  
  // Environment type label
  const envTypeLabel = isDefault ? 'Default' : (props.environmentSku || 'Production')
  
  // Calculate storage
  const capacity = props.capacity || []
  const dbStorage = capacity.find(c => c.capacityType === 'Database')
  const fileStorage = capacity.find(c => c.capacityType === 'File')
  const logStorage = capacity.find(c => c.capacityType === 'Log')

  const dbRatedMB = dbStorage?.ratedConsumption ?? 0
  const fileRatedMB = fileStorage?.ratedConsumption ?? 0
  const logRatedMB = logStorage?.ratedConsumption ?? 0
  
  const totalActualMB = (dbStorage?.actualConsumption || 0) + 
                         (fileStorage?.actualConsumption || 0) + 
                         (logStorage?.actualConsumption || 0)
  const totalRatedMB = (dbStorage?.ratedConsumption || 0) + 
                        (fileStorage?.ratedConsumption || 0) + 
                        (logStorage?.ratedConsumption || 0)
  
  const storageStatus = inferStorageStatus(totalActualMB, totalRatedMB)

  // ── Lifecycle management state (self-contained) ──────────────────────────
  const [backupLabel, setBackupLabel] = useState('')
  const [backupOp, setBackupOp] = useState<{loading:boolean;error:string|null;success:string|null}>({loading:false,error:null,success:null})
  const [backupsListState, setBackupsListState] = useState<{loading:boolean;error:string|null;items:any[];show:boolean}>({loading:false,error:null,items:[],show:false})
  const [restoreDateTime, setRestoreDateTime] = useState('')
  const [restoreOp, setRestoreOp] = useState<{loading:boolean;error:string|null;success:string|null}>({loading:false,error:null,success:null})
  const [copyTargetId, setCopyTargetId] = useState('')
  const [copyTypeVal, setCopyTypeVal] = useState<'MinimalCopy'|'FullCopy'>('MinimalCopy')
  const [copyOp, setCopyOp] = useState<{loading:boolean;error:string|null;success:string|null}>({loading:false,error:null,success:null})
  const [resetOp, setResetOp] = useState<{loading:boolean;error:string|null;success:string|null}>({loading:false,error:null,success:null})
  const [managedOp, setManagedOp] = useState<{loading:boolean;error:string|null;success:string|null}>({loading:false,error:null,success:null})
  const [managedOverride, setManagedOverride] = useState<boolean | null>(null)
  const isManaged = managedOverride ?? isManagedFromProps
  const [creationCountOverrides, setCreationCountOverrides] = useState<Record<string, number | null>>({})
  const [loadingCreationCounts, setLoadingCreationCounts] = useState(false)

  const envIdEncoded = encodeURIComponent(environmentId || '')

  const confirm = useConfirm()
  const { showToast } = useToast()

  const getCsrf = () => document.cookie.match(/csrf-token=([^;]+)/)?.[1] ?? ''

  useEffect(() => {
    if (!isExpanded || !environmentId) return

    const controller = new AbortController()
    const loadCount = async (key: string, url: string) => {
      try {
        const response = await fetch(url, { signal: controller.signal })
        const json = await response.json().catch(() => null)
        if (!response.ok) return [key, null] as const

        const count =
          typeof json?.count === 'number'
            ? json.count
            : typeof json?.['@odata.count'] === 'number'
              ? json['@odata.count']
              : Array.isArray(json?.value)
                ? json.value.length
                : null

        return [key, count] as const
      } catch (error) {
        if ((error as Error).name !== 'AbortError') {
          return [key, null] as const
        }
        return null
      }
    }

    const requests: Array<Promise<readonly [string, number | null] | null>> = []
    if (flowCount === undefined && creationCountOverrides.flows === undefined) {
      requests.push(loadCount('flows', `/api/power-platform/flows?environmentId=${envIdEncoded}&count=true`))
    }
    if (desktopFlowCount === undefined && creationCountOverrides.desktopFlows === undefined) {
      requests.push(loadCount('desktopFlows', `/api/power-platform/desktop-flows?environmentId=${envIdEncoded}&count=true`))
    }
    if (creationCountOverrides.legacyFlows === undefined) {
      requests.push(loadCount('legacyFlows', `/api/power-platform/flows-legacy?environmentId=${envIdEncoded}&countOnly=true`))
    }
    if (environmentUrl && creationCountOverrides.solutions === undefined) {
      requests.push(loadCount('solutions', `/api/power-platform/dataverse/solutions?instanceUrl=${encodeURIComponent(environmentUrl)}`))
    }
    if (powerPagesCount === undefined && creationCountOverrides.powerPages === undefined) {
      requests.push(loadCount('powerPages', `/api/power-platform/environments/${envIdEncoded}/power-pages`))
    }

    if (requests.length === 0) return

    setLoadingCreationCounts(true)
    Promise.all(requests)
      .then((results) => {
        if (controller.signal.aborted) return
        const next: Record<string, number | null> = {}
        results.forEach((result) => {
          if (result) next[result[0]] = result[1]
        })
        if (Object.keys(next).length > 0) {
          setCreationCountOverrides((previous) => ({ ...previous, ...next }))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingCreationCounts(false)
      })

    return () => controller.abort()
  }, [creationCountOverrides.desktopFlows, creationCountOverrides.flows, creationCountOverrides.legacyFlows, creationCountOverrides.powerPages, creationCountOverrides.solutions, desktopFlowCount, envIdEncoded, environmentId, environmentUrl, flowCount, isExpanded, powerPagesCount])

  const creationCount = (provided: number | undefined, key?: string): number | null | undefined => {
    if (provided !== undefined) return provided
    return key ? creationCountOverrides[key] : undefined
  }
  // Failed app inventory shows an unavailable count, never zero.
  const appCount = (provided: number | undefined): number | null | undefined =>
    appCountsUnavailable ? null : creationCount(provided)
  const appCountLoading = (provided: number | undefined): boolean =>
    !appCountsUnavailable && provided === undefined && loadingCreationCounts

  const handleBackupCreate = async () => {
    setBackupOp({loading:true,error:null,success:null})
    try {
      const res = await fetch(`/api/power-platform/environments/${envIdEncoded}/backup`, {
        method:'POST', headers:{'Content-Type':'application/json','x-csrf-token':getCsrf()},
        body: JSON.stringify({label: backupLabel.trim() || undefined})
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to create backup')
      setBackupOp({loading:false,error:null,success:'Backup created successfully'})
      setBackupLabel('')
      setTimeout(()=>setBackupOp({loading:false,error:null,success:null}),4000)
    } catch(e) {
      setBackupOp({loading:false,error:e instanceof Error ? e.message : String(e),success:null})
    }
  }

  const handleBackupsList = async () => {
    if (backupsListState.show) { setBackupsListState(s=>({...s,show:false})); return }
    setBackupsListState({loading:true,error:null,items:[],show:true})
    try {
      const res = await fetch(`/api/power-platform/environments/${envIdEncoded}/backups`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to fetch backups')
      setBackupsListState({loading:false,error:null,items:data.backups||[],show:true})
    } catch(e) {
      setBackupsListState({loading:false,error:e instanceof Error ? e.message : String(e),items:[],show:true})
    }
  }

  const handleRestore = async () => {
    if (!restoreDateTime) { showToast('warning', 'Please select a restore point date/time'); return }
    setRestoreOp({loading:true,error:null,success:null})
    try {
      const dt = new Date(restoreDateTime).toISOString()
      const res = await fetch(`/api/power-platform/environments/${envIdEncoded}/restore`, {
        method:'POST', headers:{'Content-Type':'application/json','x-csrf-token':getCsrf()},
        body: JSON.stringify({restorePointDateTime:dt})
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to restore')
      setRestoreOp({loading:false,error:null,success:'Restore operation initiated'})
      setTimeout(()=>setRestoreOp({loading:false,error:null,success:null}),5000)
    } catch(e) {
      setRestoreOp({loading:false,error:e instanceof Error ? e.message : String(e),success:null})
    }
  }

  const handleCopy = async () => {
    if (!copyTargetId.trim()) { showToast('warning', 'Please enter a target environment ID'); return }
    setCopyOp({loading:true,error:null,success:null})
    try {
      const res = await fetch(`/api/power-platform/environments/${envIdEncoded}/copy`, {
        method:'POST', headers:{'Content-Type':'application/json','x-csrf-token':getCsrf()},
        body: JSON.stringify({targetEnvironmentId:copyTargetId.trim(),copyType:copyTypeVal})
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to copy environment')
      setCopyOp({loading:false,error:null,success:'Copy operation initiated'})
      setTimeout(()=>setCopyOp({loading:false,error:null,success:null}),5000)
    } catch(e) {
      setCopyOp({loading:false,error:e instanceof Error ? e.message : String(e),success:null})
    }
  }

  const handleReset = async () => {
    const displayName = props.displayName || environmentId
    if (!(await confirm({
      title: `Reset "${displayName}"?`,
      description: `This permanently removes ALL customizations, apps, flows, and data from "${displayName}" (${environmentId}). This cannot be undone.`,
      destructive: true,
      confirmText: 'Reset',
      requireText: { label: `Type "${displayName}" to confirm`, expected: displayName || '' },
    }))) return
    setResetOp({loading:true,error:null,success:null})
    try {
      const res = await fetch(`/api/power-platform/environments/${envIdEncoded}/reset`, {
        method:'POST', headers:{'Content-Type':'application/json','x-csrf-token':getCsrf()},
        body: JSON.stringify({})
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to reset environment')
      setResetOp({loading:false,error:null,success:'Reset operation initiated'})
      setTimeout(()=>setResetOp({loading:false,error:null,success:null}),5000)
    } catch(e) {
      setResetOp({loading:false,error:e instanceof Error ? e.message : String(e),success:null})
    }
  }

  const handleEnableManaged = async () => {
    const displayName = props.displayName || environmentId
    if (!(await confirm({
      title: `Enable Managed Environment for "${displayName}"?`,
      description: 'This enables enhanced governance controls such as sharing limits, usage insights, DLP enforcement, and maker welcome content.',
      confirmText: 'Enable',
    }))) return
    setManagedOp({loading:true,error:null,success:null})
    try {
      const res = await fetch(`/api/power-platform/environments/${envIdEncoded}/enable-managed`, {
        method:'POST', headers:{'Content-Type':'application/json','x-csrf-token':getCsrf()},
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to enable managed environment')
      setManagedOverride(true)
      setManagedOp({loading:false,error:null,success:'Managed Environment enabled'})
      setTimeout(()=>setManagedOp({loading:false,error:null,success:null}),5000)
    } catch(e) {
      setManagedOp({loading:false,error:e instanceof Error ? e.message : String(e),success:null})
    }
  }

  const handleDisableManaged = async () => {
    const displayName = props.displayName || environmentId
    if (!(await confirm({
      title: `Disable Managed Environment for "${displayName}"?`,
      description: 'Governance controls such as sharing limits, usage insights, DLP enforcement, and maker welcome content will be turned off.',
      destructive: true,
      confirmText: 'Disable',
    }))) return
    setManagedOp({loading:true,error:null,success:null})
    try {
      const res = await fetch(`/api/power-platform/environments/${envIdEncoded}/disable-managed`, {
        method:'POST', headers:{'Content-Type':'application/json','x-csrf-token':getCsrf()},
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to disable managed environment')
      setManagedOverride(false)
      setManagedOp({loading:false,error:null,success:'Managed Environment disabled'})
      setTimeout(()=>setManagedOp({loading:false,error:null,success:null}),5000)
    } catch(e) {
      setManagedOp({loading:false,error:e instanceof Error ? e.message : String(e),success:null})
    }
  }
  // ────────────────────────────────────────────────────────────────────────

  const growth30dMB = (() => {
    if (!Array.isArray(storageHistory) || storageHistory.length === 0) return null

    const sorted = [...storageHistory]
      .filter((entry) => entry && entry.date)
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())

    if (sorted.length === 0) return null

    const targetDate = new Date()
    targetDate.setDate(targetDate.getDate() - 30)

    const baselineEntry =
      [...sorted].reverse().find((entry) => new Date(entry.date) <= targetDate) || sorted[0]

    if (!baselineEntry) return null

    const baselineTotal =
      Number(baselineEntry.database || 0) +
      Number(baselineEntry.file || 0) +
      Number(baselineEntry.log || 0)

    return totalActualMB - baselineTotal
  })()

  // Environment priority indicator based on existing properties
  const isPriority = isDefault || props.environmentSku === 'Production'
  const priorityBorderClass = isPriority
    ? isDefault
      ? 'border-(--portal-standard-info-text)/60'
      : 'border-(--portal-standard-success-text)/50'
    : 'border-(--portal-standard-border) dark:border-white/20'

  // Left accent bar color per environment type. Rendered for every card so
  // Developer/Sandbox/Trial environments are visually distinguishable, not just
  // Default and Production.
  const accentBarClass = isDefault
    ? 'bg-blue-400'
    : props.environmentSku === 'Production'
    ? 'bg-green-400'
    : props.environmentSku === 'Developer'
    ? 'bg-portal-accent-violet-chart'
    : props.environmentSku === 'Sandbox'
    ? 'bg-amber-400'
    : props.environmentSku === 'Trial'
    ? 'bg-orange-400'
    : 'bg-slate-400 dark:bg-neutral-500'

  // Stacked capacity bar segments (proportional to actual consumption)
  const dbActual = dbStorage?.actualConsumption ?? 0
  const fileActual = fileStorage?.actualConsumption ?? 0
  const logActual = logStorage?.actualConsumption ?? 0
  const segTotal = dbActual + fileActual + logActual
  const dbPct = segTotal > 0 ? (dbActual / segTotal) * 100 : 0
  const filePct = segTotal > 0 ? (fileActual / segTotal) * 100 : 0
  const logPct = segTotal > 0 ? (logActual / segTotal) * 100 : 0

  return (
    <div className={`portal-card relative border rounded-2xl overflow-hidden transition-all duration-300 ease-out group flex flex-col h-full ${isExpanded ? '' : 'hover:-translate-y-0.5 hover:scale-[1.015]'} hover:border-[color:var(--portal-standard-accent)] hover:shadow-[0_10px_30px_-8px_rgba(34,211,238,0.35),0_0_0_1px_rgba(34,211,238,0.25)] dark:hover:shadow-[0_10px_40px_-8px_rgba(34,211,238,0.45),0_0_0_1px_rgba(34,211,238,0.35)] hover:ring-1 hover:ring-[color:var(--portal-standard-border)] ${priorityBorderClass}`}>
      {/* Ambient glow on hover */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-2xl opacity-0 group-hover:opacity-100 transition-opacity duration-300 bg-gradient-to-br from-portal-accent-cyan-bg via-transparent to-blue-500/10 dark:via-transparent dark:to-blue-400/10"
      />
      {/* Main clickable area - only show when collapsed, compact list row */}
      {!isExpanded && viewMode === 'list' && (
        <button
          onClick={onExpand}
          className="relative w-full text-left px-4 py-2.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--portal-standard-focus)] rounded-xl flex items-center gap-3"
          aria-label={`Expand ${props.displayName || environment.name} environment details`}
        >
          <div className={`w-1 self-stretch min-h-[1.75rem] rounded-full shrink-0 ${accentBarClass}`} />

          {/* Fixed-width metadata columns so every row's pills line up vertically */}
          <div className="flex-1 min-w-0 flex items-center gap-2">
            <h3 className="flex-1 min-w-0 text-sm font-bold text-(--portal-standard-text) leading-tight truncate">
              {props.displayName || environment.name}
            </h3>

            <div className="shrink-0 w-24 flex justify-start">
              <span className={`inline-flex items-center px-2 py-0.5 text-[11px] font-semibold rounded-full max-w-full truncate ${
                isDefault
                  ? 'bg-(--portal-standard-info-text)/15 text-(--portal-standard-info-text) border border-(--portal-standard-info-text)/40'
                  : props.environmentSku === 'Production'
                  ? 'bg-(--portal-standard-success-text)/15 text-(--portal-standard-success-text) border border-(--portal-standard-success-text)/40'
                  : 'bg-slate-500/10 text-(--portal-standard-text) border border-(--portal-standard-border)/30'
              }`}>
                {envTypeLabel}
              </span>
            </div>

            <div className="shrink-0 hidden xl:flex w-16 justify-start">
              {isDefault && (
                <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-(--portal-standard-info-text)">
                  <StarIcon className="h-3 w-3" /> Default
                </span>
              )}
            </div>

            <div className="shrink-0 hidden lg:flex w-32 justify-start">
              {props.azureRegion && (
                <span className="inline-flex items-center gap-1 text-[11px] text-(--portal-standard-muted) min-w-0">
                  <MapPinIcon className="h-3 w-3 shrink-0 text-(--portal-standard-muted)" />
                  <span className="truncate">{props.azureRegion}</span>
                </span>
              )}
            </div>

            <div className="shrink-0 hidden lg:flex w-24 justify-start">
              {hasDataverse && (
                <span className="inline-flex items-center gap-1 text-[11px] text-(--portal-standard-muted)">
                  <ServerStackIcon className="h-3 w-3 shrink-0 text-(--portal-standard-muted)" /> Dataverse
                </span>
              )}
            </div>

            <div className="shrink-0 hidden md:flex w-24 justify-start">
              {isManaged && <SemanticBadge label="Managed" variant="managed" />}
            </div>

            <div className="shrink-0 hidden xl:flex w-28 justify-start">
              {isEarlyRelease && <SemanticBadge label="Early Release" variant="earlyRelease" />}
            </div>
          </div>

          <div className="shrink-0 flex items-center gap-3 pl-2">
            {hasDataverse && totalActualMB > 0 ? (
              <>
                <div
                  className="hidden sm:flex h-1.5 w-24 overflow-hidden rounded-full bg-(--portal-standard-border)/70"
                  role="img"
                  aria-label={`Database ${formatBytes(dbActual * 1024 * 1024)}, File ${formatBytes(fileActual * 1024 * 1024)}, Log ${formatBytes(logActual * 1024 * 1024)}`}
                >
                  {dbPct > 0 && <div className="h-full bg-(--portal-standard-action)" style={{ width: `${dbPct}%` }} />}
                  {filePct > 0 && <div className="h-full bg-portal-accent-violet-chart" style={{ width: `${filePct}%` }} />}
                  {logPct > 0 && <div className="h-full bg-amber-500" style={{ width: `${logPct}%` }} />}
                </div>
                <span className="w-24 text-right text-sm font-bold text-(--portal-standard-text) tabular-nums leading-tight whitespace-nowrap">
                  {formatBytes(totalActualMB * 1024 * 1024)}
                </span>
              </>
            ) : (
              <>
                <div className="hidden sm:block h-1.5 w-24" aria-hidden="true" />
                <span className="w-24 text-right text-[11px] text-(--portal-standard-muted) whitespace-nowrap">
                  {hasDataverse ? 'No capacity' : 'No Dataverse'}
                </span>
              </>
            )}
          </div>
        </button>
      )}

      {/* Main clickable area - only show when collapsed, full card tile */}
      {!isExpanded && viewMode !== 'list' && (
        <button
          onClick={onExpand}
          className="relative w-full text-left p-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--portal-standard-focus)] rounded-xl flex flex-col h-full"
          aria-label={`Expand ${props.displayName || environment.name} environment details`}
        >

          {/* Header: identity + capacity KPI */}
          <div className="flex items-start gap-3 pr-6">
            <div className={`w-1 self-stretch min-h-[2.5rem] rounded-full shrink-0 ${accentBarClass}`} />
            <div className="flex-1 min-w-0">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="text-base font-bold text-(--portal-standard-text) break-normal leading-tight min-w-0">
                  {props.displayName || environment.name}
                </h3>
                {hasDataverse && totalActualMB > 0 && (
                  <span className="shrink-0 text-lg font-bold text-(--portal-standard-text) tabular-nums leading-tight">
                    {formatBytes(totalActualMB * 1024 * 1024)}
                  </span>
                )}
              </div>
              {hasDataverse && totalActualMB > 0 && totalRatedMB > 0 && (
                <div className="text-right text-[10px] text-(--portal-standard-muted) tabular-nums leading-none mt-0.5">
                  of {formatBytes(totalRatedMB * 1024 * 1024)}
                </div>
              )}
            </div>
          </div>

          {/* Metadata row: type + region + dataverse + managed + early release */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-2">
            <span className={`inline-flex items-center px-2 py-0.5 text-[11px] font-semibold rounded-full shrink-0 ${
              isDefault
                ? 'bg-(--portal-standard-info-text)/15 text-(--portal-standard-info-text) border border-(--portal-standard-info-text)/40'
                : props.environmentSku === 'Production'
                ? 'bg-(--portal-standard-success-text)/15 text-(--portal-standard-success-text) border border-(--portal-standard-success-text)/40'
                : 'bg-slate-500/10 text-(--portal-standard-text) border border-(--portal-standard-border)/30'
            }`}>
              {envTypeLabel}
            </span>
            {isDefault && (
              <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-(--portal-standard-info-text)">
                <StarIcon className="h-3 w-3" /> Default
              </span>
            )}
            {props.azureRegion && (
              <>
                <span className="text-(--portal-standard-muted)">·</span>
                <span className="inline-flex items-center gap-1 text-[11px] text-(--portal-standard-muted)">
                  <MapPinIcon className="h-3 w-3 text-(--portal-standard-muted)" /> {props.azureRegion}
                </span>
              </>
            )}
            {hasDataverse && (
              <>
                <span className="text-(--portal-standard-muted)">·</span>
                <span className="inline-flex items-center gap-1 text-[11px] text-(--portal-standard-muted)">
                  <ServerStackIcon className="h-3 w-3 text-(--portal-standard-muted)" /> Dataverse
                </span>
              </>
            )}
            {isManaged && (
              <>
                <span className="text-(--portal-standard-muted)">·</span>
                <SemanticBadge label="Managed" variant="managed" />
              </>
            )}
            {isEarlyRelease && (
              <>
                <span className="text-(--portal-standard-muted)">·</span>
                <SemanticBadge label="Early Release" variant="earlyRelease" />
              </>
            )}
          </div>

          {/* Capacity: legend on top, stacked bar pinned to the bottom so bars
              vertically align across sibling cards regardless of legend wrap. */}
          {hasDataverse && totalActualMB > 0 ? (
            <div className="mt-auto pt-3 space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-(--portal-standard-muted) tabular-nums">
                {dbActual > 0 && (
                  <span className="inline-flex items-center gap-1">
                    <span className="h-1.5 w-1.5 rounded-full bg-(--portal-standard-action)" aria-hidden="true" />
                    DB {formatBytes(dbActual * 1024 * 1024)}
                  </span>
                )}
                {fileActual > 0 && (
                  <span className="inline-flex items-center gap-1">
                    <span className="h-1.5 w-1.5 rounded-full bg-portal-accent-violet-chart" aria-hidden="true" />
                    File {formatBytes(fileActual * 1024 * 1024)}
                  </span>
                )}
                {logActual > 0 && (
                  <span className="inline-flex items-center gap-1">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden="true" />
                    Log {formatBytes(logActual * 1024 * 1024)}
                  </span>
                )}
              </div>
              <div
                className="flex h-1.5 w-full overflow-hidden rounded-full bg-(--portal-standard-border)/70"
                role="img"
                aria-label={`Database ${formatBytes(dbActual * 1024 * 1024)}, File ${formatBytes(fileActual * 1024 * 1024)}, Log ${formatBytes(logActual * 1024 * 1024)}`}
              >
                {dbPct > 0 && <div className="h-full bg-(--portal-standard-action)" style={{ width: `${dbPct}%` }} />}
                {filePct > 0 && <div className="h-full bg-portal-accent-violet-chart" style={{ width: `${filePct}%` }} />}
                {logPct > 0 && <div className="h-full bg-amber-500" style={{ width: `${logPct}%` }} />}
              </div>
            </div>
          ) : hasDataverse ? (
            <div className="mt-auto pt-3 inline-flex items-center gap-1.5 text-[11px] text-(--portal-standard-muted)">
              <ArchiveBoxIcon className="h-3.5 w-3.5" />
              <span>No capacity data</span>
            </div>
          ) : (
            <div className="mt-auto pt-3 inline-flex items-center gap-1.5 text-[11px] text-(--portal-standard-muted)">
              <NoSymbolIcon className="h-3.5 w-3.5" />
              <span>No Dataverse</span>
            </div>
          )}
        </button>
      )}
      
      {/* Expanded resources section - organized by intent */}
      {isExpanded && (
        <div className="border-t border-(--portal-standard-border)/70 dark:border-white/10 bg-white/60 dark:bg-(--portal-standard-panel)/30">
          {/* Environment Identity Header with Capacity Breakdown */}
          <div className="px-4 py-2.5 bg-gradient-to-r from-slate-50/80 to-white/40 dark:from-neutral-800/40 dark:to-neutral-900/40 border-b border-(--portal-standard-border)/70 dark:border-white/10">
            <div className="space-y-2">
              {/* Top row: Name and Type */}
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <div className={`w-1 h-5 rounded-full ${accentBarClass}`} />
                    <h3 className="text-lg font-bold text-(--portal-standard-text) break-normal min-w-0">
                      {props.displayName || environment.name}
                    </h3>
                    <span className={`inline-flex items-center px-2.5 py-0.5 text-xs font-semibold rounded-full ${
                      isDefault
                        ? 'bg-(--portal-standard-info-text)/15 text-(--portal-standard-info-text) border border-(--portal-standard-info-text)/40'
                        : props.environmentSku === 'Production'
                        ? 'bg-(--portal-standard-success-text)/15 text-(--portal-standard-success-text) border border-(--portal-standard-success-text)/40'
                        : 'bg-slate-500/10 text-(--portal-standard-text) border border-(--portal-standard-border)/30'
                    }`}>
                      {envTypeLabel}
                    </span>
                    {isManaged && (
                      <SemanticBadge label="Managed" variant="managed" />
                    )}
                    {isEarlyRelease && (
                      <SemanticBadge label="Early Release" variant="earlyRelease" />
                    )}
                  </div>
                  {/* Quick Stats Bar */}
                  {totalActualMB > 0 && (
                    <div className="flex items-center gap-4 text-xs text-(--portal-standard-muted)">
                      <div className="flex items-center gap-1.5">
                        <StatusDot status={storageStatus} />
                        <span>Total Capacity: {formatBytes(totalActualMB * 1024 * 1024)}</span>
                      </div>
                      {props.azureRegion && (
                        <>
                          <span>•</span>
                          <span className="inline-flex items-center gap-1"><MapPinIcon className="h-3.5 w-3.5" /> {props.azureRegion}</span>
                        </>
                      )}
                    </div>
                  )}
                </div>
                {/* Delete button — only rendered when callback is provided */}
                {onDelete && (
                  <button
                    onClick={onDelete}
                    className="shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-(--portal-standard-danger-text)/40 bg-(--portal-standard-danger-text)/10 px-3 py-1.5 text-xs font-semibold text-(--portal-standard-danger-text) transition-all hover:border-(--portal-standard-danger-text)/70 hover:bg-(--portal-standard-danger-text)/20 hover:text-(--portal-standard-danger-text)"
                    title="Delete environment"
                    aria-label={`Delete environment ${props.displayName || environment.name}`}
                  >
                    <TrashIcon className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </button>
                )}
              </div>
              
              {/* Capacity Breakdown */}
              {totalActualMB > 0 && (
                <EnvironmentCapacityDonut
                  dbActualMB={dbStorage?.actualConsumption || 0}
                  fileActualMB={fileStorage?.actualConsumption || 0}
                  logActualMB={logStorage?.actualConsumption || 0}
                  dbRatedMB={dbRatedMB}
                  fileRatedMB={fileRatedMB}
                  logRatedMB={logRatedMB}
                  totalActualMB={totalActualMB}
                  growth30dMB={growth30dMB}
                  isAuditEnabled={
                    orgData && !orgData.accessDenied
                      // OData omits false boolean fields — treat missing key as false (off)
                      ? ('isauditenabled' in orgData ? (orgData['isauditenabled'] as boolean) : false)
                      : undefined
                  }
                  storageHistory={storageHistory}
                  formatBytes={formatBytes}
                />
              )}

              {/* Identity metadata strip */}
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
                <div className="rounded-lg border border-(--portal-standard-border)/70 bg-white/70 dark:bg-(--portal-standard-panel)/40 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-(--portal-standard-muted) mb-1">Environment ID</div>
                  <div className="text-xs font-mono text-(--portal-standard-text) break-all">{environmentId || 'N/A'}</div>
                </div>

                <div className="rounded-lg border border-(--portal-standard-border)/70 bg-white/70 dark:bg-(--portal-standard-panel)/40 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-(--portal-standard-muted) mb-1">Organization ID</div>
                  <div className="text-xs font-mono text-(--portal-standard-text) break-all">{organizationId || 'N/A'}</div>
                </div>

                <div className="rounded-lg border border-(--portal-standard-border)/70 bg-white/70 dark:bg-(--portal-standard-panel)/40 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-(--portal-standard-muted) mb-1">Security Group</div>
                  <div className="text-xs font-mono text-(--portal-standard-text) break-all">{securityGroupId || 'None (Open Access)'}</div>
                </div>

                <div className="rounded-lg border border-(--portal-standard-border)/70 bg-white/70 dark:bg-(--portal-standard-panel)/40 p-3">
                  <div className="text-[11px] uppercase tracking-wide text-(--portal-standard-muted) mb-1">Environment URL</div>
                  {environmentUrl ? (
                    <a
                      href={environmentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs font-mono text-(--portal-standard-info-text) hover:text-(--portal-standard-info-text) hover:underline break-all"
                    >
                      {environmentUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}
                    </a>
                  ) : (
                    <div className="text-xs font-mono text-(--portal-standard-text)">N/A</div>
                  )}
                </div>
              </div>
            </div>
          </div>
          
          {/* Resource Groups - Organized by Intent */}
          <div className="px-5 py-5 grid grid-cols-1 xl:grid-cols-2 gap-4">
            
            {/* Creations */}
            <ResourceSection title="Creations" icon="⚡" description="Create and manage automation workflows">
              <ResourceButton
                icon="⚡"
                label="Cloud Flows"
                description="Power Automate cloud flows"
                onClick={onFlowsClick}
                count={creationCount(flowCount, 'flows')}
                countLoading={flowCount === undefined && creationCountOverrides.flows === undefined && loadingCreationCounts}
              />
              <ResourceButton
                icon="🖥️"
                label="Desktop Flows"
                description="Power Automate desktop flows"
                onClick={onDesktopFlowsClick}
                count={creationCount(desktopFlowCount, 'desktopFlows')}
                countLoading={desktopFlowCount === undefined && creationCountOverrides.desktopFlows === undefined && loadingCreationCounts}
              />
              <ResourceButton
                icon="⚡"
                label="Flows (Legacy API)"
                description="Legacy endpoint with lastModifiedTime"
                onClick={onFlowsLegacyClick}
                variant="secondary"
                count={creationCount(undefined, 'legacyFlows')}
                countLoading={creationCountOverrides.legacyFlows === undefined && loadingCreationCounts}
              />
              <ResourceButton
                icon="📱"
                label="Canvas Apps"
                description="Canvas apps"
                onClick={onAppsClick}
                count={appCount(canvasAppsCount)}
                countLoading={appCountLoading(canvasAppsCount)}
              />
              <ResourceButton
                icon="🖥️"
                label="Model-Driven Apps"
                description="Model-driven apps"
                onClick={onModelDrivenAppsClick}
                count={appCount(modelDrivenAppsCount)}
                countLoading={appCountLoading(modelDrivenAppsCount)}
              />
              <ResourceButton
                icon="💻"
                label="Code Apps"
                description="Code-first apps, including vibe apps"
                onClick={() => onAppKindClick?.('code')}
                count={appCount(codeAppsCount)}
                countLoading={appCountLoading(codeAppsCount)}
              />
              <ResourceButton
                icon="🧩"
                label="Managed Apps"
                description="Apps built in Copilot managed runtime"
                onClick={() => onAppKindClick?.('managed')}
                count={appCount(managedAppsCount)}
                countLoading={appCountLoading(managedAppsCount)}
              />
              <ResourceButton
                icon="🛠️"
                label="App Builder Apps"
                description="Apps created with App Builder"
                onClick={() => onAppKindClick?.('app-builder')}
                count={appCount(appBuilderAppsCount)}
                countLoading={appCountLoading(appBuilderAppsCount)}
              />
              <ResourceButton
                icon="📦"
                label="Solutions"
                description="Packaged components"
                onClick={onSolutionsClick}
                count={creationCount(undefined, 'solutions')}
                countLoading={creationCountOverrides.solutions === undefined && loadingCreationCounts}
              />
              <ResourceButton
                icon="🤖"
                label="Agents"
                description="Copilot Studio agents"
                onClick={onAgentsClick}
                count={creationCount(agentsCount)}
                countLoading={agentsCount === undefined && loadingCreationCounts}
              />
              <ResourceButton
                icon="🌐"
                label="Power Pages"
                description="External websites"
                onClick={onPowerPagesClick}
                count={creationCount(powerPagesCount, 'powerPages')}
                countLoading={powerPagesCount === undefined && creationCountOverrides.powerPages === undefined && loadingCreationCounts}
              />
            </ResourceSection>
            
            {/* Structure & Data */}
            <ResourceSection title="Structure & Data" icon="🗄️" description="Manage data schemas and configuration">
              <ResourceButton
                icon="📋"
                label="Tables"
                description="View Dataverse Tables"
                onClick={onTablesClick}
              />
              <ResourceButton
                icon="🔌"
                label="Connectors"
                description="API connections"
                onClick={onConnectorsClick}
              />
              <ResourceButton
                icon="🔗"
                label="Connections"
                description="User connections in this environment"
                onClick={onConnectionsClick}
              />
              <ResourceButton
                icon="🔗"
                label="Connection References"
                description="Dataverse connection references"
                onClick={onConnectionReferencesClick}
              />
              <ResourceButton
                icon="⚙️"
                label="Environment Variables"
                description="Configuration values"
                onClick={onEnvironmentVariablesClick}
              />
              <ResourceButton
                icon="🏢"
                label="Environment Settings"
                description="Configure management settings and view Dataverse organization properties"
                onClick={onOrgSettingsClick}
              />
            </ResourceSection>
            
            {/* Govern & Observe */}
            <ResourceSection
              title="Govern & Observe"
              icon="🔍"
              description="Monitor activity and compliance"
              footer={(
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <ShieldCheckIcon className="h-4 w-4 text-(--portal-standard-muted)" />
                    <span className="text-xs font-semibold text-(--portal-standard-text) uppercase tracking-wide">Managed Environment</span>
                    <span className={`ml-auto inline-flex items-center px-2 py-0.5 text-[10px] font-medium rounded border ${
                      isManaged
                        ? 'bg-(--portal-standard-info-text)/15 text-(--portal-standard-info-text) border-(--portal-standard-info-text)/30'
                        : 'bg-(--portal-standard-surface) text-(--portal-standard-muted) border-(--portal-standard-border)'
                    }`}>
                      {isManaged ? 'Enabled' : 'Disabled'}
                    </span>
                  </div>
                  <p className="text-xs text-(--portal-standard-muted) mb-3">
                    Enhanced governance: sharing limits, usage insights, DLP enforcement, maker welcome content.
                  </p>
                  <div className="flex gap-2 flex-wrap">
                    {isManaged ? (
                      <button
                        type="button"
                        onClick={handleDisableManaged}
                        disabled={managedOp.loading}
                        className="px-3 py-1 text-xs font-medium bg-red-600 hover:bg-red-500 disabled:bg-(--portal-standard-border)/50 text-white rounded transition-colors"
                      >
                        {managedOp.loading ? '…' : 'Disable Managed'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleEnableManaged}
                        disabled={managedOp.loading}
                        className="px-3 py-1 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 disabled:bg-(--portal-standard-border)/50 text-white rounded transition-colors"
                      >
                        {managedOp.loading ? '…' : 'Enable Managed'}
                      </button>
                    )}
                  </div>
                  {managedOp.success && <div className="text-xs text-(--portal-standard-success-text) mt-2">✓ {managedOp.success}</div>}
                  {managedOp.error && <div className="text-xs text-(--portal-standard-danger-text) mt-2">✗ {managedOp.error}</div>}
                </div>
              )}
            >
              <ResourceButton
                icon="📊"
                label="Dataverse Analytics"
                description="Analytics dashboard for this environment"
                onClick={onDataverseAnalyticsClick}
              />
              <ResourceButton
                icon="💬"
                label="Transcripts"
                description="Copilot conversation logs"
                onClick={onTranscriptsClick}
              />
              <ResourceButton
                icon="🔍"
                label="Auditing"
                description="Dataverse audit trail"
                onClick={onAuditClick}
              />
              <ResourceButton
                icon="🚀"
                label="App Launches"
                description="Power App launch events (last 30 days)"
                onClick={onPowerAppLaunchesClick}
              />
              <ResourceButton
                icon="🛡️"
                label="Code Apps CSP"
                description="Configure content security policy"
                onClick={onCodeAppsCspClick}
              />
              <ResourceButton
                icon="🚨"
                label="Threat Protection"
                description="Real-time agent threat detection"
                onClick={onThreatDetectionClick}
              />
            </ResourceSection>

            {/* Lifecycle Management — requires Dataverse */}
            {hasDataverse && (
            <section className="rounded-xl border border-(--portal-standard-border)/70 dark:border-white/10 bg-white/70 dark:bg-(--portal-standard-panel)/35 p-3">
              <div className="flex items-center gap-2 mb-2">
                <span>🔄</span>
                <span className="text-xs font-semibold text-(--portal-standard-text) uppercase tracking-wide">Lifecycle Management</span>
              </div>
              <p className="text-xs text-(--portal-standard-muted) mb-3">Backup, restore, copy and reset this environment</p>

              {/* Backup */}
              <div className="mb-3 p-3 rounded-lg bg-(--portal-standard-info-bg) border border-(--portal-standard-info-text)/70">
                <div className="text-xs font-semibold text-(--portal-standard-info-text) mb-2 flex items-center gap-1">💾 Create Backup</div>
                <div className="flex gap-2 mb-1">
                  <input
                    type="text"
                    aria-label="Backup label"
                    placeholder="Label (optional)"
                    value={backupLabel}
                    onChange={e=>setBackupLabel(e.target.value)}
                    className="flex-1 px-2 py-1 text-xs rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) placeholder:text-(--portal-standard-muted) focus:outline-none focus:ring-1 focus:ring-(--portal-standard-focus)"
                  />
                  <button
                    type="button"
                    onClick={handleBackupCreate}
                    disabled={backupOp.loading}
                    className="px-3 py-1 text-xs font-medium bg-(--portal-standard-action) hover:bg-blue-500 disabled:bg-(--portal-standard-border)/50 text-white rounded transition-colors"
                  >
                    {backupOp.loading ? '…' : 'Backup'}
                  </button>
                  <button
                    type="button"
                    onClick={handleBackupsList}
                    disabled={backupsListState.loading}
                    className="px-3 py-1 text-xs font-medium bg-portal-accent-cyan-solid hover:bg-portal-accent-cyan-solid-hover disabled:bg-(--portal-standard-border)/50 text-white rounded transition-colors"
                  >
                    {backupsListState.loading ? '…' : backupsListState.show ? 'Hide' : 'List'}
                  </button>
                </div>
                {backupOp.success && <div className="text-xs text-(--portal-standard-success-text)">✓ {backupOp.success}</div>}
                {backupOp.error && <div className="text-xs text-(--portal-standard-danger-text)">✗ {backupOp.error}</div>}
                {backupsListState.error && <div className="text-xs text-(--portal-standard-danger-text)">✗ {backupsListState.error}</div>}
                {backupsListState.show && !backupsListState.loading && backupsListState.items.length === 0 && (
                  <div className="text-xs text-(--portal-standard-muted) mt-1">No backups found</div>
                )}
                {backupsListState.show && backupsListState.items.length > 0 && (
                  <div className="mt-2 space-y-1 max-h-40 overflow-y-auto">
                    {backupsListState.items.map((b,i) => (
                      <div key={b.id||i} className="text-xs p-1.5 bg-white dark:bg-(--portal-standard-panel)/60 rounded border border-(--portal-standard-border) space-y-0.5">
                        {b.label && <div className="font-medium text-(--portal-standard-text)">🏷️ {b.label}</div>}
                        {b.backupPointDateTime && (
                          <div className="text-(--portal-standard-muted)">
                            <span className="font-medium">Point:</span> {formatAbsoluteDateTime(b.backupPointDateTime)}
                            {' '}
                            <button
                              type="button"
                              onClick={() => setRestoreDateTime(new Date(b.backupPointDateTime).toISOString().slice(0,16))}
                              className="ml-1 text-(--portal-standard-warning-text) hover:text-(--portal-standard-warning-text) underline"
                            >use</button>
                          </div>
                        )}
                        {b.backupExpiryDateTime && (
                          <div className="text-(--portal-standard-muted)"><span className="font-medium">Expires:</span> {formatAbsoluteDateTime(b.backupExpiryDateTime)}</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Restore */}
              <div className="mb-3 p-3 rounded-lg bg-(--portal-standard-warning-bg) border border-(--portal-standard-warning-text)/70">
                <div className="text-xs font-semibold text-(--portal-standard-warning-text) mb-2 flex items-center gap-1">⏪ Restore from Backup</div>
                <div className="flex gap-2 mb-1">
                  <input
                    type="datetime-local"
                    aria-label="Restore point date and time"
                    value={restoreDateTime}
                    onChange={e=>setRestoreDateTime(e.target.value)}
                    className="flex-1 px-2 py-1 text-xs rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) focus:outline-none focus:ring-1 focus:ring-amber-500"
                  />
                  <button
                    type="button"
                    onClick={handleRestore}
                    disabled={restoreOp.loading || !restoreDateTime}
                    className="px-3 py-1 text-xs font-medium bg-amber-600 hover:bg-amber-500 disabled:bg-(--portal-standard-border)/50 text-white rounded transition-colors"
                  >
                    {restoreOp.loading ? '…' : 'Restore'}
                  </button>
                </div>
                <div className="text-xs text-(--portal-standard-muted)">Click &quot;use&quot; next to a backup above, or enter a datetime manually</div>
                {restoreOp.success && <div className="text-xs text-(--portal-standard-success-text) mt-1">✓ {restoreOp.success}</div>}
                {restoreOp.error && <div className="text-xs text-(--portal-standard-danger-text) mt-1">✗ {restoreOp.error}</div>}
              </div>

              {/* Copy */}
              <div className="mb-3 p-3 rounded-lg bg-portal-accent-violet-bg border border-portal-accent-violet-border">
                <div className="text-xs font-semibold text-portal-accent-violet-fg mb-2 flex items-center gap-1">📋 Copy to Environment</div>
                <div className="flex gap-2 mb-2">
                  <input
                    type="text"
                    aria-label="Target environment ID"
                    placeholder="Target Environment ID (GUID)"
                    value={copyTargetId}
                    onChange={e=>setCopyTargetId(e.target.value)}
                    className="flex-1 px-2 py-1 text-xs rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) placeholder:text-(--portal-standard-muted) focus:outline-none focus:ring-1 focus:ring-[color:var(--portal-standard-focus)] font-mono"
                  />
                </div>
                <div className="flex gap-2">
                  <select
                    aria-label="Copy type"
                    value={copyTypeVal}
                    onChange={e=>setCopyTypeVal(e.target.value as 'MinimalCopy'|'FullCopy')}
                    className="flex-1 px-2 py-1 text-xs rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) focus:outline-none focus:ring-1 focus:ring-[color:var(--portal-standard-focus)]"
                  >
                    <option value="MinimalCopy">Minimal (schema only)</option>
                    <option value="FullCopy">Full (schema + data)</option>
                  </select>
                  <button
                    type="button"
                    onClick={handleCopy}
                    disabled={copyOp.loading || !copyTargetId.trim()}
                    className="px-3 py-1 text-xs font-medium bg-portal-accent-violet-solid hover:bg-portal-accent-violet-solid-hover disabled:bg-(--portal-standard-border)/50 text-white rounded transition-colors whitespace-nowrap"
                  >
                    {copyOp.loading ? '…' : 'Copy'}
                  </button>
                </div>
                {copyOp.success && <div className="text-xs text-(--portal-standard-success-text) mt-1">✓ {copyOp.success}</div>}
                {copyOp.error && <div className="text-xs text-(--portal-standard-danger-text) mt-1">✗ {copyOp.error}</div>}
              </div>

              {/* Reset */}
              <div className="p-3 rounded-lg bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/70">
                <div className="text-xs font-semibold text-(--portal-standard-danger-text) mb-1 flex items-center gap-1">🔄 Reset Environment</div>
                <div className="text-xs text-(--portal-standard-muted) mb-2">Removes ALL customizations, apps, flows and data. Cannot be undone.</div>
                <button
                  type="button"
                  onClick={handleReset}
                  disabled={resetOp.loading}
                  className="px-3 py-1 text-xs font-medium bg-red-700 hover:bg-red-600 disabled:bg-(--portal-standard-border)/50 text-white rounded transition-colors"
                >
                  {resetOp.loading ? 'Resetting…' : '⚠️ Reset Environment'}
                </button>
                {resetOp.success && <div className="text-xs text-(--portal-standard-success-text) mt-1">✓ {resetOp.success}</div>}
                {resetOp.error && <div className="text-xs text-(--portal-standard-danger-text) mt-1">✗ {resetOp.error}</div>}
              </div>
            </section>

            )}

            {/* Access & Collaboration */}
            <ResourceSection title="Access & Collaboration" icon="👥" description="Manage users and permissions">
              <ResourceButton
                icon="👥"
                label="Teams"
                description="Security groups & members"
                onClick={onTeamsClick}
              />
              {onApplyAdminRole && (
                <PrivilegedActionButton
                  icon="👑"
                  label="Apply Admin Role"
                  description="Grant System Administrator role to current user"
                  onClick={onApplyAdminRole}
                  loading={applyAdminRoleOp?.loading}
                  success={applyAdminRoleOp?.success}
                  error={applyAdminRoleOp?.error}
                />
              )}
            </ResourceSection>
            
          </div>
        </div>
      )}
    </div>
  )
}

// Resource section container for grouped resources
function ResourceSection({
  title,
  icon,
  description,
  children,
  footer
}: {
  title: string
  icon: string
  description: string
  children: React.ReactNode
  footer?: React.ReactNode
}) {
  return (
    <section className="rounded-xl border border-(--portal-standard-border)/70 dark:border-white/10 bg-white/70 dark:bg-(--portal-standard-panel)/35 p-3">
      <div className="mb-3 border-b border-(--portal-standard-border)/70 dark:border-white/10 pb-2">
        <div className="flex items-center gap-2">
          <span className="text-base">{icon}</span>
          <h4 className="text-sm font-bold text-(--portal-standard-text)">{title}</h4>
        </div>
        <p className="mt-1 text-xs text-(--portal-standard-muted)">{description}</p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {children}
      </div>
      {footer && (
        <div className="mt-3 pt-3 border-t border-(--portal-standard-border)/70 dark:border-white/10">
          {footer}
        </div>
      )}
    </section>
  )
}

// Resource action button component for expanded view
function ResourceButton({ 
  icon, 
  label, 
  description, 
  onClick,
  count,
  countLoading = false,
  variant = 'primary'
}: { 
  icon: string
  label: string
  description: string
  onClick: () => void
  count?: number | null
  countLoading?: boolean
  variant?: 'primary' | 'secondary'
}) {
  const hasCount = typeof count === 'number' || count === null || countLoading
  const countLabel = countLoading ? '...' : typeof count === 'number' ? count.toLocaleString() : '—'
  const countTitle = typeof count === 'number' ? `${count.toLocaleString()} total` : 'Count unavailable'

  return (
    <button
      type="button"
      onClick={onClick}
      className={`p-3 rounded-lg border transition-all duration-200 text-left group focus:outline-none focus:ring-2 focus:ring-blue-500/50 min-h-[86px] flex flex-col justify-between ${
        variant === 'primary'
          ? 'bg-white dark:bg-(--portal-standard-panel)/50 border-(--portal-standard-border)/80 hover:border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30 hover:shadow-md'
          : 'bg-(--portal-standard-border)/60 border-(--portal-standard-border)/60 hover:border-(--portal-standard-border)/80 hover:bg-(--portal-standard-border)/60'
      }`}
    >
      <div className="flex items-start justify-between gap-3 mb-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-base group-hover:scale-110 transition-transform shrink-0">{icon}</span>
          <span className="text-sm font-semibold text-(--portal-standard-text) transition-colors break-words">{label}</span>
        </div>
        {hasCount && (
          <span
            className={`inline-flex h-6 min-w-9 shrink-0 items-center justify-center rounded-full border px-2 text-xs font-bold tabular-nums transition-colors ${
              typeof count === 'number'
                ? 'border-(--portal-standard-info-text)/40 bg-(--portal-standard-info-text)/15 text-(--portal-standard-info-text) group-hover:border-(--portal-standard-info-text)/60 group-hover:bg-(--portal-standard-info-text)/25'
                : countLoading
                  ? 'border-(--portal-standard-border)/70 bg-(--portal-standard-surface) text-(--portal-standard-muted)'
                  : 'border-(--portal-standard-border)/70 bg-(--portal-standard-surface) text-(--portal-standard-muted)'
            }`}
            title={countTitle}
            aria-label={countTitle}
          >
            {countLabel}
          </span>
        )}
      </div>
      <div className="text-xs text-(--portal-standard-muted) group-hover:text-(--portal-standard-text) transition-colors line-clamp-2">{description}</div>
    </button>
  )
}

// Privileged action button with enhanced visual treatment
function PrivilegedActionButton({
  icon,
  label,
  description,
  onClick,
  loading,
  success,
  error
}: {
  icon: string
  label: string
  description: string
  onClick: () => void
  loading?: boolean
  success?: string | null
  error?: string | null
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={loading}
      className="p-3 rounded-lg bg-gradient-to-br from-portal-accent-purple-bg to-portal-accent-purple-bg border-2 border-portal-accent-purple-border hover:border-[color:var(--portal-standard-accent)] hover:from-portal-accent-purple-solid-hover hover:to-portal-accent-purple-solid-hover transition-all duration-300 text-left disabled:opacity-60 disabled:cursor-not-allowed group focus:outline-none focus:ring-2 focus:ring-[color:var(--portal-standard-focus)] hover:shadow-lg hover:shadow-black/10 min-h-[86px]"
    >
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-portal-accent-purple-bg border border-portal-accent-purple-border flex items-center justify-center group-hover:scale-110 group-hover:bg-black/5 transition-all shrink-0">
            <span className="text-base">{icon}</span>
          </div>
          <span className="text-sm font-bold text-portal-accent-purple-fg transition-colors break-words">{label}</span>
        </div>
        <div className="w-2 h-2 rounded-full bg-portal-accent-purple-chart animate-pulse shrink-0" />
      </div>
      <div className="text-xs pl-9">
        {loading ? (
          <span className="flex items-center gap-2 text-portal-accent-purple-fg">
            <span className="inline-block w-3 h-3 border-2 border-portal-accent-purple-border border-t-transparent rounded-full animate-spin"></span>
            Applying role...
          </span>
        ) : success ? (
          <span className="text-(--portal-standard-success-text) font-medium">✓ {success}</span>
        ) : error ? (
          <span className="text-(--portal-standard-danger-text) font-medium">✗ {error}</span>
        ) : (
          <span className="text-portal-accent-purple-fg group-hover:text-portal-accent-purple-fg transition-colors line-clamp-2">{description}</span>
        )}
      </div>
    </button>
  )
}
