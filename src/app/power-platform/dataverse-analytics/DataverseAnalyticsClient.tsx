'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useSearchParams } from 'next/navigation'
import { ChartBarIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { walkCursorPages } from '@/lib/cursorPaging'
import AnalyticsKpiGrid from './components/AnalyticsKpiGrid'
import AnalyticsTabs from './components/AnalyticsTabs'
import { csvSafeCell } from '@/lib/exportUtils'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

type BasicObject = Record<string, unknown>

type EnvironmentsResponse = {
  value?: Array<{
    id?: string
    name?: string
    properties?: {
      displayName?: string
      linkedEnvironmentMetadata?: {
        instanceUrl?: string
      }
    }
  }>
}

type CapacityResponse = {
  total?: {
    database?: number
    file?: number
    log?: number
  }
  used?: {
    database?: number
    file?: number
    log?: number
  }
  capacityType?: {
    databaseCapacity?: { allocated?: number; consumed?: number }
    fileCapacity?: { allocated?: number; consumed?: number }
    logCapacity?: { allocated?: number; consumed?: number }
  }
}

type InventoryResponse = {
  data?: BasicObject[]
}

type InventoryReportResponse = {
  data?: BasicObject[]
  skipToken?: string | null
  hasMore?: boolean
}

type FlowLogsResponse = {
  value?: BasicObject[]
  count?: number | null
  truncated?: boolean
}

type DataverseQueryResponse = {
  value?: BasicObject[]
  count?: number
}

type DataverseTablesResponse = {
  value?: BasicObject[]
  nextLink?: string
  '@odata.nextLink'?: string
}

type EnvironmentOption = {
  id: string
  name: string
  displayName: string
  instanceUrl: string
}

type OpsPoint = {
  hour: string
  creates: number
  reads: number
  updates: number
  deletes: number
}

type JobsByStatePoint = { name: string; value: number }
type JobsByOperationPoint = { operation: string; value: number }
type PluginSummaryPoint = { plugin: string; executions: number; failures: number; avgDurationMs: number; lastSeen: string }
type ApiSummaryPoint = { api: string; calls: number; failures: number; lastSeen: string }
type MailboxSummaryPoint = { status: string; value: number }
type ActiveUsersByBusinessUnitPoint = { businessUnit: string; users: number }
type ActiveUsersByAccessModePoint = { accessMode: string; users: number }
type ActiveUsersBySecurityRolePoint = { securityRole: string; users: number }
type FailedWorkflowPoint = { workflow: string; total: number; failed: number; failureRate: number }
type JobReliabilityPoint = { hour: string; total: number; failed: number; failureRate: number }
type HealthContributorPoint = { name: string; score: number; detail: string }
type EntityUsagePoint = {
  entity: string
  logicalName: string
  creates: number
  reads: number
  updates: number
  deletes: number
  total: number
  isCustom: boolean
}

type AnalyticsTab =
  | 'overview'
  | 'insights'
  | 'powerApps'
  | 'activeUsers'
  | 'systemJobs'
  | 'plugins'
  | 'apiCalls'
  | 'mailbox'
  | 'downloadReports'

const numberOrZero = (value: unknown): number => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

const textOrDefault = (value: unknown, fallback = '-'): string => {
  if (typeof value === 'string' && value.trim()) return value
  return fallback
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

const toPercent = (numerator: number, denominator: number): number => {
  if (!denominator) return 0
  return (numerator / denominator) * 100
}

const toDataverseApiUrl = (instanceUrl: string): string => {
  const cleaned = String(instanceUrl).replace(/\/+$/, '')
  if (/\.api\.crm\d*\.dynamics\.com/i.test(cleaned)) return cleaned
  return cleaned.replace(/\.crm(\d*)\.dynamics\.com/i, '.api.crm$1.dynamics.com')
}

const toDataverseOrgUrl = (instanceUrl: string): string => {
  const cleaned = String(instanceUrl).replace(/\/+$/, '')
  return cleaned.replace(/\.api\.crm(\d*)\.dynamics\.com/i, '.crm$1.dynamics.com')
}

const classifyOperation = (name: string): 'creates' | 'reads' | 'updates' | 'deletes' => {
  const normalized = name.toLowerCase()
  if (/delete|remove|purge/.test(normalized)) return 'deletes'
  if (/update|set|modify|patch/.test(normalized)) return 'updates'
  if (/read|retrieve|get|query|list/.test(normalized)) return 'reads'
  return 'creates'
}

const formatIsoDate = (value: string): string => {
  if (!value) return '-'
  const dt = new Date(value)
  if (Number.isNaN(dt.getTime())) return '-'
  return dt.toLocaleString()
}

const toCsv = (rows: Array<Record<string, unknown>>): string => {
  if (rows.length === 0) return 'No data\n'
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))]
  const lines = [headers.map(csvSafeCell).join(',')]
  for (const row of rows) {
    lines.push(headers.map((h) => csvSafeCell(row[h])).join(','))
  }
  return `${lines.join('\n')}\n`
}

const downloadCsv = (fileName: string, rows: Array<Record<string, unknown>>) => {
  const csv = toCsv(rows)
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', fileName)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

const accessModeName = (value: unknown): string => {
  const mode = numberOrZero(value)
  if (mode === 0) return 'Read-Write'
  if (mode === 1) return 'Administrative'
  if (mode === 2) return 'Read'
  if (mode === 3) return 'Support'
  if (mode === 4) return 'Non-interactive'
  if (mode === 5) return 'Delegated admin'
  return 'Other'
}

const resourceTypeColors = ['#22c55e', '#0ea5e9', '#f59e0b', '#a855f7', '#ef4444', '#14b8a6', '#f97316', '#84cc16']
const donutColors = ['#60a5fa', '#22c55e', '#f59e0b', '#a78bfa', '#f43f5e', '#06b6d4', '#f97316', '#84cc16']
const SYSTEM_OWNER_GUIDS = new Set([
  '00000000-0000-0000-0000-000000000000',
  '00000000-0000-0000-0000-5157eaa02fcd',
])

const isSystemOwnerGuid = (value: unknown): boolean => {
  if (typeof value !== 'string') return false
  return SYSTEM_OWNER_GUIDS.has(value.trim().toLowerCase())
}

const resourceTypeLabelMap: Record<string, string> = {
  canvasapps: 'Canvas Apps',
  environmentgroups: 'Environment Groups',
  modeldrivenapps: 'Model-driven apps',
  cloudflows: 'Cloud Flows',
  desktopflows: 'Desktop Flows',
}

const formatResourceTypeLabel = (value: string): string => {
  const suffix = value.split('/').pop()?.trim().toLowerCase() ?? 'unknown'
  const mapped = resourceTypeLabelMap[suffix]
  if (mapped) return mapped

  const normalized = suffix
    .replace(/[-_]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([a-z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([a-z])/g, '$1 $2')
    .trim()

  if (!normalized) return 'Unknown'
  return normalized
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

const formatResourceTypeSuffix = (value: unknown): string => {
  if (typeof value !== 'string') return 'Unknown'
  const trimmed = value.trim()
  if (!trimmed) return 'Unknown'

  return trimmed.split('/').pop()?.trim() || trimmed
}

type RecentResourceRow = { name: string; type: string; createdDate: string; owner: string }
type EnvironmentResourceRow = { environmentName: string; resources: number }
type RecentUserRow = { name: string; modifiedOn: string }
type FailureDetailRow = { createdOn: string; operationType: string; stateCode: number; statusCode: number; errorMessage: string }

const RECENT_RESOURCE_COLUMNS: DataTableColumn<RecentResourceRow>[] = [
  { key: 'name', header: 'Name', rowHeader: true, className: 'font-normal wrap-anywhere', cell: (row) => row.name },
  { key: 'type', header: 'Type', cell: (row) => row.type },
  { key: 'owner', header: 'Owner', cell: (row) => row.owner },
  { key: 'createdDate', header: 'Created', cell: (row) => (row.createdDate === '-' ? '-' : formatIsoDate(row.createdDate)) },
]

const ENVIRONMENT_RESOURCE_COLUMNS: DataTableColumn<EnvironmentResourceRow>[] = [
  { key: 'environmentName', header: 'Environment', rowHeader: true, className: 'font-normal wrap-anywhere', cell: (row) => row.environmentName },
  { key: 'resources', header: 'Resource count', numeric: true, cell: (row) => row.resources },
]

const FAILURE_DETAIL_COLUMNS: DataTableColumn<FailureDetailRow>[] = [
  { key: 'createdOn', header: 'Created', className: 'align-top', cell: (item) => formatIsoDate(item.createdOn) },
  { key: 'operationType', header: 'Operation', className: 'align-top', cell: (item) => item.operationType },
  { key: 'stateCode', header: 'State', numeric: true, className: 'align-top', cell: (item) => item.stateCode },
  { key: 'statusCode', header: 'Status', numeric: true, className: 'align-top', cell: (item) => item.statusCode },
  {
    key: 'errorMessage',
    header: 'Error',
    className: 'align-top text-xs leading-5 text-(--portal-standard-text)',
    cell: (item) => <pre className="whitespace-pre-wrap break-words font-sans">{item.errorMessage}</pre>,
  },
]

const RECENT_USER_COLUMNS: DataTableColumn<RecentUserRow>[] = [
  { key: 'name', header: 'User', rowHeader: true, className: 'font-normal wrap-anywhere', cell: (user) => user.name },
  { key: 'modifiedOn', header: 'Last updated', cell: (user) => formatIsoDate(user.modifiedOn) },
]

const SYSTEM_JOB_COLUMNS: DataTableColumn<BasicObject>[] = [
  { key: 'name', header: 'Name', rowHeader: true, className: 'font-normal wrap-anywhere', cell: (job) => textOrDefault(job.name) },
  { key: 'operationtype', header: 'Operation', cell: (job) => textOrDefault(job.operationtype) },
  { key: 'statecode', header: 'State', numeric: true, cell: (job) => numberOrZero(job.statecode) },
  { key: 'statuscode', header: 'Status', numeric: true, cell: (job) => numberOrZero(job.statuscode) },
  { key: 'createdon', header: 'Created', cell: (job) => formatIsoDate(textOrDefault(job.createdon, '')) },
]

const PLUGIN_SUMMARY_COLUMNS: DataTableColumn<PluginSummaryPoint>[] = [
  { key: 'plugin', header: 'Plug-in', rowHeader: true, className: 'font-normal wrap-anywhere', cell: (p) => p.plugin },
  { key: 'executions', header: 'Executions', numeric: true, cell: (p) => p.executions },
  { key: 'failures', header: 'Failures', numeric: true, cell: (p) => p.failures },
  { key: 'avgDurationMs', header: 'Avg Duration (ms)', numeric: true, cell: (p) => p.avgDurationMs },
  { key: 'lastSeen', header: 'Last seen', cell: (p) => formatIsoDate(p.lastSeen) },
]

const API_SUMMARY_COLUMNS: DataTableColumn<ApiSummaryPoint>[] = [
  { key: 'api', header: 'API', rowHeader: true, className: 'font-normal wrap-anywhere', cell: (a) => a.api },
  { key: 'calls', header: 'Calls', numeric: true, cell: (a) => a.calls },
  { key: 'failures', header: 'Failures', numeric: true, cell: (a) => a.failures },
  { key: 'lastSeen', header: 'Last seen', cell: (a) => formatIsoDate(a.lastSeen) },
]

const CUSTOM_ENTITY_COLUMNS: DataTableColumn<EntityUsagePoint>[] = [
  { key: 'entity', header: 'Entity', rowHeader: true, className: 'font-normal wrap-anywhere', cell: (entity) => entity.entity },
  { key: 'total', header: 'Operations', numeric: true, cell: (entity) => entity.total },
  { key: 'creates', header: 'Creates', numeric: true, cell: (entity) => entity.creates },
  { key: 'updates', header: 'Updates', numeric: true, cell: (entity) => entity.updates },
  { key: 'deletes', header: 'Deletes', numeric: true, cell: (entity) => entity.deletes },
]

const OOB_ENTITY_COLUMNS: DataTableColumn<EntityUsagePoint>[] = [
  { key: 'entity', header: 'Entity', rowHeader: true, className: 'font-normal wrap-anywhere', cell: (entity) => entity.entity },
  { key: 'total', header: 'Operations', numeric: true, cell: (entity) => entity.total },
  { key: 'creates', header: 'Creates', numeric: true, cell: (entity) => entity.creates },
  { key: 'reads', header: 'Reads', numeric: true, cell: (entity) => entity.reads },
  { key: 'updates', header: 'Updates', numeric: true, cell: (entity) => entity.updates },
  { key: 'deletes', header: 'Deletes', numeric: true, cell: (entity) => entity.deletes },
]

const MAILBOX_COLUMNS: DataTableColumn<BasicObject>[] = [
  { key: 'name', header: 'Name', rowHeader: true, className: 'font-normal wrap-anywhere', cell: (m) => textOrDefault(m.name) },
  { key: 'emailaddress', header: 'Email', className: 'wrap-anywhere', cell: (m) => textOrDefault(m.emailaddress) },
  { key: 'incoming', header: 'In', numeric: true, cell: (m) => numberOrZero(m.incomingemaildeliverymethod) },
  { key: 'outgoing', header: 'Out', numeric: true, cell: (m) => numberOrZero(m.outgoingemaildeliverymethod) },
  { key: 'statuscode', header: 'Status', numeric: true, cell: (m) => numberOrZero(m.statuscode) },
]

function buildWorkflowFailureColumns(onSelectWorkflow: (workflow: string) => void): DataTableColumn<FailedWorkflowPoint>[] {
  return [
    { key: 'workflow', header: 'Workflow', rowHeader: true, className: 'font-normal wrap-anywhere', cell: (row) => row.workflow },
    { key: 'total', header: 'Total jobs', numeric: true, cell: (row) => row.total },
    {
      key: 'failed',
      header: 'Failed jobs',
      numeric: true,
      cell: (row) => (
        <button
          type="button"
          onClick={() => onSelectWorkflow(row.workflow)}
          className="font-medium text-portal-accent-cyan-fg underline decoration-[color:var(--portal-standard-accent)] underline-offset-2 hover:text-portal-accent-cyan-fg"
          title={`View failed run details for ${row.workflow}`}
        >
          {row.failed}
        </button>
      ),
    },
    { key: 'failureRate', header: 'Failure rate', numeric: true, cell: (row) => `${row.failureRate}%` },
  ]
}

export default function DataverseAnalyticsClient({ initialEnvironments }: { initialEnvironments?: EnvironmentOption[] } = {}) {
  const searchParams = useSearchParams()
  const [loading, setLoading] = useState(true)
  const [environmentLoading, setEnvironmentLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<AnalyticsTab>('overview')

  const [capacity, setCapacity] = useState<CapacityResponse | null>(null)
  const [resourceSummary, setResourceSummary] = useState<InventoryResponse | null>(null)
  const [recentResources, setRecentResources] = useState<InventoryResponse | null>(null)
  const [crossTenantReports, setCrossTenantReports] = useState<unknown[]>([])

  const [environments, setEnvironments] = useState<EnvironmentOption[]>(initialEnvironments ?? [])
  const [selectedEnvironment, setSelectedEnvironment] = useState<string>('')
  const [isCompactMobile, setIsCompactMobile] = useState(false)

  const [userRows, setUserRows] = useState<BasicObject[]>([])
  const [userRoleRows, setUserRoleRows] = useState<BasicObject[]>([])
  const [topUsers, setTopUsers] = useState<Array<{ name: string; modifiedOn: string }>>([])
  const [workflowRows, setWorkflowRows] = useState<BasicObject[]>([])
  const [jobRows, setJobRows] = useState<BasicObject[]>([])
  const [pluginRows, setPluginRows] = useState<BasicObject[]>([])
  const [mailboxRows, setMailboxRows] = useState<BasicObject[]>([])
  const [tableDefinitions, setTableDefinitions] = useState<BasicObject[]>([])
  const [homeWarnings, setHomeWarnings] = useState<string[]>([])
  const [resourceWarnings, setResourceWarnings] = useState<string[]>([])
  const [environmentWarnings, setEnvironmentWarnings] = useState<string[]>([])

  const [canvasApps, setCanvasApps] = useState<BasicObject[]>([])
  const [modelDrivenApps, setModelDrivenApps] = useState<BasicObject[]>([])
  const [cloudFlows, setCloudFlows] = useState<BasicObject[]>([])
  const [resourcesByOwner, setResourcesByOwner] = useState<BasicObject[]>([])
  const [powerAppEnvironmentResources, setPowerAppEnvironmentResources] = useState<BasicObject[]>([])
  const [flowLogsTelemetry, setFlowLogsTelemetry] = useState({
    runs30d: 0,
    failed30d: 0,
    topWorkflow: '-',
  })

  const [opsTimeline, setOpsTimeline] = useState<OpsPoint[]>([])
  const [jobsByState, setJobsByState] = useState<JobsByStatePoint[]>([])
  const [jobsByOperation, setJobsByOperation] = useState<JobsByOperationPoint[]>([])
  const [pluginSummary, setPluginSummary] = useState<PluginSummaryPoint[]>([])
  const [apiSummary, setApiSummary] = useState<ApiSummaryPoint[]>([])
  const [mailboxSummary, setMailboxSummary] = useState<MailboxSummaryPoint[]>([])
  const [selectedFailureWorkflow, setSelectedFailureWorkflow] = useState<string | null>(null)

  const [envTotals, setEnvTotals] = useState({
    activeUsers: 0,
    teams: 0,
    workflows: 0,
    jobs24h: 0,
    failedJobs24h: 0,
    plugins7d: 0,
    apiCalls7d: 0,
    mailboxes: 0,
    powerApps: 0,
    modelDrivenApps: 0,
    cloudFlows: 0,
  })

  const requestedEnvironment = useMemo(() => {
    const raw = searchParams.get('environment') || searchParams.get('instanceUrl') || ''
    return raw.trim()
  }, [searchParams])

  const chartAxisStyle = useMemo(() => ({ fill: 'var(--portal-standard-muted)', fontSize: 12 }), [])
  const chartLegendStyle = useMemo(() => ({ color: 'var(--portal-standard-text)', fontSize: 12 }), [])
  const chartTooltipStyle = useMemo(
    () => ({
      backgroundColor: 'rgba(15, 23, 42, 0.95)',
      border: '1px solid rgba(148, 163, 184, 0.22)',
      borderRadius: '10px',
      color: '#e2e8f0',
      fontSize: '12px',
    }),
    []
  )

  const fetchJson = useCallback(async <T,>(url: string): Promise<T> => {
    const response = await fetch(url)
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
      const message =
        (payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
          ? payload.error
          : null) || `Request failed (${response.status})`
      throw new Error(message)
    }
    return payload as T
  }, [])

  const fetchInventoryReport = useCallback(
    async (reportId: string, maxRows = 300, onFailure?: () => void): Promise<BasicObject[]> => {
      const allRows: BasicObject[] = []
      let skipToken: string | null = null
      const seenTokens = new Set<string>()

      // Pull paged report results until we hit maxRows or the API has no more pages.
      while (allRows.length < maxRows) {
        const queryString: string = skipToken ? `?skipToken=${encodeURIComponent(skipToken)}` : ''
        const res = await fetchJson<InventoryReportResponse>(
          `/api/power-platform/inventory-reports/${reportId}${queryString}`
        ).catch(() => {
          onFailure?.()
          return { data: [], skipToken: null, hasMore: false }
        })

        const pageRows = Array.isArray(res?.data) ? res.data : []
        if (pageRows.length === 0) break

        allRows.push(...pageRows)

        const nextToken = typeof res?.skipToken === 'string' ? res.skipToken : null
        if (!res?.hasMore || !nextToken || seenTokens.has(nextToken)) break

        seenTokens.add(nextToken)
        skipToken = nextToken
      }

      return allRows.slice(0, maxRows)
    },
    [fetchJson]
  )

  const fetchAllDataverseTables = useCallback(
    async (instanceUrl: string, maxRows = 5000, onFailure?: () => void): Promise<BasicObject[]> => {
      const walk = await walkCursorPages<BasicObject, string>({
        // Every non-empty page adds at least one row, so maxRows bounds the page count.
        maxPages: maxRows,
        maxItems: maxRows,
        fetchPage: async (nextLink) => {
          const base = `/api/power-platform/dataverse/tables?instanceUrl=${encodeURIComponent(instanceUrl)}&$top=5000`
          const url = nextLink ? `${base}&nextLink=${encodeURIComponent(nextLink)}` : base

          const page = await fetchJson<DataverseTablesResponse>(url).catch(
            (): DataverseTablesResponse => {
              onFailure?.()
              return { value: [] }
            }
          )
          const items = Array.isArray(page?.value) ? page.value : []
          if (items.length === 0) return { items, next: null }

          const next =
            (typeof page?.nextLink === 'string' && page.nextLink) ||
            (typeof page?.['@odata.nextLink'] === 'string' && page['@odata.nextLink']) ||
            null
          return { items, next }
        },
      })

      return walk.items
    },
    [fetchJson]
  )

  const loadHomeSharedAnalytics = useCallback(async () => {
    const failures: string[] = []
    const soft = <T,>(label: string, request: Promise<T>, fallback: T): Promise<T> =>
      request.catch(() => {
        failures.push(label)
        return fallback
      })
    const [capacityData, summaryData, recentData, crossTenantData, envData] = await Promise.all([
      soft<CapacityResponse | null>('Tenant capacity', fetchJson<CapacityResponse>('/api/power-platform/licensing/tenant-capacity'), null),
      soft<InventoryResponse | null>('Resources by type and location', fetchJson<InventoryResponse>('/api/power-platform/inventory-reports/resource-by-type-location'), null),
      soft<InventoryResponse | null>('Recently created resources', fetchJson<InventoryResponse>('/api/power-platform/inventory-reports/recent-resources'), null),
      soft<{ value?: unknown[] }>('Cross-tenant reports', fetchJson<{ value?: unknown[] }>('/api/power-platform/governance/cross-tenant-reports'), { value: [] }),
      soft<EnvironmentsResponse>('Environment list', fetchJson<EnvironmentsResponse>('/api/power-platform/environments'), { value: [] }),
    ])
    setHomeWarnings(failures)

    setCapacity(capacityData)
    setResourceSummary(summaryData)
    setRecentResources(recentData)
    setCrossTenantReports(Array.isArray(crossTenantData?.value) ? crossTenantData.value : [])

    const envOptions = (envData?.value || [])
      .map((env) => {
        const displayName = env?.properties?.displayName || env.name || 'Unnamed environment'
        const instanceUrl = env?.properties?.linkedEnvironmentMetadata?.instanceUrl
        if (!env.id || !env.name || !instanceUrl) return null
        return {
          id: env.id,
          name: env.name,
          displayName,
          instanceUrl: toDataverseApiUrl(instanceUrl),
        }
      })
      .filter((item): item is EnvironmentOption => item !== null)

    setEnvironments(envOptions)
    if (!selectedEnvironment && envOptions[0]?.instanceUrl) {
      if (requestedEnvironment) {
        const requestedApiUrl = toDataverseApiUrl(requestedEnvironment)
        const matched = envOptions.find((env) => env.instanceUrl === requestedApiUrl)
        if (matched?.instanceUrl) {
          setSelectedEnvironment(matched.instanceUrl)
          return
        }
      }

      setSelectedEnvironment(envOptions[0].instanceUrl)
    }
  }, [fetchJson, requestedEnvironment, selectedEnvironment])

  const loadResourceSharedAnalytics = useCallback(async () => {
    const failed = new Set<string>()
    const report = (id: string, label: string) =>
      fetchInventoryReport(id, 400, () => failed.add(label))
    const [canvasData, modelDrivenData, cloudFlowData, ownerData, envResourceData] = await Promise.all([
      report('canvas-apps', 'Canvas apps'),
      report('model-driven-apps', 'Model-driven apps'),
      report('cloud-flows', 'Cloud flows'),
      report('resources-by-owner', 'Resources by owner'),
      report('environment-resources', 'Environment resources'),
    ])
    setResourceWarnings([...failed])
    setCanvasApps(canvasData)
    setModelDrivenApps(modelDrivenData)
    setCloudFlows(cloudFlowData)
    setResourcesByOwner(ownerData)
    setPowerAppEnvironmentResources(envResourceData)
    setEnvTotals((prev) => ({
      ...prev,
      powerApps: canvasData.length,
      modelDrivenApps: modelDrivenData.length,
      cloudFlows: cloudFlowData.length,
    }))
  }, [fetchInventoryReport])

  const loadEnvironmentAnalytics = useCallback(
    async (instanceUrl: string, tab: AnalyticsTab = 'overview', isCancelled?: () => boolean) => {
      if (!instanceUrl) return

      setEnvironmentLoading(true)

      const cutoff24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
      const cutoff7d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
      const cutoff30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
      const nowIso = new Date().toISOString()
      const dataverseOrgUrl = toDataverseOrgUrl(instanceUrl)

      const needsUsers = tab === 'overview' || tab === 'activeUsers' || tab === 'downloadReports'
      const needsTeams = tab === 'overview'
      const needsWorkflows = tab === 'overview' || tab === 'systemJobs' || tab === 'downloadReports'
      const needsJobs = tab === 'overview' || tab === 'systemJobs' || tab === 'insights' || tab === 'downloadReports'
      const needsPlugins = tab === 'overview' || tab === 'plugins' || tab === 'apiCalls' || tab === 'insights' || tab === 'downloadReports'
      const needsMailboxes = tab === 'overview' || tab === 'mailbox' || tab === 'insights' || tab === 'downloadReports'
      const needsFlowLogs = tab === 'overview' || tab === 'powerApps' || tab === 'downloadReports'
      const needsSecurityRoles = tab === 'activeUsers' || tab === 'downloadReports'
      const needsTableMetadata = tab === 'activeUsers' || tab === 'apiCalls' || tab === 'downloadReports'

      const usersUrl = `/api/power-platform/dataverse/query?instanceUrl=${encodeURIComponent(instanceUrl)}&entitySet=systemusers&$select=fullname,isdisabled,modifiedon,accessmode,_businessunitid_value&$filter=${encodeURIComponent('isdisabled eq false')}&$top=5000&includeAnnotations=true`
      const userRolesUrl = `/api/power-platform/dataverse/query?instanceUrl=${encodeURIComponent(instanceUrl)}&entitySet=systemusers&$select=systemuserid,fullname&$filter=${encodeURIComponent('isdisabled eq false')}&$expand=${encodeURIComponent('systemuserroles_association($select=name,roleid)')}&$top=5000&includeAnnotations=true`
      const teamsUrl = `/api/power-platform/dataverse/query?instanceUrl=${encodeURIComponent(instanceUrl)}&entitySet=teams&$select=teamid&$top=5000`
      const workflowsUrl = `/api/power-platform/dataverse/query?instanceUrl=${encodeURIComponent(instanceUrl)}&entitySet=workflows&$select=workflowid,name,statecode,category,modifiedon&$top=5000`
      const jobsUrl = `/api/power-platform/dataverse/query?instanceUrl=${encodeURIComponent(instanceUrl)}&entitySet=asyncoperations&$select=name,createdon,statecode,statuscode,operationtype,message&$filter=${encodeURIComponent(
        `createdon ge ${cutoff24h}`
      )}&$orderby=${encodeURIComponent('createdon desc')}&$top=5000`
      const pluginUrl = `/api/power-platform/dataverse/query?instanceUrl=${encodeURIComponent(instanceUrl)}&entitySet=plugintracelogs&$select=typename,performanceexecutionduration,messagename,messageblock,createdon,operationtype,primaryentity&$filter=${encodeURIComponent(
        `createdon ge ${cutoff7d}`
      )}&$orderby=${encodeURIComponent('createdon desc')}&$top=5000`
      const mailboxUrl = `/api/power-platform/dataverse/query?instanceUrl=${encodeURIComponent(instanceUrl)}&entitySet=mailboxes&$select=name,emailaddress,incomingemaildeliverymethod,outgoingemaildeliverymethod,lastsyncerror,statuscode,statecode,modifiedon&$top=5000`
      const flowCountUrl = `/api/power-platform/dataverse/flowlogs?instanceUrl=${encodeURIComponent(dataverseOrgUrl)}&countOnly=1&startDate=${encodeURIComponent(
        cutoff30d
      )}&endDate=${encodeURIComponent(nowIso)}`
      const flowListUrl = `/api/power-platform/dataverse/flowlogs?instanceUrl=${encodeURIComponent(dataverseOrgUrl)}&$top=250&startDate=${encodeURIComponent(
        cutoff30d
      )}&endDate=${encodeURIComponent(nowIso)}`

      try {
        const failures = new Set<string>()
        const soft = <T,>(label: string, request: Promise<T>, fallback: T): Promise<T> =>
          request.catch(() => {
            failures.add(label)
            return fallback
          })
        const [usersData, userRolesData, teamsData, workflowsData, jobsData, pluginData, mailboxData, flowCountData, flowListData, tablesData] = await Promise.all([
          needsUsers ? soft('Active users', fetchJson<DataverseQueryResponse>(usersUrl), { value: [] }) : Promise.resolve(null),
          needsSecurityRoles ? soft('User security roles', fetchJson<DataverseQueryResponse>(userRolesUrl), { value: [] }) : Promise.resolve(null),
          needsTeams ? soft('Teams', fetchJson<DataverseQueryResponse>(teamsUrl), { value: [] }) : Promise.resolve(null),
          needsWorkflows ? soft('Workflows', fetchJson<DataverseQueryResponse>(workflowsUrl), { value: [] }) : Promise.resolve(null),
          needsJobs ? soft('System jobs', fetchJson<DataverseQueryResponse>(jobsUrl), { value: [] }) : Promise.resolve(null),
          needsPlugins ? soft('Plug-in traces', fetchJson<DataverseQueryResponse>(pluginUrl), { value: [] }) : Promise.resolve(null),
          needsMailboxes ? soft('Mailboxes', fetchJson<DataverseQueryResponse>(mailboxUrl), { value: [] }) : Promise.resolve(null),
          needsFlowLogs ? soft('Flow run count', fetchJson<FlowLogsResponse>(flowCountUrl), { count: 0 }) : Promise.resolve(null),
          needsFlowLogs ? soft('Flow run logs', fetchJson<FlowLogsResponse>(flowListUrl), { value: [] }) : Promise.resolve(null),
          needsTableMetadata
            ? soft('Table metadata', fetchAllDataverseTables(instanceUrl, 5000, () => failures.add('Table metadata')), [])
            : Promise.resolve(null),
        ])

        // A newer environment or tab selection owns the state now; drop this stale response.
        if (isCancelled?.()) return
        setEnvironmentWarnings([...failures])

        const users = Array.isArray(usersData?.value) ? usersData.value : []
        const userRoles = Array.isArray(userRolesData?.value) ? userRolesData.value : []
        const teams = Array.isArray(teamsData?.value) ? teamsData.value : []
        const workflows = Array.isArray(workflowsData?.value) ? workflowsData.value : []
        const jobs = Array.isArray(jobsData?.value) ? jobsData.value : []
        const plugins = Array.isArray(pluginData?.value) ? pluginData.value : []
        const mailboxes = Array.isArray(mailboxData?.value) ? mailboxData.value : []
        const flowLogs = Array.isArray(flowListData?.value) ? flowListData.value : []
        const tables = Array.isArray(tablesData) ? tablesData : []

        if (needsUsers) {
          setUserRows(users)
          const sortedUsers = users
            .map((u) => ({
              name: textOrDefault(u.fullname, 'Unknown user'),
              modifiedOn: textOrDefault(u.modifiedon, ''),
            }))
            .sort((a, b) => b.modifiedOn.localeCompare(a.modifiedOn))
            .slice(0, 8)
          setTopUsers(sortedUsers)
          setEnvTotals((prev) => ({ ...prev, activeUsers: users.length }))
        }

        if (needsSecurityRoles) {
          setUserRoleRows(userRoles)
        }

        if (needsTeams) {
          setEnvTotals((prev) => ({ ...prev, teams: teams.length }))
        }

        if (needsWorkflows) {
          setWorkflowRows(workflows)
          setEnvTotals((prev) => ({ ...prev, workflows: workflows.length }))
        }

        if (needsTableMetadata) {
          setTableDefinitions(tables)
        }

        if (needsJobs) {
          setJobRows(jobs)
          const now = new Date()
          const timelineMap = new Map<string, OpsPoint>()
          for (let i = 23; i >= 0; i -= 1) {
            const date = new Date(now.getTime() - i * 60 * 60 * 1000)
            const key = date.toISOString().slice(0, 13)
            timelineMap.set(key, {
              hour: `${String(date.getHours()).padStart(2, '0')}:00`,
              creates: 0,
              reads: 0,
              updates: 0,
              deletes: 0,
            })
          }

          const stateCounter = new Map<string, number>()
          const operationCounter = new Map<string, number>()
          let failedJobs = 0

          for (const job of jobs) {
            const createdOn = typeof job.createdon === 'string' ? job.createdon : null
            const name = textOrDefault(job.name, 'operation')
            const operationType = textOrDefault(job.operationtype, 'Unknown')
            const statusCode = numberOrZero(job.statuscode)
            const stateCode = numberOrZero(job.statecode)

            if (statusCode >= 30 || stateCode === 3) failedJobs += 1

            const stateName =
              stateCode === 0 ? 'Ready' : stateCode === 1 ? 'Suspended' : stateCode === 2 ? 'Locked' : stateCode === 3 ? 'Completed' : 'Other'
            stateCounter.set(stateName, (stateCounter.get(stateName) ?? 0) + 1)
            operationCounter.set(operationType, (operationCounter.get(operationType) ?? 0) + 1)

            if (!createdOn) continue
            const slot = createdOn.slice(0, 13)
            const timeline = timelineMap.get(slot)
            if (!timeline) continue
            const bucket = classifyOperation(name)
            timeline[bucket] += 1
          }

          setJobsByState([...stateCounter.entries()].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value))
          setJobsByOperation(
            [...operationCounter.entries()]
              .map(([operation, value]) => ({ operation, value }))
              .sort((a, b) => b.value - a.value)
              .slice(0, 10)
          )
          setOpsTimeline([...timelineMap.values()])
          setEnvTotals((prev) => ({ ...prev, jobs24h: jobs.length, failedJobs24h: failedJobs }))
        }

        if (needsPlugins) {
          setPluginRows(plugins)
          const pluginMap = new Map<string, { executions: number; failures: number; durationSum: number; lastSeen: string }>()
          const apiMap = new Map<string, { calls: number; failures: number; lastSeen: string }>()

          for (const row of plugins) {
            const pluginName = textOrDefault(row.typename, 'Unknown plugin')
            const apiName = textOrDefault(row.messagename, textOrDefault(row.operationtype, 'Unknown API'))
            const duration = numberOrZero(row.performanceexecutionduration)
            const messageBlock = textOrDefault(row.messageblock, '')
            const createdOn = textOrDefault(row.createdon, '')
            const failed = /exception|error|failed/i.test(messageBlock)

            const p = pluginMap.get(pluginName) ?? { executions: 0, failures: 0, durationSum: 0, lastSeen: '' }
            p.executions += 1
            p.failures += failed ? 1 : 0
            p.durationSum += duration
            if (createdOn > p.lastSeen) p.lastSeen = createdOn
            pluginMap.set(pluginName, p)

            const a = apiMap.get(apiName) ?? { calls: 0, failures: 0, lastSeen: '' }
            a.calls += 1
            a.failures += failed ? 1 : 0
            if (createdOn > a.lastSeen) a.lastSeen = createdOn
            apiMap.set(apiName, a)
          }

          setPluginSummary(
            [...pluginMap.entries()]
              .map(([plugin, v]) => ({
                plugin,
                executions: v.executions,
                failures: v.failures,
                avgDurationMs: v.executions > 0 ? Math.round(v.durationSum / v.executions) : 0,
                lastSeen: v.lastSeen,
              }))
              .sort((a, b) => b.executions - a.executions)
              .slice(0, 20)
          )

          setApiSummary(
            [...apiMap.entries()]
              .map(([api, v]) => ({ api, calls: v.calls, failures: v.failures, lastSeen: v.lastSeen }))
              .sort((a, b) => b.calls - a.calls)
              .slice(0, 20)
          )
          setEnvTotals((prev) => ({ ...prev, plugins7d: plugins.length, apiCalls7d: plugins.length }))
        }

        if (needsMailboxes) {
          setMailboxRows(mailboxes)
          const mailboxStateMap = new Map<string, number>()
          for (const mailbox of mailboxes) {
            const state = numberOrZero(mailbox.statecode)
            const status = numberOrZero(mailbox.statuscode)
            const key = state === 0 ? `Active (${status})` : `Inactive (${status})`
            mailboxStateMap.set(key, (mailboxStateMap.get(key) ?? 0) + 1)
          }

          setMailboxSummary(
            [...mailboxStateMap.entries()]
              .map(([status, value]) => ({ status, value }))
              .sort((a, b) => b.value - a.value)
          )
          setEnvTotals((prev) => ({ ...prev, mailboxes: mailboxes.length }))
        }

        if (needsFlowLogs) {
          const flowFailures = flowLogs.filter((row) => {
            const status = textOrDefault(row.status, '').toLowerCase()
            return status.includes('fail')
          }).length

          const topWorkflowMap = new Map<string, number>()
          for (const row of flowLogs) {
            const wf = textOrDefault(row.workflowname, '')
            if (wf) topWorkflowMap.set(wf, (topWorkflowMap.get(wf) ?? 0) + 1)
          }
          const topWorkflow = [...topWorkflowMap.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '-'

          setFlowLogsTelemetry({
            runs30d: numberOrZero(flowCountData?.count ?? flowLogs.length),
            failed30d: flowFailures,
            topWorkflow,
          })
        }
      } finally {
        if (!isCancelled?.()) setEnvironmentLoading(false)
      }
    },
    [fetchAllDataverseTables, fetchJson]
  )

  useEffect(() => {
    let cancelled = false

    const run = async () => {
      setLoading(true)
      setError(null)
      try {
        await Promise.all([loadHomeSharedAnalytics(), loadResourceSharedAnalytics()])
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load analytics')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void run()
    return () => {
      cancelled = true
    }
  }, [loadHomeSharedAnalytics, loadResourceSharedAnalytics])

  useEffect(() => {
    let cancelled = false
    if (!selectedEnvironment) return

    const run = async () => {
      try {
        await loadEnvironmentAnalytics(selectedEnvironment, activeTab, () => cancelled)
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load environment analytics')
        }
      }
    }

    void run()
    return () => {
      cancelled = true
    }
  }, [selectedEnvironment, activeTab, loadEnvironmentAnalytics])

  useEffect(() => {
    if (typeof window === 'undefined') return

    const media = window.matchMedia('(max-width: 640px)')
    const apply = () => setIsCompactMobile(media.matches)
    apply()

    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [])

  const resourceBars = useMemo(() => {
    const rows = Array.isArray(resourceSummary?.data) ? resourceSummary?.data : []
    const colorByType = new Map<string, string>()
    let nextColorIndex = 0

    return rows.slice(0, 10).map((row) => {
      const rawType = String(row.type || 'unknown')
      const typeKey = rawType.split('/').pop()?.toLowerCase() || rawType.toLowerCase()
      if (!colorByType.has(typeKey)) {
        colorByType.set(typeKey, resourceTypeColors[nextColorIndex % resourceTypeColors.length])
        nextColorIndex += 1
      }

      return {
        type: rawType,
        typeKey,
        typeLabel: formatResourceTypeLabel(rawType),
        location: String(row.location || 'global'),
        locationLabel: textOrDefault(row.location, 'Global'),
        resourceCount: numberOrZero(row.resourceCount),
        fill: colorByType.get(typeKey) || resourceTypeColors[0],
      }
    })
  }, [resourceSummary])

  const resourceTypeLegend = useMemo(() => {
    const seen = new Set<string>()
    return resourceBars
      .filter((bar) => {
        if (seen.has(bar.typeKey)) return false
        seen.add(bar.typeKey)
        return true
      })
      .map((bar) => ({ key: bar.typeKey, label: bar.typeLabel, color: bar.fill }))
  }, [resourceBars])

  const recentRows = useMemo(() => {
    const rows = Array.isArray(recentResources?.data) ? recentResources?.data : []
    return rows.slice(0, 8).map((row) => ({
      name: textOrDefault(row.displayName || row.name, 'Unnamed'),
      type: formatResourceTypeSuffix(row.type),
      createdDate: textOrDefault(row.createdDate || row.createdAt, '-'),
      owner: isSystemOwnerGuid(row.ownerGuid) ? 'SYSTEM' : textOrDefault(row.ownerName, '-'),
    }))
  }, [recentResources])

  const activeUsersByBusinessUnit = useMemo<ActiveUsersByBusinessUnitPoint[]>(() => {
    const map = new Map<string, number>()
    for (const user of userRows) {
      const key =
        textOrDefault(user['_businessunitid_value@OData.Community.Display.V1.FormattedValue'], '') ||
        textOrDefault(user._businessunitid_value, 'Unknown business unit')
      map.set(key, (map.get(key) ?? 0) + 1)
    }
    return [...map.entries()]
      .map(([businessUnit, users]) => ({ businessUnit, users }))
      .sort((a, b) => b.users - a.users)
      .slice(0, 12)
  }, [userRows])

  const activeUsersByAccessMode = useMemo<ActiveUsersByAccessModePoint[]>(() => {
    const map = new Map<string, number>()
    for (const user of userRows) {
      const key = accessModeName(user.accessmode)
      map.set(key, (map.get(key) ?? 0) + 1)
    }
    return [...map.entries()].map(([accessMode, users]) => ({ accessMode, users })).sort((a, b) => b.users - a.users)
  }, [userRows])

  const activeUsersBySecurityRole = useMemo<ActiveUsersBySecurityRolePoint[]>(() => {
    const roleUsers = new Map<string, Set<string>>()

    userRoleRows.forEach((row, index) => {
      const userKey = textOrDefault(row.systemuserid, textOrDefault(row.fullname, `user-${index}`))
      const roles = Array.isArray(row.systemuserroles_association) ? row.systemuserroles_association : []

      if (roles.length === 0) {
        const emptyRoleUsers = roleUsers.get('No security role assigned') ?? new Set<string>()
        emptyRoleUsers.add(userKey)
        roleUsers.set('No security role assigned', emptyRoleUsers)
        return
      }

      roles.forEach((role) => {
        const roleName = textOrDefault(role.name, 'Unknown security role')
        const usersForRole = roleUsers.get(roleName) ?? new Set<string>()
        usersForRole.add(userKey)
        roleUsers.set(roleName, usersForRole)
      })
    })

    return [...roleUsers.entries()]
      .map(([securityRole, users]) => ({ securityRole, users: users.size }))
      .sort((a, b) => b.users - a.users)
      .slice(0, 12)
  }, [userRoleRows])

  const entityUsage = useMemo<EntityUsagePoint[]>(() => {
    const tableByName = new Map<string, BasicObject>()
    for (const table of tableDefinitions) {
      const logicalName = textOrDefault(table.logicalName, '').toLowerCase()
      if (logicalName) tableByName.set(logicalName, table)
    }

    const grouped = new Map<string, EntityUsagePoint>()

    for (const row of pluginRows) {
      const logicalName = textOrDefault(row.primaryentity, '').toLowerCase()
      if (!logicalName || logicalName === '-') continue

      const table = tableByName.get(logicalName)
      const current = grouped.get(logicalName) ?? {
        entity: textOrDefault(table?.displayName, logicalName),
        logicalName,
        creates: 0,
        reads: 0,
        updates: 0,
        deletes: 0,
        total: 0,
        isCustom: logicalName.includes('_'),
      }

      const operation = classifyOperation(textOrDefault(row.messagename, textOrDefault(row.operationtype, '')))
      current[operation] += 1
      current.total += 1
      grouped.set(logicalName, current)
    }

    return [...grouped.values()].sort((a, b) => b.total - a.total).slice(0, 20)
  }, [pluginRows, tableDefinitions])

  const mostUsedCustomEntities = useMemo(() => entityUsage.filter((item) => item.isCustom).slice(0, 10), [entityUsage])
  const mostUsedOobEntities = useMemo(() => entityUsage.filter((item) => !item.isCustom).slice(0, 10), [entityUsage])

  const appTypeCounts = useMemo(
    () => [
      { name: 'Canvas apps', value: canvasApps.length },
      { name: 'Model-driven apps', value: modelDrivenApps.length },
      { name: 'Cloud flows', value: cloudFlows.length },
    ],
    [canvasApps.length, cloudFlows.length, modelDrivenApps.length]
  )

  const powerAppsByEnvironment = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of powerAppEnvironmentResources) {
      const envName = textOrDefault(row.environmentName, 'Unknown environment')
      map.set(envName, (map.get(envName) ?? 0) + 1)
    }
    return [...map.entries()]
      .map(([environmentName, resources]) => ({ environmentName, resources }))
      .sort((a, b) => b.resources - a.resources)
      .slice(0, 12)
  }, [powerAppEnvironmentResources])

  const workflowFailureHotspots = useMemo<FailedWorkflowPoint[]>(() => {
    const grouped = new Map<string, { total: number; failed: number }>()

    for (const row of jobRows) {
      const workflow = textOrDefault(row.name, 'Unknown workflow')
      const stateCode = numberOrZero(row.statecode)
      const statusCode = numberOrZero(row.statuscode)
      const failed = statusCode >= 30 || stateCode === 3

      const current = grouped.get(workflow) ?? { total: 0, failed: 0 }
      current.total += 1
      if (failed) current.failed += 1
      grouped.set(workflow, current)
    }

    return [...grouped.entries()]
      .map(([workflow, stats]) => ({
        workflow,
        total: stats.total,
        failed: stats.failed,
        failureRate: Number(toPercent(stats.failed, stats.total).toFixed(1)),
      }))
      .filter((item) => item.failed > 0)
      .sort((a, b) => (b.failed === a.failed ? b.failureRate - a.failureRate : b.failed - a.failed))
      .slice(0, 15)
  }, [jobRows])

  const selectedWorkflowFailureDetails = useMemo(() => {
    if (!selectedFailureWorkflow) return []

    return jobRows
      .filter((row) => {
        const workflowName = textOrDefault(row.name, 'Unknown workflow')
        const stateCode = numberOrZero(row.statecode)
        const statusCode = numberOrZero(row.statuscode)
        const failed = statusCode >= 30 || stateCode === 3
        return failed && workflowName === selectedFailureWorkflow
      })
      .map((row) => ({
        createdOn: textOrDefault(row.createdon, ''),
        operationType: textOrDefault(row.operationtype, '-'),
        stateCode: numberOrZero(row.statecode),
        statusCode: numberOrZero(row.statuscode),
        errorMessage: textOrDefault(row.message, 'No error message available.'),
      }))
      .sort((a, b) => b.createdOn.localeCompare(a.createdOn))
      .slice(0, 30)
  }, [jobRows, selectedFailureWorkflow])

  const jobReliabilityTrend = useMemo<JobReliabilityPoint[]>(() => {
    const now = new Date()
    const buckets = new Map<string, JobReliabilityPoint>()

    for (let i = 23; i >= 0; i -= 1) {
      const dt = new Date(now.getTime() - i * 60 * 60 * 1000)
      const hourKey = dt.toISOString().slice(0, 13)
      buckets.set(hourKey, {
        hour: `${String(dt.getHours()).padStart(2, '0')}:00`,
        total: 0,
        failed: 0,
        failureRate: 0,
      })
    }

    for (const row of jobRows) {
      const createdOn = textOrDefault(row.createdon, '')
      if (!createdOn) continue
      const hourKey = createdOn.slice(0, 13)
      const bucket = buckets.get(hourKey)
      if (!bucket) continue

      const stateCode = numberOrZero(row.statecode)
      const statusCode = numberOrZero(row.statuscode)
      const failed = statusCode >= 30 || stateCode === 3

      bucket.total += 1
      if (failed) bucket.failed += 1
    }

    return [...buckets.values()].map((item) => ({
      ...item,
      failureRate: Number(toPercent(item.failed, item.total).toFixed(1)),
    }))
  }, [jobRows])

  const ownerBreakdown = useMemo(() => {
    const byOwner = new Map<string, { ownerName: string; resourceCount: number }>()

    for (const row of resourcesByOwner) {
      const ownerGuid = textOrDefault(row.ownerGuid, '').toLowerCase()
      const fallbackOwnerName = textOrDefault(row.ownerName, 'Unknown owner')
      const ownerName =
        isSystemOwnerGuid(ownerGuid) || isSystemOwnerGuid(fallbackOwnerName)
          ? 'SYSTEM'
          : fallbackOwnerName

      const ownerKey = ownerName.trim().toLowerCase()
      const current = byOwner.get(ownerKey)
      if (current) {
        current.resourceCount += numberOrZero(row.resourceCount)
      } else {
        byOwner.set(ownerKey, {
          ownerName,
          resourceCount: numberOrZero(row.resourceCount),
        })
      }
    }

    return [...byOwner.values()].sort((a, b) => b.resourceCount - a.resourceCount)
  }, [resourcesByOwner])

  const topOwners = useMemo(() => {
    return ownerBreakdown.slice(0, 12)
  }, [ownerBreakdown])

  const ownershipRiskSummary = useMemo(() => {
    const total = ownerBreakdown.reduce((sum, row) => sum + row.resourceCount, 0)
    const systemOwned = ownerBreakdown
      .filter((row) => row.ownerName.trim().toUpperCase() === 'SYSTEM')
      .reduce((sum, row) => sum + row.resourceCount, 0)
    const unknownOwned = ownerBreakdown
      .filter((row) => /^(unknown owner|-|unknown)$/i.test(row.ownerName.trim()))
      .reduce((sum, row) => sum + row.resourceCount, 0)
    const topOwnerResources = ownerBreakdown[0]?.resourceCount ?? 0

    return {
      total,
      systemOwned,
      unknownOwned,
      topOwnerName: ownerBreakdown[0]?.ownerName ?? '-',
      topOwnerConcentrationPct: Number(toPercent(topOwnerResources, total).toFixed(1)),
      systemOwnedPct: Number(toPercent(systemOwned, total).toFixed(1)),
      unknownOwnedPct: Number(toPercent(unknownOwned, total).toFixed(1)),
    }
  }, [ownerBreakdown])

  const topWorkflowsByFailures = useMemo(() => {
    return workflowFailureHotspots
      .slice()
      .sort((a, b) => (b.failed === a.failed ? b.failureRate - a.failureRate : b.failed - a.failed))
      .slice(0, 10)
  }, [workflowFailureHotspots])

  const topPluginsByFailures = useMemo(() => {
    return pluginSummary
      .filter((row) => row.failures > 0)
      .slice()
      .sort((a, b) => (b.failures === a.failures ? b.executions - a.executions : b.failures - a.failures))
      .slice(0, 10)
  }, [pluginSummary])

  const topApiByFailures = useMemo(() => {
    return apiSummary
      .filter((row) => row.failures > 0)
      .slice()
      .sort((a, b) => (b.failures === a.failures ? b.calls - a.calls : b.failures - a.failures))
      .slice(0, 10)
  }, [apiSummary])

  const systemJobPassRate = useMemo(() => {
    const total = envTotals.jobs24h
    const failed = envTotals.failedJobs24h
    const passed = Math.max(0, total - failed)
    return Number(toPercent(passed, total).toFixed(1))
  }, [envTotals.failedJobs24h, envTotals.jobs24h])

  const pluginSuccessRate = useMemo(() => {
    const total = pluginSummary.reduce((sum, row) => sum + row.executions, 0)
    const failed = pluginSummary.reduce((sum, row) => sum + row.failures, 0)
    const passed = Math.max(0, total - failed)
    return Number(toPercent(passed, total).toFixed(1))
  }, [pluginSummary])

  const apiSuccessRate = useMemo(() => {
    const total = apiSummary.reduce((sum, row) => sum + row.calls, 0)
    const failed = apiSummary.reduce((sum, row) => sum + row.failures, 0)
    const passed = Math.max(0, total - failed)
    return Number(toPercent(passed, total).toFixed(1))
  }, [apiSummary])

  const environmentHealth = useMemo(() => {
    const totalJobs = envTotals.jobs24h
    const failedJobs = envTotals.failedJobs24h
    const jobFailureRate = toPercent(failedJobs, totalJobs)

    const pluginFailures = pluginRows.filter((row) => /exception|error|failed/i.test(textOrDefault(row.messageblock, ''))).length
    const pluginFailureRate = toPercent(pluginFailures, pluginRows.length)

    const mailboxIssueCount = mailboxRows.filter((row) => numberOrZero(row.statecode) !== 0 || numberOrZero(row.statuscode) > 0).length
    const mailboxIssueRate = toPercent(mailboxIssueCount, mailboxRows.length)

    const ownershipRiskRate = ownershipRiskSummary.systemOwnedPct + ownershipRiskSummary.unknownOwnedPct

    const weightedPenalty =
      jobFailureRate * 0.35 +
      pluginFailureRate * 0.25 +
      mailboxIssueRate * 0.2 +
      ownershipRiskRate * 0.2

    const score = Math.round(clamp(100 - weightedPenalty, 0, 100))

    const contributors: HealthContributorPoint[] = [
      {
        name: 'System Jobs',
        score: Number(jobFailureRate.toFixed(1)),
        detail: `${failedJobs}/${totalJobs || 0} failed in 24h`,
      },
      {
        name: 'Plug-ins',
        score: Number(pluginFailureRate.toFixed(1)),
        detail: `${pluginFailures}/${pluginRows.length || 0} failed in 7d`,
      },
      {
        name: 'Mailboxes',
        score: Number(mailboxIssueRate.toFixed(1)),
        detail: `${mailboxIssueCount}/${mailboxRows.length || 0} unhealthy`,
      },
      {
        name: 'Ownership Risk',
        score: Number(ownershipRiskRate.toFixed(1)),
        detail: `${ownershipRiskSummary.systemOwnedPct}% system + ${ownershipRiskSummary.unknownOwnedPct}% unknown`,
      },
    ]

    return { score, contributors }
  }, [envTotals.failedJobs24h, envTotals.jobs24h, mailboxRows, ownershipRiskSummary, pluginRows])

  const capAllocated =
    numberOrZero(capacity?.total?.database || capacity?.capacityType?.databaseCapacity?.allocated) +
    numberOrZero(capacity?.total?.file || capacity?.capacityType?.fileCapacity?.allocated) +
    numberOrZero(capacity?.total?.log || capacity?.capacityType?.logCapacity?.allocated)
  const capUsed =
    numberOrZero(capacity?.used?.database || capacity?.capacityType?.databaseCapacity?.consumed) +
    numberOrZero(capacity?.used?.file || capacity?.capacityType?.fileCapacity?.consumed) +
    numberOrZero(capacity?.used?.log || capacity?.capacityType?.logCapacity?.consumed)

  const selectedEnvironmentName = environments.find((env) => env.instanceUrl === selectedEnvironment)?.displayName
  const dataWarnings = [...homeWarnings, ...resourceWarnings, ...environmentWarnings]

  const resetEnvironmentView = useCallback(() => {
    setUserRows([])
    setUserRoleRows([])
    setTopUsers([])
    setWorkflowRows([])
    setJobRows([])
    setPluginRows([])
    setMailboxRows([])
    setTableDefinitions([])
    setOpsTimeline([])
    setJobsByState([])
    setJobsByOperation([])
    setPluginSummary([])
    setApiSummary([])
    setMailboxSummary([])
    setSelectedFailureWorkflow(null)
    setFlowLogsTelemetry({ runs30d: 0, failed30d: 0, topWorkflow: '-' })
    setEnvironmentWarnings([])
    // App, flow and model-driven app counts come from tenant-wide reports, not the selected environment.
    setEnvTotals((prev) => ({
      activeUsers: 0,
      teams: 0,
      workflows: 0,
      jobs24h: 0,
      failedJobs24h: 0,
      plugins7d: 0,
      apiCalls7d: 0,
      mailboxes: 0,
      powerApps: prev.powerApps,
      modelDrivenApps: prev.modelDrivenApps,
      cloudFlows: prev.cloudFlows,
    }))
  }, [])

  const reportDownloads = useMemo(
    () => [
      {
        key: 'active-users-by-business-unit',
        title: 'Active users by business unit',
        category: 'Active Users dashboard',
        rows: activeUsersByBusinessUnit.map((r) => ({ businessUnit: r.businessUnit, activeUsers: r.users })),
      },
      {
        key: 'active-users-by-access-mode',
        title: 'Active users by access mode',
        category: 'Active Users dashboard',
        rows: activeUsersByAccessMode.map((r) => ({ accessMode: r.accessMode, activeUsers: r.users })),
      },
      {
        key: 'active-users-by-security-role',
        title: 'Active users by security role',
        category: 'Active Users dashboard',
        rows: activeUsersBySecurityRole.map((r) => ({ securityRole: r.securityRole, activeUsers: r.users })),
      },
      {
        key: 'most-active-users',
        title: 'Most active users',
        category: 'Download reports',
        rows: topUsers.map((u) => ({ user: u.name, lastUpdated: formatIsoDate(u.modifiedOn) })),
      },
      {
        key: 'system-jobs-by-state',
        title: 'System jobs by state',
        category: 'System Jobs dashboard',
        rows: jobsByState.map((j) => ({ state: j.name, jobs: j.value })),
      },
      {
        key: 'system-jobs-by-operation-type',
        title: 'System jobs by operation type',
        category: 'System Jobs dashboard',
        rows: jobsByOperation.map((j) => ({ operationType: j.operation, jobs: j.value })),
      },
      {
        key: 'system-job-pass-rate',
        title: 'System jobs pass rate',
        category: 'System Jobs dashboard',
        rows: [
          {
            totalJobs24h: envTotals.jobs24h,
            failedJobs24h: envTotals.failedJobs24h,
            passRatePercent: systemJobPassRate,
          },
        ],
      },
      {
        key: 'top-workflows-by-failures',
        title: 'Top workflows by failures',
        category: 'System Jobs dashboard',
        rows: topWorkflowsByFailures.map((r) => ({
          workflow: r.workflow,
          failedJobs: r.failed,
          totalJobs: r.total,
          failureRatePercent: r.failureRate,
        })),
      },
      {
        key: 'most-active-workflows',
        title: 'Most active workflows (recently modified)',
        category: 'Download reports',
        rows: workflowRows
          .slice(0, 200)
          .map((w) => ({ workflowName: textOrDefault(w.name), modifiedOn: formatIsoDate(textOrDefault(w.modifiedon, '')) })),
      },
      {
        key: 'plugins-usage',
        title: 'Most active plug-ins',
        category: 'Plug-ins dashboard',
        rows: pluginSummary.map((p) => ({
          plugin: p.plugin,
          executions: p.executions,
          failures: p.failures,
          avgDurationMs: p.avgDurationMs,
          lastSeen: formatIsoDate(p.lastSeen),
        })),
      },
      {
        key: 'plugin-success-rate',
        title: 'Plug-in success rate',
        category: 'Plug-ins dashboard',
        rows: [
          {
            totalPluginExecutions: pluginSummary.reduce((sum, row) => sum + row.executions, 0),
            failedPluginExecutions: pluginSummary.reduce((sum, row) => sum + row.failures, 0),
            successRatePercent: pluginSuccessRate,
          },
        ],
      },
      {
        key: 'top-plugins-by-failures',
        title: 'Top plug-ins by failures',
        category: 'Plug-ins dashboard',
        rows: topPluginsByFailures.map((r) => ({
          plugin: r.plugin,
          failedExecutions: r.failures,
          totalExecutions: r.executions,
          failureRatePercent: Number(toPercent(r.failures, r.executions).toFixed(1)),
          avgDurationMs: r.avgDurationMs,
          lastSeen: formatIsoDate(r.lastSeen),
        })),
      },
      {
        key: 'api-calls-most-used',
        title: 'Most used API calls',
        category: 'API calls dashboard',
        rows: apiSummary.map((a) => ({ api: a.api, totalCalls: a.calls, failedCalls: a.failures, lastSeen: formatIsoDate(a.lastSeen) })),
      },
      {
        key: 'api-success-rate',
        title: 'API success rate',
        category: 'API calls dashboard',
        rows: [
          {
            totalApiCalls: apiSummary.reduce((sum, row) => sum + row.calls, 0),
            failedApiCalls: apiSummary.reduce((sum, row) => sum + row.failures, 0),
            successRatePercent: apiSuccessRate,
          },
        ],
      },
      {
        key: 'most-used-custom-entities',
        title: 'Most used custom entities',
        category: 'Active Users dashboard',
        rows: mostUsedCustomEntities.map((r) => ({
          entity: r.entity,
          logicalName: r.logicalName,
          totalOperations: r.total,
          creates: r.creates,
          reads: r.reads,
          updates: r.updates,
          deletes: r.deletes,
        })),
      },
      {
        key: 'most-used-oob-entities',
        title: 'Most used OOB entities',
        category: 'Active Users dashboard',
        rows: mostUsedOobEntities.map((r) => ({
          entity: r.entity,
          logicalName: r.logicalName,
          totalOperations: r.total,
          creates: r.creates,
          reads: r.reads,
          updates: r.updates,
          deletes: r.deletes,
        })),
      },
      {
        key: 'top-api-by-failures',
        title: 'Top API by failures',
        category: 'API calls dashboard',
        rows: topApiByFailures.map((r) => ({
          api: r.api,
          failedCalls: r.failures,
          totalCalls: r.calls,
          failureRatePercent: Number(toPercent(r.failures, r.calls).toFixed(1)),
          lastSeen: formatIsoDate(r.lastSeen),
        })),
      },
      {
        key: 'mailbox-usage',
        title: 'Mailbox usage summary',
        category: 'Mailbox Usage dashboard',
        rows: mailboxSummary.map((m) => ({ mailboxState: m.status, count: m.value })),
      },
      {
        key: 'mailbox-detail',
        title: 'Mailbox usage detail',
        category: 'Mailbox Usage dashboard',
        rows: mailboxRows.slice(0, 1000).map((m) => ({
          name: textOrDefault(m.name),
          emailAddress: textOrDefault(m.emailaddress),
          incomingMethod: numberOrZero(m.incomingemaildeliverymethod),
          outgoingMethod: numberOrZero(m.outgoingemaildeliverymethod),
          statusCode: numberOrZero(m.statuscode),
          stateCode: numberOrZero(m.statecode),
          modifiedOn: formatIsoDate(textOrDefault(m.modifiedon, '')),
        })),
      },
      {
        key: 'powerapps-inventory-summary',
        title: 'Power Apps inventory summary',
        category: 'Power Apps analytics',
        rows: appTypeCounts.map((r) => ({ artifactType: r.name, count: r.value })),
      },
      {
        key: 'powerapps-top-owners',
        title: 'Resources by owner',
        category: 'Power Apps analytics',
        rows: topOwners.map((r) => ({ owner: r.ownerName, resourceCount: r.resourceCount })),
      },
      {
        key: 'powerapps-by-environment',
        title: 'Resources by environment',
        category: 'Power Apps analytics',
        rows: powerAppsByEnvironment.map((r) => ({ environment: r.environmentName, resources: r.resources })),
      },
      {
        key: 'workflow-failure-hotspots-24h',
        title: 'Workflow failure hotspots (24h)',
        category: 'Insights',
        rows: workflowFailureHotspots.map((r) => ({
          workflow: r.workflow,
          totalJobs: r.total,
          failedJobs: r.failed,
          failureRatePercent: r.failureRate,
        })),
      },
      {
        key: 'system-job-reliability-trend-24h',
        title: 'System job reliability trend (24h)',
        category: 'Insights',
        rows: jobReliabilityTrend.map((r) => ({
          hour: r.hour,
          totalJobs: r.total,
          failedJobs: r.failed,
          failureRatePercent: r.failureRate,
        })),
      },
      {
        key: 'ownership-risk-summary',
        title: 'Ownership risk summary',
        category: 'Insights',
        rows: [
          {
            totalResources: ownershipRiskSummary.total,
            systemOwnedResources: ownershipRiskSummary.systemOwned,
            unknownOwnedResources: ownershipRiskSummary.unknownOwned,
            systemOwnedPercent: ownershipRiskSummary.systemOwnedPct,
            unknownOwnedPercent: ownershipRiskSummary.unknownOwnedPct,
            topOwner: ownershipRiskSummary.topOwnerName,
            topOwnerConcentrationPercent: ownershipRiskSummary.topOwnerConcentrationPct,
            healthScore: environmentHealth.score,
          },
        ],
      },
      {
        key: 'flow-run-telemetry-30d',
        title: 'Flow run telemetry (30d)',
        category: 'Power Apps telemetry',
        rows: [
          {
            runs30d: flowLogsTelemetry.runs30d,
            failedRuns30d: flowLogsTelemetry.failed30d,
            topWorkflow: flowLogsTelemetry.topWorkflow,
          },
        ],
      },
    ],
    [
      activeUsersByAccessMode,
      activeUsersByBusinessUnit,
      activeUsersBySecurityRole,
      apiSummary,
      apiSuccessRate,
      appTypeCounts,
      flowLogsTelemetry,
      jobsByOperation,
      jobsByState,
      mailboxRows,
      mailboxSummary,
      environmentHealth.score,
      envTotals.failedJobs24h,
      envTotals.jobs24h,
      jobReliabilityTrend,
      mostUsedCustomEntities,
      mostUsedOobEntities,
      powerAppsByEnvironment,
      pluginSuccessRate,
      pluginSummary,
      ownershipRiskSummary,
      topApiByFailures,
      topOwners,
      topPluginsByFailures,
      topUsers,
      topWorkflowsByFailures,
      workflowFailureHotspots,
      workflowRows,
      systemJobPassRate,
    ]
  )

  const tabs: Array<{ id: AnalyticsTab; label: string }> = [
    { id: 'overview', label: 'Home' },
    { id: 'insights', label: 'Insights' },
    { id: 'powerApps', label: 'Resources' },
    { id: 'activeUsers', label: 'Active Users' },
    { id: 'systemJobs', label: 'System jobs' },
    { id: 'plugins', label: 'Plug-ins' },
    { id: 'apiCalls', label: 'API Calls' },
    { id: 'mailbox', label: 'Mailbox usage' },
    { id: 'downloadReports', label: 'Download Reports' },
  ]

  const summaryCards = [
    { label: 'Active users', value: envTotals.activeUsers },
    { label: 'Teams', value: envTotals.teams },
    { label: 'Workflows', value: envTotals.workflows },
    { label: 'System jobs (24h)', value: envTotals.jobs24h },
    { label: 'Failed jobs (24h)', value: envTotals.failedJobs24h },
    { label: 'Plug-in traces (7d)', value: envTotals.plugins7d },
    { label: 'API calls (7d)', value: envTotals.apiCalls7d },
    { label: 'Mailboxes', value: envTotals.mailboxes },
    { label: 'Canvas apps', value: envTotals.powerApps },
    { label: 'Model-driven apps', value: envTotals.modelDrivenApps },
    { label: 'Flow runs (30d)', value: flowLogsTelemetry.runs30d },
  ]

  return (
    <div className="min-h-screen portal-surface p-4 md:p-6">
      <PageHeader
        eyebrow="Power Platform"
        title="Dataverse analytics"
        description="Usage, system job, plug-in, API and resource analytics for a Dataverse environment."
        icon={ChartBarIcon}
        accent="cyan"
        scope={selectedEnvironmentName}
        actions={
          <div className="flex items-center gap-3">
            <label className="text-sm text-(--portal-standard-muted)" htmlFor="environment-select">
              Environment
            </label>
            <select
              id="environment-select"
              value={selectedEnvironment}
              onChange={(e) => {
                setEnvironmentLoading(true)
                resetEnvironmentView()
                setSelectedEnvironment(e.target.value)
              }}
              className="portal-pill rounded-lg border px-3 py-2 text-sm"
            >
              {environments.length === 0 && <option value="">No Dataverse environments detected</option>}
              {environments.map((env) => (
                <option key={env.id} value={env.instanceUrl}>
                  {env.displayName}
                </option>
              ))}
            </select>
            {environmentLoading && (
              <span role="status" className="text-xs text-(--portal-standard-muted)">
                Loading environment…
              </span>
            )}
          </div>
        }
      />

      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-(--portal-standard-danger-text)/40 bg-(--portal-standard-danger-bg) px-4 py-3 text-sm text-(--portal-standard-danger-text)">{error}</div>
      )}

      {dataWarnings.length > 0 && (
        <div role="status" className="mb-4 rounded-xl border border-(--portal-standard-warning-text)/40 bg-(--portal-standard-warning-bg) px-4 py-3 text-sm text-(--portal-standard-warning-text)">
          <p className="font-medium">Some data could not be loaded</p>
          <p className="mt-1 text-xs">
            {dataWarnings.join(', ')}. Totals and charts that depend on these sources show 0 or are
            incomplete. Reload the page or switch tabs to try again.
          </p>
        </div>
      )}

      <AnalyticsTabs tabs={tabs} activeTab={activeTab} onChange={(tabId) => setActiveTab(tabId as AnalyticsTab)} />

      <AnalyticsKpiGrid cards={summaryCards} loading={loading} environmentLoading={environmentLoading} />

      {activeTab === 'overview' && (
        <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Total Operations (Last 24 Hours)</h2>
            {isCompactMobile && (
              <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-(--portal-standard-text)">
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-(--portal-standard-action)" />Creates</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-slate-500" />Reads</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-green-500" />Updates</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-orange-500" />Deletes</span>
              </div>
            )}
            <div className="h-72">
              {environmentLoading ? (
                <div className="h-full animate-pulse rounded-xl border border-(--portal-standard-border) bg-(--portal-standard-border)/30" />
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={opsTimeline} margin={{ top: 8, right: 8, left: 0, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#64748b44" />
                    <XAxis dataKey="hour" tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} tickMargin={8} />
                    <YAxis tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} width={36} />
                    <Tooltip contentStyle={chartTooltipStyle} />
                    {!isCompactMobile && <Legend wrapperStyle={chartLegendStyle} />}
                    <Line type="monotone" dataKey="creates" name="Creates" stroke="#3b82f6" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="reads" name="Reads" stroke="#64748b" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="updates" name="Updates" stroke="#22c55e" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="deletes" name="Deletes" stroke="#f97316" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              )}
            </div>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Top resource types by location</h2>
            <div className="h-72">
              {loading ? (
                <div className="h-full animate-pulse rounded-xl border border-(--portal-standard-border) bg-(--portal-standard-border)/30" />
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={resourceBars} margin={{ top: 8, right: 8, left: 0, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#64748b44" />
                    <XAxis dataKey="locationLabel" tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} tickMargin={8} />
                    <YAxis tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} width={36} />
                    <Tooltip contentStyle={chartTooltipStyle} />
                    <Bar dataKey="resourceCount" name="Resources" radius={[8, 8, 0, 0]}>
                      {resourceBars.map((entry, idx) => (
                        <Cell key={`${entry.typeKey}-${entry.location}-${idx}`} fill={entry.fill} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-xs text-(--portal-standard-muted)">
              {resourceTypeLegend.map((item) => (
                <span key={item.key} className="inline-flex items-center gap-2">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: item.color }} />
                  {item.label}
                </span>
              ))}
            </div>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Capacity snapshot (GB)</h2>
            <div className="grid grid-cols-2 gap-4">
              <div className="rounded-xl border border-(--portal-standard-border)/40 bg-(--portal-standard-border)/60 p-4">
                <p className="text-xs text-(--portal-standard-muted)">Allocated</p>
                <p className="mt-1 text-2xl font-bold text-(--portal-standard-text)">{capAllocated.toFixed(1)}</p>
              </div>
              <div className="rounded-xl border border-(--portal-standard-border)/40 bg-(--portal-standard-border)/60 p-4">
                <p className="text-xs text-(--portal-standard-muted)">Used</p>
                <p className="mt-1 text-2xl font-bold text-(--portal-standard-text)">{capUsed.toFixed(1)}</p>
              </div>
            </div>
            <div className="mt-4 h-3 w-full overflow-hidden rounded-full bg-(--portal-standard-border)/60">
              <div
                className="h-full rounded-full bg-portal-accent-cyan-chart"
                style={{ width: `${capAllocated > 0 ? Math.min(100, (capUsed / capAllocated) * 100) : 0}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-(--portal-standard-muted)">Cross-tenant governance reports detected: {crossTenantReports.length}</p>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-3 text-lg font-semibold text-(--portal-standard-text)">Recently created resources</h2>
            <DataTable
              caption="Recently created resources"
              columns={RECENT_RESOURCE_COLUMNS}
              rows={recentRows}
              getRowKey={(row) => `${row.name}-${row.createdDate}`}
              emptyMessage="No recent resource analytics available."
            />
          </section>
        </div>
      )}

      {activeTab === 'powerApps' && (
        <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Inventory by artifact type</h2>
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={appTypeCounts} margin={{ top: 8, right: 8, left: 0, bottom: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#64748b44" />
                  <XAxis dataKey="name" tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} tickMargin={8} />
                  <YAxis tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} width={36} />
                  <Tooltip contentStyle={chartTooltipStyle} />
                  <Bar dataKey="value" name="Artifacts" fill="#0ea5e9" radius={[8, 8, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Desktop Flow Run Telemetry (Last 30 Days)</h2>
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-xl border border-(--portal-standard-border)/40 bg-(--portal-standard-border)/60 p-3">
                <p className="text-xs text-(--portal-standard-muted)">Runs</p>
                <p className="mt-1 text-xl font-bold text-(--portal-standard-text)">{flowLogsTelemetry.runs30d}</p>
              </div>
              <div className="rounded-xl border border-(--portal-standard-border)/40 bg-(--portal-standard-border)/60 p-3">
                <p className="text-xs text-(--portal-standard-muted)">Failures</p>
                <p className="mt-1 text-xl font-bold text-(--portal-standard-danger-text)">{flowLogsTelemetry.failed30d}</p>
              </div>
              <div className="rounded-xl border border-(--portal-standard-border)/40 bg-(--portal-standard-border)/60 p-3">
                <p className="text-xs text-(--portal-standard-muted)">Top workflow</p>
                <p className="mt-1 truncate text-sm font-semibold text-(--portal-standard-text)">{flowLogsTelemetry.topWorkflow}</p>
              </div>
            </div>
            <p className="mt-3 text-xs text-(--portal-standard-muted)">Source: Dataverse `flowlogs` telemetry table filtered by date range.</p>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Top resource owners</h2>
            <div className="h-80">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topOwners} margin={{ top: 8, right: 8, left: 0, bottom: 32 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#64748b44" />
                  <XAxis dataKey="ownerName" tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} tickMargin={8} interval={0} angle={-20} textAnchor="end" height={64} />
                  <YAxis tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} width={36} />
                  <Tooltip contentStyle={chartTooltipStyle} />
                  <Bar dataKey="resourceCount" name="Resources" fill="#22c55e" radius={[8, 8, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-3 text-lg font-semibold text-(--portal-standard-text)">Resources by environment</h2>
            <DataTable
              caption="Resources by environment"
              columns={ENVIRONMENT_RESOURCE_COLUMNS}
              rows={powerAppsByEnvironment}
              getRowKey={(row) => row.environmentName}
              emptyMessage="No Power Apps inventory data available."
            />
          </section>
        </div>
      )}

      {activeTab === 'insights' && (
        <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Environment health score</h2>
            <div className="rounded-xl border border-(--portal-standard-border)/40 bg-(--portal-standard-border)/60 p-4">
              <p className="text-xs text-(--portal-standard-muted)">Composite score (100 is healthiest)</p>
              <p className="mt-2 text-4xl font-bold text-(--portal-standard-text)">{environmentHealth.score}</p>
              <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-(--portal-standard-border)/60">
                <div
                  className="h-full rounded-full bg-portal-accent-cyan-chart"
                  style={{ width: `${environmentHealth.score}%` }}
                />
              </div>
            </div>
            <div className="mt-4 space-y-2 text-sm">
              {environmentHealth.contributors.map((item) => (
                <div key={item.name} className="flex items-start justify-between gap-3 rounded-lg border border-(--portal-standard-border)/30 px-3 py-2">
                  <div>
                    <p className="font-medium text-(--portal-standard-text)">{item.name}</p>
                    <p className="text-xs text-(--portal-standard-muted)">{item.detail}</p>
                  </div>
                  <p className="text-sm font-semibold text-(--portal-standard-danger-text)">{item.score}%</p>
                </div>
              ))}
            </div>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Ownership risk summary</h2>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <div className="rounded-xl border border-(--portal-standard-border)/40 bg-(--portal-standard-border)/60 p-3">
                <p className="text-xs text-(--portal-standard-muted)">Total resources</p>
                <p className="mt-1 text-xl font-bold text-(--portal-standard-text)">{ownershipRiskSummary.total}</p>
              </div>
              <div className="rounded-xl border border-(--portal-standard-border)/40 bg-(--portal-standard-border)/60 p-3">
                <p className="text-xs text-(--portal-standard-muted)">System-owned</p>
                <p className="mt-1 text-xl font-bold text-(--portal-standard-warning-text)">{ownershipRiskSummary.systemOwnedPct}%</p>
              </div>
              <div className="rounded-xl border border-(--portal-standard-border)/40 bg-(--portal-standard-border)/60 p-3">
                <p className="text-xs text-(--portal-standard-muted)">Unknown-owned</p>
                <p className="mt-1 text-xl font-bold text-(--portal-standard-danger-text)">{ownershipRiskSummary.unknownOwnedPct}%</p>
              </div>
              <div className="rounded-xl border border-(--portal-standard-border)/40 bg-(--portal-standard-border)/60 p-3">
                <p className="text-xs text-(--portal-standard-muted)">Top owner concentration</p>
                <p className="mt-1 text-xl font-bold text-(--portal-standard-text)">{ownershipRiskSummary.topOwnerConcentrationPct}%</p>
              </div>
            </div>
            <p className="mt-3 text-xs text-(--portal-standard-muted)">Top owner: {ownershipRiskSummary.topOwnerName}</p>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4 xl:col-span-2">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">System Job Reliability Trend (24h)</h2>
            <div className="h-80">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={jobReliabilityTrend} margin={{ top: 8, right: 8, left: 0, bottom: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#64748b44" />
                  <XAxis dataKey="hour" tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} tickMargin={8} />
                  <YAxis yAxisId="jobs" tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} width={36} />
                  <YAxis yAxisId="rate" orientation="right" tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} width={44} unit="%" />
                  <Tooltip contentStyle={chartTooltipStyle} />
                  {!isCompactMobile && <Legend wrapperStyle={chartLegendStyle} />}
                  <Line yAxisId="jobs" type="monotone" dataKey="total" name="Total jobs" stroke="#0ea5e9" strokeWidth={2} dot={false} />
                  <Line yAxisId="jobs" type="monotone" dataKey="failed" name="Failed jobs" stroke="#ef4444" strokeWidth={2} dot={false} />
                  <Line yAxisId="rate" type="monotone" dataKey="failureRate" name="Failure rate %" stroke="#f59e0b" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4 xl:col-span-2">
            <h2 className="mb-3 text-lg font-semibold text-(--portal-standard-text)">Workflow Failure Hotspots (24h)</h2>
            <DataTable
              caption="Workflow failure hotspots"
              columns={buildWorkflowFailureColumns(setSelectedFailureWorkflow)}
              rows={workflowFailureHotspots}
              getRowKey={(row) => row.workflow}
              emptyMessage="No failed workflows found in the current 24-hour job window."
            />

            {selectedFailureWorkflow && (
              <div className="mt-4 rounded-xl border border-(--portal-standard-border)/40 bg-(--portal-standard-border)/40 p-3">
                <div className="mb-2 flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-(--portal-standard-text)">
                    Failed Run Details: {selectedFailureWorkflow}
                  </h3>
                  <button
                    type="button"
                    onClick={() => setSelectedFailureWorkflow(null)}
                    className="rounded-md border border-(--portal-standard-border)/60 px-2 py-1 text-xs text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
                  >
                    Clear
                  </button>
                </div>

                <DataTable
                  caption="Failed run details"
                  columns={FAILURE_DETAIL_COLUMNS}
                  rows={selectedWorkflowFailureDetails}
                  getRowKey={(item, index) => `${item.createdOn}-${item.statusCode}-${index}`}
                  emptyMessage="No failed run details are available for this workflow in the current data window."
                />
              </div>
            )}
          </section>
        </div>
      )}

      {activeTab === 'activeUsers' && (
        <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Active users by business unit</h2>
            <div className="h-80 min-w-0">
              <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={260}>
                <BarChart data={activeUsersByBusinessUnit} margin={{ top: 8, right: 8, left: 0, bottom: 32 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#64748b44" />
                  <XAxis dataKey="businessUnit" tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} tickMargin={8} interval={0} angle={-20} textAnchor="end" height={64} />
                  <YAxis tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} width={36} />
                  <Tooltip contentStyle={chartTooltipStyle} />
                  <Bar dataKey="users" name="Users" fill="#0ea5e9" radius={[8, 8, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Active users by access mode</h2>
            <div className="h-80 min-w-0">
              <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={260}>
                <PieChart>
                  <Tooltip
                    contentStyle={chartTooltipStyle}
                    formatter={(value: number | string | undefined) => [`${numberOrZero(value)} users`, 'Users']}
                  />
                  {!isCompactMobile && <Legend wrapperStyle={chartLegendStyle} />}
                  <Pie
                    data={activeUsersByAccessMode}
                    dataKey="users"
                    nameKey="accessMode"
                    cx="50%"
                    cy="50%"
                    innerRadius={68}
                    outerRadius={104}
                    paddingAngle={2}
                    stroke="rgba(148, 163, 184, 0.35)"
                  >
                    {activeUsersByAccessMode.map((entry, index) => (
                      <Cell key={`${entry.accessMode}-${index}`} fill={donutColors[index % donutColors.length]} />
                    ))}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4 xl:col-span-2">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Active users by security role</h2>
            <div className="h-80 min-w-0">
              <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={260}>
                <BarChart data={activeUsersBySecurityRole} margin={{ top: 8, right: 8, left: 0, bottom: 32 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#64748b44" />
                  <XAxis dataKey="securityRole" tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} tickMargin={8} interval={0} angle={-20} textAnchor="end" height={64} />
                  <YAxis tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} width={36} />
                  <Tooltip contentStyle={chartTooltipStyle} />
                  <Bar dataKey="users" name="Users" fill="#22c55e" radius={[8, 8, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4 xl:col-span-2">
            <h2 className="mb-3 text-lg font-semibold text-(--portal-standard-text)">Recently modified active users</h2>
            <DataTable
              caption="Recently modified active users"
              columns={RECENT_USER_COLUMNS}
              rows={topUsers}
              getRowKey={(user) => `${user.name}-${user.modifiedOn}`}
              emptyMessage="No active-user report data available for this environment."
            />
          </section>
        </div>
      )}

      {activeTab === 'systemJobs' && (
        <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">System Job States (24h)</h2>
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={jobsByState} margin={{ top: 8, right: 8, left: 0, bottom: 20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#64748b44" />
                  <XAxis dataKey="name" tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} tickMargin={8} />
                  <YAxis tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} width={36} />
                  <Tooltip contentStyle={chartTooltipStyle} />
                  {!isCompactMobile && <Legend wrapperStyle={chartLegendStyle} />}
                  <Bar dataKey="value" name="Jobs" fill="#0ea5e9" radius={[8, 8, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">System Jobs by Operation Type (24h)</h2>
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={jobsByOperation} margin={{ top: 8, right: 8, left: 0, bottom: 32 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#64748b44" />
                  <XAxis dataKey="operation" tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} tickMargin={8} interval={0} angle={-20} textAnchor="end" height={64} />
                  <YAxis tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} width={36} />
                  <Tooltip contentStyle={chartTooltipStyle} />
                  {!isCompactMobile && <Legend wrapperStyle={chartLegendStyle} />}
                  <Bar dataKey="value" name="Jobs" fill="#6366f1" radius={[8, 8, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4 xl:col-span-2">
            <h2 className="mb-3 text-lg font-semibold text-(--portal-standard-text)">Recent system jobs</h2>
            <DataTable
              caption="Recent system jobs"
              columns={SYSTEM_JOB_COLUMNS}
              rows={jobRows.slice(0, 40)}
              loadedCount={jobRows.length}
              getRowKey={(job, idx) => `${textOrDefault(job.name)}-${idx}`}
              emptyMessage="No recent system jobs available for this environment."
            />
          </section>
        </div>
      )}

      {activeTab === 'plugins' && (
        <div className="mt-4 grid grid-cols-1 gap-4">
          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Top Plug-ins (Last 7 Days)</h2>
            <DataTable
              caption="Top plug-ins"
              columns={PLUGIN_SUMMARY_COLUMNS}
              rows={pluginSummary}
              getRowKey={(p) => p.plugin}
              emptyMessage="No plug-in trace data returned for this environment."
            />
          </section>
        </div>
      )}

      {activeTab === 'apiCalls' && (
        <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">API Calls Statistics (Last 7 Days)</h2>
            <DataTable
              caption="API calls statistics"
              columns={API_SUMMARY_COLUMNS}
              rows={apiSummary}
              getRowKey={(a) => a.api}
              emptyMessage="No API statistics available from current telemetry tables."
            />
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-3 text-lg font-semibold text-(--portal-standard-text)">Most used custom entities</h2>
            <DataTable
              caption="Most used custom entities"
              columns={CUSTOM_ENTITY_COLUMNS}
              rows={mostUsedCustomEntities}
              getRowKey={(entity) => entity.logicalName}
              emptyMessage="No custom-entity usage available from current telemetry tables."
            />
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4 xl:col-span-2">
            <h2 className="mb-3 text-lg font-semibold text-(--portal-standard-text)">Most used Out-of-Box entities</h2>
            <DataTable
              caption="Most used out-of-box entities"
              columns={OOB_ENTITY_COLUMNS}
              rows={mostUsedOobEntities}
              getRowKey={(entity) => entity.logicalName}
              emptyMessage="No out-of-box entity usage available from current telemetry tables."
            />
          </section>
        </div>
      )}

      {activeTab === 'mailbox' && (
        <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Mailbox status summary</h2>
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={mailboxSummary} margin={{ top: 8, right: 8, left: 0, bottom: 30 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#64748b44" />
                  <XAxis dataKey="status" tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} tickMargin={8} interval={0} angle={-20} textAnchor="end" height={64} />
                  <YAxis tick={chartAxisStyle} axisLine={{ stroke: '#64748b66' }} width={36} />
                  <Tooltip contentStyle={chartTooltipStyle} />
                  {!isCompactMobile && <Legend wrapperStyle={chartLegendStyle} />}
                  <Bar dataKey="value" name="Mailboxes" fill="#f59e0b" radius={[8, 8, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="portal-card rounded-2xl border p-3 md:p-4">
            <h2 className="mb-3 text-lg font-semibold text-(--portal-standard-text)">Mailbox Usage Detail</h2>
            <DataTable
              caption="Mailbox usage detail"
              columns={MAILBOX_COLUMNS}
              rows={mailboxRows.slice(0, 30)}
              loadedCount={mailboxRows.length}
              getRowKey={(m, idx) => `${textOrDefault(m.name)}-${idx}`}
              emptyMessage="No mailbox rows available for this environment."
            />
          </section>
        </div>
      )}

      {activeTab === 'downloadReports' && (
        <section className="mt-4 portal-card rounded-2xl border p-3 md:p-4">
          <h2 className="mb-2 text-lg font-semibold text-(--portal-standard-text)">Download Reports</h2>
          <p className="mb-4 text-sm text-(--portal-standard-muted)">
            These exports map to the Dataverse analytics report families documented by Microsoft, using the data available through accessible APIs in this tenant.
          </p>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {reportDownloads.map((report) => (
              <article key={report.key} className="rounded-xl border border-(--portal-standard-border)/40 bg-(--portal-standard-border)/40 p-3">
                <p className="text-xs text-(--portal-standard-muted)">{report.category}</p>
                <h3 className="mt-1 text-sm font-semibold text-(--portal-standard-text)">{report.title}</h3>
                <p className="mt-1 text-xs text-(--portal-standard-muted)">Rows: {report.rows.length}</p>
                <button
                  type="button"
                  disabled={report.rows.length === 0}
                  onClick={() => downloadCsv(`${report.key}.csv`, report.rows)}
                  className="mt-3 rounded-lg bg-portal-accent-cyan-solid px-3 py-1.5 text-xs font-medium text-white hover:bg-portal-accent-cyan-solid-hover disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Download CSV
                </button>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
