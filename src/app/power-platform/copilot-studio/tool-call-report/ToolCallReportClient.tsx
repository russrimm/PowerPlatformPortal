'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  AreaChart, Area,
  BarChart, Bar,
  PieChart, Pie, Cell,
  XAxis, YAxis, Tooltip,
  ResponsiveContainer, CartesianGrid, Legend,
} from 'recharts'
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  MagnifyingGlassIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline'
import { formatAbsoluteDateTime } from '@/lib/time'
import { buildCsv } from '@/lib/dataverse/auditExport'
import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
// ─── Theme constants (matched to the sibling Copilot Studio dashboard) ────────

const CHART_COLORS = ['#0078d4', '#107c10', '#8764b8', '#0ea5e9', '#f97316', '#e11d48', '#84cc16', '#f59e0b']

const TOOLTIP_STYLE = {
  contentStyle: {
    backgroundColor: '#0f172a',
    border: '1px solid #334155',
    borderRadius: '8px',
    color: '#f1f5f9',
    fontSize: 12,
  },
  labelStyle: { color: '#94a3b8', marginBottom: 4 },
  itemStyle: { color: '#e2e8f0' },
  cursor: { fill: 'rgba(255,255,255,0.04)' },
}

const DAY_OPTIONS = [
  { label: '24 hours', value: 1 },
  { label: '7 days', value: 7 },
  { label: '14 days', value: 14 },
  { label: '30 days', value: 30 },
  { label: '90 days', value: 90 },
]

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** Parallel per-agent App Insights lookups during resource discovery. */
const DISCOVERY_CONCURRENCY = 6

// ─── Types ────────────────────────────────────────────────────────────────────

interface ReportParams {
  appId: string
  days: number
  includeTestData: boolean
  agentFilter: string
  toolFilter: string
}

interface TelemetryResource {
  appId: string
  resourceName: string
  environmentId: string
  environmentName: string
  /** Agents in this environment that point at the same App Insights resource. */
  agentNames: string[]
}

interface ReportPayload {
  summary: Record<string, unknown> | null
  daily: Record<string, unknown>[]
  agentTool: Record<string, unknown>[]
  toolLeaderboard: Record<string, unknown>[]
  agentLeaderboard: Record<string, unknown>[]
  heatmap: Record<string, unknown>[]
  toolTypes: Record<string, unknown>[]
  recent: Record<string, unknown>[]
  presence: Record<string, unknown>[]
  agentOptions: string[]
  toolOptions: string[]
  /** Ranked sets that hit their row limit; rows beyond it were not returned. */
  truncated?: Partial<Record<'agentTool' | 'toolLeaderboard' | 'agentLeaderboard' | 'recent' | 'agentOptions' | 'toolOptions', boolean>>
  partialAccess?: { deniedTables: string[] }
}

const TRUNCATION_LABELS = {
  agentTool: 'the agent and tool table',
  toolLeaderboard: 'the tool ranking',
  agentLeaderboard: 'the agent ranking',
  recent: 'the recent calls list',
  agentOptions: 'the agent filter list',
  toolOptions: 'the tool filter list',
} as const

// ─── Coercion helpers (Azure Monitor returns loosely typed cells) ─────────────

function num(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function str(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value)
}

function formatInt(value: number): string {
  return Math.round(value).toLocaleString()
}

function formatMs(value: number): string {
  if (value <= 0) return '—'
  if (value < 1000) return `${Math.round(value)} ms`
  return `${(value / 1000).toFixed(2)} s`
}

function formatDateTime(value: unknown): string {
  const raw = str(value)
  return formatAbsoluteDateTime(raw)
}

/** `workiqsharepoint:mcp_SharePointRemoteServer` reads better split on the colon. */
function toolDisplayName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return '(unnamed tool)'
  return trimmed.replace(/^shared_/i, '')
}

function downloadCsv(filename: string, header: string[], rows: unknown[][]) {
  const blob = new Blob([buildCsv(header, rows.map((row) => row.map(str)))], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

// ─── Presentational pieces ───────────────────────────────────────────────────

function KpiCard({ label, value, hint, tone }: {
  label: string
  value: string
  hint?: string
  tone?: 'default' | 'warn' | 'good'
}) {
  const toneClass =
    tone === 'warn' ? 'text-(--portal-standard-warning-text)'
      : tone === 'good' ? 'text-(--portal-standard-success-text)'
        : 'text-(--portal-standard-text)'
  return (
    <div className="portal-card p-4">
      <p className="text-xs uppercase tracking-wide text-(--portal-standard-muted)">{label}</p>
      <p className={`mt-1 text-2xl font-bold ${toneClass}`}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-(--portal-standard-muted)">{hint}</p>}
    </div>
  )
}

function SectionCard({ title, description, action, children }: {
  title: string
  description?: string
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="portal-card p-4 sm:p-5">
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-(--portal-standard-text)">{title}</h2>
          {description && (
            <p className="mt-0.5 text-xs text-(--portal-standard-muted)">{description}</p>
          )}
        </div>
        {action}
      </div>
      {children}
    </div>
  )
}

function isToolCallOk(row: Record<string, unknown>): boolean {
  return row.success === true || str(row.success).toLowerCase() === 'true'
}

const RECENT_CALL_COLUMNS: DataTableColumn<Record<string, unknown>>[] = [
  {
    key: 'time',
    header: 'Time',
    sortable: true,
    sortValue: (row) => str(row.timestamp),
    className: 'whitespace-nowrap text-xs',
    cell: (row) => formatDateTime(row.timestamp),
  },
  {
    key: 'agent',
    header: 'Agent',
    sortable: true,
    sortValue: (row) => str(row.agentName),
    className: 'max-w-[180px]',
    cell: (row) => <span className="block truncate" title={str(row.agentName)}>{str(row.agentName)}</span>,
  },
  {
    key: 'tool',
    header: 'Tool / connector',
    sortable: true,
    sortValue: (row) => toolDisplayName(str(row.toolName)),
    className: 'max-w-[260px]',
    cell: (row) => <span className="block truncate" title={str(row.toolName)}>{toolDisplayName(str(row.toolName))}</span>,
  },
  {
    key: 'result',
    header: 'Result',
    sortable: true,
    sortValue: (row) => (isToolCallOk(row) ? 'OK' : (str(row.errorType) || str(row.resultCode) || 'Error')),
    cell: (row) => {
      const ok = isToolCallOk(row)
      return (
        <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
          ok
            ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
            : 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)'
        }`}>
          {ok ? 'OK' : (str(row.errorType) || str(row.resultCode) || 'Error')}
        </span>
      )
    },
  },
  {
    key: 'duration',
    header: 'Duration',
    numeric: true,
    sortable: true,
    sortValue: (row) => num(row.durationMs),
    className: 'text-xs',
    cell: (row) => formatMs(num(row.durationMs)),
  },
  {
    key: 'channel',
    header: 'Channel',
    sortable: true,
    sortValue: (row) => str(row.channel),
    className: 'whitespace-nowrap text-xs',
    cell: (row) => str(row.channel) || '—',
  },
]

/** Hour-of-day x day-of-week grid answering "when do tools actually get called". */
function CallHeatmap({ rows }: { rows: Record<string, unknown>[] }) {
  const { grid, max } = useMemo(() => {
    const g: number[][] = Array.from({ length: 7 }, () => Array<number>(24).fill(0))
    let m = 0
    for (const row of rows) {
      const day = num(row.dayOfWeek)
      const hour = num(row.hour)
      const calls = num(row.calls)
      if (day >= 0 && day < 7 && hour >= 0 && hour < 24) {
        g[day][hour] += calls
        if (g[day][hour] > m) m = g[day][hour]
      }
    }
    return { grid: g, max: m }
  }, [rows])

  if (max === 0) {
    return <p className="py-6 text-center text-sm text-(--portal-standard-muted)">No calls in this window.</p>
  }

  return (
    <div>
      <div className="overflow-x-auto">
        <div className="min-w-[620px]" role="img" aria-label={`Heatmap of tool calls by day of week and hour of day. Peak ${formatInt(max)} calls per hour.`}>
          <div className="flex">
            <div className="w-10 shrink-0" />
            <div className="flex flex-1 gap-[2px]">
              {Array.from({ length: 24 }, (_, hour) => (
                <div key={hour} className="flex-1 text-center text-[9px] text-(--portal-standard-muted)">
                  {hour % 3 === 0 ? hour : ''}
                </div>
              ))}
            </div>
          </div>
          {grid.map((hours, dayIndex) => (
            <div key={dayIndex} className="mt-[2px] flex items-center">
              <div className="w-10 shrink-0 pr-2 text-right text-[10px] text-(--portal-standard-muted)">
                {DAY_NAMES[dayIndex]}
              </div>
              <div className="flex flex-1 gap-[2px]">
                {hours.map((calls, hour) => (
                  <div
                    key={hour}
                    title={`${DAY_NAMES[dayIndex]} ${String(hour).padStart(2, '0')}:00 — ${formatInt(calls)} call${calls === 1 ? '' : 's'}`}
                    className="h-4 flex-1 rounded-sm"
                    style={{
                      background: calls === 0
                        ? 'rgba(148,163,184,0.14)'
                        : `rgba(14,165,233,${0.18 + 0.82 * (calls / max)})`,
                    }}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2 text-[11px] text-(--portal-standard-muted)">
        <span>Low</span>
        <div className="flex gap-[2px]">
          {[0.18, 0.38, 0.58, 0.78, 1].map((t) => (
            <div key={t} className="h-3 w-6 rounded-sm" style={{ background: `rgba(14,165,233,${t})` }} />
          ))}
        </div>
        <span>High</span>
        <span className="ml-3">Peak: {formatInt(max)} calls/hour</span>
        <span className="ml-auto">Times shown in your local time zone</span>
      </div>
    </div>
  )
}

// ─── Main component ──────────────────────────────────────────────────────────

export default function ToolCallReportClient() {
  const [resources, setResources] = useState<TelemetryResource[]>([])
  const [resourcesLoading, setResourcesLoading] = useState(true)
  const [resourcesError, setResourcesError] = useState<string | null>(null)
  const [appId, setAppId] = useState('')

  const [days, setDays] = useState(30)
  const [includeTestData, setIncludeTestData] = useState(false)
  const [agentFilter, setAgentFilter] = useState<string>('')
  const [toolFilter, setToolFilter] = useState<string>('')
  const [search, setSearch] = useState('')

  const [data, setData] = useState<ReportPayload | null>(null)
  const [lastRunParams, setLastRunParams] = useState<ReportParams | null>(null)
  const [discovery, setDiscovery] = useState<{ checked: number; total: number; failed: number } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [permissionError, setPermissionError] = useState(false)
  const reportRequestGeneration = useRef(0)
  const reportAbortController = useRef<AbortController | null>(null)

  const cancelReportRequest = useCallback(() => {
    reportRequestGeneration.current += 1
    reportAbortController.current?.abort()
    reportAbortController.current = null
  }, [])

  useEffect(() => () => cancelReportRequest(), [cancelReportRequest])

  // ── Discover App Insights resources that Copilot Studio agents export to ──
  // Each agent needs its own lookup, so large tenants can take a while. Lookups
  // run with bounded concurrency and publish progress plus every resource found
  // so far, so the picker becomes usable before discovery finishes.
  useEffect(() => {
    let cancelled = false

    async function loadResources() {
      setResourcesLoading(true)
      setResourcesError(null)
      setDiscovery(null)
      try {
        const res = await fetch('/api/power-platform/copilot-studio/agents')
        const payload = await res.json() as {
          agents?: Array<{ botid: string; name: string; environmentId: string; environmentDisplayName?: string }>
          error?: string
        }
        if (!res.ok || payload.error) throw new Error(payload.error ?? `HTTP ${res.status}`)

        const agents = payload.agents ?? []
        if (cancelled) return
        setDiscovery({ checked: 0, total: agents.length, failed: 0 })

        // Environment-level export writes every agent in an environment into one
        // resource, so collapse to unique App Insights resources rather than
        // listing the same resource once per agent.
        const byAppId = new Map<string, TelemetryResource>()
        let checked = 0
        let failed = 0
        const publish = () => {
          if (cancelled) return
          const list = [...byAppId.values()]
            .map((r) => ({ ...r, agentNames: [...r.agentNames] }))
            .sort((a, b) => a.environmentName.localeCompare(b.environmentName))
          setResources(list)
          setDiscovery({ checked, total: agents.length, failed })
          if (list.length > 0) setAppId((current) => current || list[0].appId)
        }

        let next = 0
        const worker = async () => {
          while (!cancelled && next < agents.length) {
            const agent = agents[next++]
            try {
              const url = `/api/power-platform/copilot-studio/agents/${encodeURIComponent(agent.botid)}/appinsights?environmentId=${encodeURIComponent(agent.environmentId)}`
              const response = await fetch(url)
              const body = await response.json() as {
                config?: { appInsightsConnectionString?: string }
                resource?: { name: string; appId: string } | null
              }
              if (!response.ok) failed += 1
              const id = body.resource?.appId
              if (response.ok && body.config?.appInsightsConnectionString?.trim() && id && body.resource) {
                const existing = byAppId.get(id)
                if (existing) {
                  if (!existing.agentNames.includes(agent.name)) existing.agentNames.push(agent.name)
                } else {
                  byAppId.set(id, {
                    appId: id,
                    resourceName: body.resource.name,
                    environmentId: agent.environmentId,
                    environmentName: agent.environmentDisplayName ?? agent.environmentId,
                    agentNames: [agent.name],
                  })
                }
              }
            } catch {
              failed += 1
            } finally {
              checked += 1
              publish()
            }
          }
        }
        await Promise.all(Array.from({ length: Math.min(DISCOVERY_CONCURRENCY, agents.length) }, worker))

        if (cancelled) return
        publish()
        if (byAppId.size === 0) {
          setResourcesError(
            failed > 0
              ? `No Application Insights resource could be resolved. ${failed} of ${agents.length} agent lookup${agents.length === 1 ? '' : 's'} failed; refresh the page to retry.`
              : 'No accessible Copilot Studio agent has a resolvable Application Insights resource. Configure telemetry export first.',
          )
        }
      } catch (e) {
        if (!cancelled) setResourcesError(e instanceof Error ? e.message : String(e))
      } finally {
        if (!cancelled) setResourcesLoading(false)
      }
    }

    void loadResources()
    return () => { cancelled = true }
  }, [])

  const currentParams = useMemo<ReportParams | null>(
    () => (appId ? { appId, days, includeTestData, agentFilter, toolFilter } : null),
    [appId, days, includeTestData, agentFilter, toolFilter],
  )
  const resultsStale = Boolean(
    data && lastRunParams && currentParams && JSON.stringify(lastRunParams) !== JSON.stringify(currentParams),
  )

  // ── Load the report (only when the user asks; Log Analytics queries over
  // long windows are slow, and running one per control change wasted minutes) ──
  const loadReport = useCallback(async () => {
    if (!currentParams) return
    const requestGeneration = reportRequestGeneration.current + 1
    reportRequestGeneration.current = requestGeneration
    reportAbortController.current?.abort()
    const controller = new AbortController()
    reportAbortController.current = controller
    const isLatestRequest = () => reportRequestGeneration.current === requestGeneration && !controller.signal.aborted
    setLoading(true)
    setError(null)
    setPermissionError(false)
    try {
      const res = await fetch('/api/power-platform/copilot-studio/tool-call-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: currentParams.appId,
          days: currentParams.days,
          includeTestData: currentParams.includeTestData,
          agents: currentParams.agentFilter ? [currentParams.agentFilter] : [],
          tools: currentParams.toolFilter ? [currentParams.toolFilter] : [],
        }),
        signal: controller.signal,
      })
      const payload = await res.json() as Partial<ReportPayload> & { error?: unknown; permissionError?: boolean }
      if (!isLatestRequest()) return
      if (!res.ok) {
        if (payload?.permissionError) setPermissionError(true)
        const message = typeof payload.error === 'string' && payload.error ? payload.error : `HTTP ${res.status}`
        throw new Error(message)
      }
      setData(payload as ReportPayload)
      setLastRunParams(currentParams)
    } catch (e) {
      if (!isLatestRequest()) return
      setData(null)
      setLastRunParams(null)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (reportRequestGeneration.current === requestGeneration) {
        reportAbortController.current = null
        setLoading(false)
      }
    }
  }, [currentParams])

  // ── Derived view state ──
  const summary = data?.summary ?? null

  const spanCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const row of data?.presence ?? []) map.set(str(row.name), num(row.spans))
    return map
  }, [data])

  const telemetryConfigured = (data?.presence?.length ?? 0) > 0
  const executeToolSpans = spanCounts.get('ExecuteTool') ?? 0
  const truncatedSets = (Object.keys(TRUNCATION_LABELS) as Array<keyof typeof TRUNCATION_LABELS>)
    .filter((key) => data?.truncated?.[key])
    .map((key) => TRUNCATION_LABELS[key])

  const dailySeries = useMemo(
    () => (data?.daily ?? []).map((row) => ({
      day: str(row.day),
      Succeeded: num(row.succeeded),
      Failed: num(row.failed),
    })),
    [data],
  )

  const toolTypeSeries = useMemo(
    () => (data?.toolTypes ?? []).map((row) => ({
      name: str(row.toolType) || '(unspecified)',
      value: num(row.calls),
    })),
    [data],
  )

  const topToolsSeries = useMemo(
    () => (data?.toolLeaderboard ?? []).slice(0, 12).map((row) => ({
      name: toolDisplayName(str(row.toolName)),
      Calls: num(row.calls),
    })),
    [data],
  )

  const filteredMatrix = useMemo(() => {
    const rows = data?.agentTool ?? []
    const q = search.trim().toLowerCase()
    if (!q) return rows
    return rows.filter((row) =>
      str(row.agentName).toLowerCase().includes(q) ||
      str(row.toolName).toLowerCase().includes(q) ||
      str(row.toolType).toLowerCase().includes(q),
    )
  }, [data, search])

  /** Group the flat agent x tool rows so each agent renders once. */
  const groupedMatrix = useMemo(() => {
    const groups = new Map<string, { agentName: string; rows: Record<string, unknown>[]; calls: number }>()
    for (const row of filteredMatrix) {
      const key = str(row.agentName)
      const group = groups.get(key)
      if (group) {
        group.rows.push(row)
        group.calls += num(row.calls)
      } else {
        groups.set(key, { agentName: key, rows: [row], calls: num(row.calls) })
      }
    }
    return [...groups.values()].sort((a, b) => b.calls - a.calls)
  }, [filteredMatrix])

  const selectedResource = resources.find((r) => r.appId === appId) ?? null

  function exportMatrix() {
    downloadCsv(
      'copilot-studio-tool-call-report.csv',
      ['Agent', 'Tool', 'ToolType', 'Calls', 'Failed', 'FailureRatePct', 'Conversations', 'P95DurationMs', 'FirstCall', 'LastCall'],
      filteredMatrix.map((row) => [
        str(row.agentName), str(row.toolName), str(row.toolType),
        num(row.calls), num(row.failed), num(row.failureRatePct),
        num(row.conversations), num(row.p95DurationMs),
        str(row.firstCall), str(row.lastCall),
      ]),
    )
  }

  function exportRecent() {
    downloadCsv(
      'copilot-studio-recent-tool-calls.csv',
      ['Timestamp', 'Agent', 'Tool', 'ToolType', 'Success', 'ResultCode', 'ErrorType', 'DurationMs', 'Channel', 'Model', 'ConversationId'],
      (data?.recent ?? []).map((row) => [
        str(row.timestamp), str(row.agentName), str(row.toolName), str(row.toolType),
        str(row.success), str(row.resultCode), str(row.errorType), num(row.durationMs),
        str(row.channel), str(row.requestModel), str(row.conversationId),
      ]),
    )
  }

  // ── Render ──
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Copilot Studio"
        title="Tool & Connector Call Report"
        icon={WrenchScrewdriverIcon}
        accent="teal"
        description={
          <>
            Which connectors and tools each Copilot Studio agent actually invoked, and when — from{' '}
            <code className="rounded bg-(--portal-standard-surface) px-1 py-0.5 text-xs">ExecuteTool</code> spans in
            environment-level agent telemetry. This telemetry is a Microsoft preview feature that requires a managed
            environment.
          </>
        }
        scope={selectedResource ? `${selectedResource.environmentName} · ${selectedResource.resourceName}` : undefined}
        actions={
          <button
            type="button"
            onClick={() => void loadReport()}
            disabled={!appId || loading}
            className="portal-btn portal-btn-primary inline-flex items-center gap-1.5"
          >
            <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
            {loading ? 'Running…' : data ? 'Run again' : 'Run report'}
          </button>
        }
      />

      {/* Controls */}
      <div className="portal-card space-y-3 p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
          <div className="flex-1">
            <label htmlFor="tcr-resource" className="mb-1 block text-xs font-medium text-(--portal-standard-text)">
              Application Insights resource
            </label>
            {resourcesLoading && resources.length === 0 ? (
              <div
                className="flex h-9 w-full items-center gap-2 rounded-lg border border-dashed border-(--portal-standard-border) px-3 text-sm text-(--portal-standard-muted)"
              >
                <ArrowPathIcon className="h-4 w-4 shrink-0 animate-spin text-(--portal-standard-info-text)" aria-hidden="true" />
                <span className="truncate">
                  {discovery
                    ? `Finding resources… checked ${formatInt(discovery.checked)} of ${formatInt(discovery.total)} agents`
                    : 'Listing Copilot Studio agents…'}
                </span>
              </div>
            ) : (
              <select
                id="tcr-resource"
                value={appId}
                onChange={(e) => {
                  // Filter options and results belong to the previous resource.
                  cancelReportRequest()
                  setLoading(false)
                  setAppId(e.target.value)
                  setAgentFilter('')
                  setToolFilter('')
                  setData(null)
                  setLastRunParams(null)
                  setError(null)
                  setPermissionError(false)
                }}
                className="w-full rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
              >
                {resources.length === 0 && <option value="">— None available —</option>}
                {resources.map((r) => (
                  <option key={r.appId} value={r.appId}>
                    {r.environmentName} · {r.resourceName}
                  </option>
                ))}
              </select>
            )}
            <p role="status" aria-live="polite" className="mt-1 text-xs text-(--portal-standard-muted)">
              {resourcesLoading && discovery && discovery.total > 0
                ? `Checking agent telemetry settings: ${formatInt(discovery.checked)} of ${formatInt(discovery.total)} agents${resources.length > 0 ? ` · ${resources.length} resource${resources.length === 1 ? '' : 's'} found so far` : ''}`
                : !resourcesLoading && discovery && discovery.failed > 0 && resources.length > 0
                  ? `${formatInt(discovery.failed)} agent lookup${discovery.failed === 1 ? '' : 's'} failed; the list may be incomplete.`
                  : ''}
            </p>
          </div>

          <div>
            <label htmlFor="tcr-days" className="mb-1 block text-xs font-medium text-(--portal-standard-text)">
              Time range
            </label>
            <select
              id="tcr-days"
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            >
              {DAY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>

          <div>
            <label htmlFor="tcr-agent" className="mb-1 block text-xs font-medium text-(--portal-standard-text)">
              Agent
            </label>
            <select
              id="tcr-agent"
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
              className="max-w-[220px] rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            >
              <option value="">All agents</option>
              {(data?.agentOptions ?? []).map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </div>

          <div>
            <label htmlFor="tcr-tool" className="mb-1 block text-xs font-medium text-(--portal-standard-text)">
              Tool / connector
            </label>
            <select
              id="tcr-tool"
              value={toolFilter}
              onChange={(e) => setToolFilter(e.target.value)}
              className="max-w-[220px] rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            >
              <option value="">All tools</option>
              {(data?.toolOptions ?? []).map((t) => <option key={t} value={t}>{toolDisplayName(t)}</option>)}
            </select>
          </div>

          <label className="flex items-center gap-2 pb-2 text-sm text-(--portal-standard-text)">
            <input
              type="checkbox"
              checked={includeTestData}
              onChange={(e) => setIncludeTestData(e.target.checked)}
              className="h-4 w-4 rounded border-(--portal-standard-border) text-(--portal-standard-info-text) focus:ring-(--portal-standard-focus)"
            />
            Include test pane
          </label>
        </div>

        {selectedResource && (
          <p className="text-xs text-(--portal-standard-muted)">
            {selectedResource.agentNames.length} agent{selectedResource.agentNames.length === 1 ? '' : 's'} in{' '}
            <span className="font-medium">{selectedResource.environmentName}</span> export to this resource.
          </p>
        )}
      </div>

      {/* Resource discovery problem */}
      {resourcesError && (
        <div className="portal-card border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) p-4">
          <div className="flex gap-2">
            <ExclamationTriangleIcon className="h-5 w-5 shrink-0 text-(--portal-standard-warning-text)" />
            <div>
              <p className="text-sm font-medium text-(--portal-standard-warning-text)">
                No telemetry resource available
              </p>
              <p className="mt-1 text-xs text-(--portal-standard-warning-text)">{resourcesError}</p>
            </div>
          </div>
        </div>
      )}

      {/* Not run yet: queries run on demand, not on page load. */}
      {!data && !loading && !error && appId && (
        <div className="portal-card p-6 text-center">
          <InformationCircleIcon className="mx-auto mb-2 h-7 w-7 text-(--portal-standard-info-text)" aria-hidden="true" />
          <p className="text-sm font-medium text-(--portal-standard-text)">Ready to run</p>
          <p className="mx-auto mt-1 max-w-xl text-xs text-(--portal-standard-muted)">
            Choose the resource, time range, and filters, then select <span className="font-medium">Run report</span>.
            Longer time ranges take longer to query.
          </p>
        </div>
      )}

      {resultsStale && !loading && (
        <div role="status" className="portal-card flex flex-wrap items-center justify-between gap-2 border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) p-3 text-xs text-(--portal-standard-warning-text)">
          <span>The settings changed since this report ran. The results below still reflect the previous settings.</span>
          <button
            type="button"
            onClick={() => void loadReport()}
            className="rounded-md border border-(--portal-standard-warning-text) px-2 py-1 font-medium hover:bg-(--portal-standard-warning-bg)"
          >
            Run with new settings
          </button>
        </div>
      )}

      {/* Query error */}
      {error && (
        <div role="alert" className="portal-card border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-4">
          <div className="flex gap-2">
            <ExclamationTriangleIcon className="h-5 w-5 shrink-0 text-(--portal-standard-danger-text)" />
            <div>
              <p className="text-sm font-medium text-(--portal-standard-danger-text)">
                {permissionError ? 'Insufficient Application Insights permissions' : 'Could not build the report'}
              </p>
              <p className="mt-1 text-xs text-(--portal-standard-danger-text)">{error}</p>
            </div>
          </div>
        </div>
      )}

      {/* Partial access */}
      {data?.partialAccess && (
        <div className="portal-card border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) p-3 text-xs text-(--portal-standard-warning-text)">
          Some tables were not readable and their rows were dropped silently by Azure Monitor:{' '}
          {data.partialAccess.deniedTables.join(', ')}
        </div>
      )}

      {/* Result-size limits */}
      {!loading && !error && truncatedSets.length > 0 && (
        <div role="status" className="portal-severity-surface portal-severity-warning p-3 text-xs">
          Showing partial results: {truncatedSets.join(', ')} reached the row limit, so lower-ranked rows are not
          included. Totals above are unaffected. Narrow the time range or pick one agent or tool to see the rest.
        </div>
      )}

      {loading && (
        <div role="status" className="portal-card p-8 text-center">
          <ArrowPathIcon aria-hidden="true" className="mx-auto mb-3 h-8 w-8 animate-spin motion-reduce:animate-none text-(--portal-standard-info-text)" />
          <p className="text-sm text-(--portal-standard-muted)">Querying ExecuteTool spans…</p>
        </div>
      )}

      {/* An empty query cannot establish export configuration or permissions. */}
      {!loading && !error && data && !telemetryConfigured && (
        <div role="status" className="portal-card p-8 text-center">
          <InformationCircleIcon className="mx-auto mb-3 h-8 w-8 text-(--portal-standard-info-text)" />
          <p className="text-sm font-medium text-(--portal-standard-text)">
            No environment-level agent spans found
          </p>
          <p className="mx-auto mt-2 max-w-2xl text-xs text-(--portal-standard-muted)">
            This report reads <code>InvokeAgent</code>, <code>ExecuteTool</code>, and <code>OutputMessages</code> spans
            from the Application Insights <code>dependencies</code> table, including GenAI entries identified by
            their operation fields rather than their span names. These are produced when
            environment-level telemetry export is enabled on a managed environment. Agent-level telemetry alone writes
            to <code>customEvents</code> and does not carry tool or connector identity.
          </p>
          <p className="mx-auto mt-2 max-w-2xl text-xs text-(--portal-standard-muted)">
            No matching spans were returned for this resource and time range. Check the selected resource,
            recent agent activity, and export configuration. An empty result alone does not prove a permission
            problem; if telemetry is expected, check the resource Logs view with the same signed-in account
            and review the workspace access control mode and table permissions.
          </p>
          <a
            href="https://learn.microsoft.com/microsoft-copilot-studio/advanced-environment-level-agent-telemetry"
            target="_blank"
            rel="noopener noreferrer"
            className="mt-3 inline-flex items-center gap-1 text-sm text-(--portal-standard-info-text) hover:underline"
          >
            How to enable environment-level telemetry
            <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
          </a>
        </div>
      )}

      {!loading && !error && data && telemetryConfigured && executeToolSpans === 0 && (
        <div className="portal-card p-8 text-center">
          <InformationCircleIcon className="mx-auto mb-3 h-8 w-8 text-(--portal-standard-info-text)" />
          <p className="text-sm font-medium text-(--portal-standard-text)">
            Telemetry is flowing, but no tool calls were recorded
          </p>
          <p className="mt-2 text-xs text-(--portal-standard-muted)">
            {formatInt(spanCounts.get('InvokeAgent') ?? 0)} agent invocations landed in this window, but no{' '}
            <code>ExecuteTool</code> spans. The agents ran without calling any connector, MCP server, or agent flow.
            {!lastRunParams?.includeTestData && ' Test pane traffic is excluded — enable it above if you are validating in the test pane.'}
          </p>
        </div>
      )}

      {/* Report body */}
      {!loading && !error && data && executeToolSpans > 0 && (
        <>
          {/* KPIs */}
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-6">
            <KpiCard label="Tool calls" value={formatInt(num(summary?.totalCalls))} hint={`over ${lastRunParams?.days ?? days}d`} />
            <KpiCard label="Distinct tools" value={formatInt(num(summary?.uniqueTools))} />
            <KpiCard label="Agents calling" value={formatInt(num(summary?.uniqueAgents))} />
            <KpiCard label="Conversations" value={formatInt(num(summary?.uniqueConversations))} />
            <KpiCard
              label="Failure rate"
              value={`${num(summary?.failureRatePct).toFixed(2)}%`}
              hint={`${formatInt(num(summary?.failedCalls))} failed`}
              tone={num(summary?.failureRatePct) > 5 ? 'warn' : 'good'}
            />
            <KpiCard label="P95 duration" value={formatMs(num(summary?.p95DurationMs))} />
          </div>

          {/* Volume over time */}
          <SectionCard
            title="Tool calls over time"
            description="Daily invocation volume, split by outcome. Counts use sum(itemCount) because dependencies is a sampled table."
          >
            <ResponsiveContainer width="100%" height={260}>
              <AreaChart data={dailySeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} allowDecimals={false} />
                <Tooltip {...TOOLTIP_STYLE} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Area type="monotone" dataKey="Succeeded" stackId="1" stroke="#107c10" fill="#107c10" fillOpacity={0.35} />
                <Area type="monotone" dataKey="Failed" stackId="1" stroke="#e11d48" fill="#e11d48" fillOpacity={0.5} />
              </AreaChart>
            </ResponsiveContainer>
          </SectionCard>

          <div className="grid gap-6 lg:grid-cols-2">
            {/* Tool type mix */}
            <SectionCard title="Calls by tool type" description="Connector, MCP server, agent flow, and other tool categories.">
              <ResponsiveContainer width="100%" height={260}>
                <PieChart>
                  <Pie data={toolTypeSeries} dataKey="value" nameKey="name" innerRadius={55} outerRadius={95} paddingAngle={2}>
                    {toolTypeSeries.map((entry, index) => (
                      <Cell key={entry.name} fill={CHART_COLORS[index % CHART_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip {...TOOLTIP_STYLE} />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                </PieChart>
              </ResponsiveContainer>
            </SectionCard>

            {/* Top tools */}
            <SectionCard title="Most-called tools and connectors" description="Top 12 by invocation count.">
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={topToolsSeries} layout="vertical" margin={{ left: 12, right: 12 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#94a3b8' }} allowDecimals={false} />
                  <YAxis type="category" dataKey="name" width={150} tick={{ fontSize: 10, fill: '#94a3b8' }} />
                  <Tooltip {...TOOLTIP_STYLE} />
                  <Bar dataKey="Calls" fill="#0078d4" radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </SectionCard>
          </div>

          {/* When */}
          <SectionCard title="When tools are called" description="Invocations by day of week and hour of day.">
            <CallHeatmap rows={data.heatmap} />
          </SectionCard>

          {/* Agent x Tool matrix — the core of the report */}
          <SectionCard
            title="Agent → tool / connector usage"
            description="Every agent-to-tool pair observed in the window, with first and last call."
            action={
              <div className="flex items-center gap-2">
                <div className="relative">
                  <MagnifyingGlassIcon className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-(--portal-standard-muted)" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter agent or tool…"
                    aria-label="Filter agent or tool"
                    className="w-52 rounded-lg border border-(--portal-standard-border) py-1.5 pl-8 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) dark:bg-(--portal-standard-panel)"
                  />
                </div>
                <button
                  type="button"
                  aria-label="Export agent and tool usage as CSV"
                  onClick={exportMatrix}
                  className="flex items-center gap-1.5 rounded-lg border border-(--portal-standard-border) px-2.5 py-1.5 text-sm hover:bg-(--portal-standard-border)/30"
                >
                  <ArrowDownTrayIcon className="h-4 w-4" />
                  CSV
                </button>
              </div>
            }
          >
            {groupedMatrix.length === 0 ? (
              <p className="py-6 text-center text-sm text-(--portal-standard-muted)">No rows match the filter.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm"
                  aria-label="Tool call summary"
                >
                  <thead className="bg-(--portal-standard-surface)">
                    <tr>
                      {['Agent', 'Tool / connector', 'Type', 'Calls', 'Failed', 'Conversations', 'P95', 'Last call'].map((h) => (
                        <th key={h} scope="col" className="whitespace-nowrap px-3 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted)">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-(--portal-standard-border)">
                    {groupedMatrix.map((group) =>
                      group.rows.map((row, index) => (
                        <tr key={`${group.agentName}-${str(row.toolName)}-${index}`} className="transition-colors hover:bg-(--portal-standard-border)/30">
                          {index === 0 && (
                            <td
                              rowSpan={group.rows.length}
                              className="max-w-[200px] border-r border-(--portal-standard-border) px-3 py-2.5 align-top font-medium text-(--portal-standard-text)"
                            >
                              <div className="truncate" title={group.agentName}>{group.agentName}</div>
                              <div className="mt-0.5 text-xs font-normal text-(--portal-standard-muted)">
                                {group.rows.length} tool{group.rows.length === 1 ? '' : 's'} · {formatInt(group.calls)} calls
                              </div>
                            </td>
                          )}
                          <td className="max-w-[280px] px-3 py-2.5 text-(--portal-standard-text)">
                            <span className="block truncate" title={str(row.toolName)}>{toolDisplayName(str(row.toolName))}</span>
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="portal-pill whitespace-nowrap text-xs">{str(row.toolType)}</span>
                          </td>
                          <td className="px-3 py-2.5 tabular-nums text-(--portal-standard-text)">{formatInt(num(row.calls))}</td>
                          <td className="px-3 py-2.5 tabular-nums">
                            {num(row.failed) > 0 ? (
                              <span className="text-(--portal-standard-danger-text)">
                                {formatInt(num(row.failed))}
                                <span className="ml-1 text-xs opacity-70">({num(row.failureRatePct).toFixed(1)}%)</span>
                              </span>
                            ) : (
                              <span className="text-(--portal-standard-muted) dark:text-gray-600">0</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 tabular-nums text-(--portal-standard-text)">{formatInt(num(row.conversations))}</td>
                          <td className="px-3 py-2.5 tabular-nums text-(--portal-standard-text)">{formatMs(num(row.p95DurationMs))}</td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-xs text-(--portal-standard-muted)">{formatDateTime(row.lastCall)}</td>
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>

          {/* Recent calls */}
          <SectionCard
            title="Recent tool calls"
            description="Most recent individual invocations. Tool arguments and results are deliberately not retrieved."
            action={
              <button
                type="button"
                aria-label="Export recent tool calls as CSV"
                onClick={exportRecent}
                className="flex items-center gap-1.5 rounded-lg border border-(--portal-standard-border) px-2.5 py-1.5 text-sm hover:bg-(--portal-standard-border)/30"
              >
                <ArrowDownTrayIcon className="h-4 w-4" />
                CSV
              </button>
            }
          >
            <DataTable<Record<string, unknown>>
              caption="Recent tool calls"
              columns={RECENT_CALL_COLUMNS}
              rows={data.recent}
              getRowKey={(row, index) => `${str(row.timestamp)}-${index}`}
              emptyMessage="No recent tool calls in this window."
              scrollRegion={{ label: 'Recent tool calls', maxHeight: '480px' }}
            />
          </SectionCard>

          {/* Provenance */}
          <div className="portal-card p-4 text-xs text-(--portal-standard-muted)">
            <p className="mb-1 font-medium text-(--portal-standard-text)">About this data</p>
            <p>
              Rows come from tool-execution spans in the Application Insights <code>dependencies</code> table,
              produced by Copilot Studio environment-level telemetry export. The report uses{' '}
              <code>gen_ai.operation.name</code>, then <code>data</code> for entries whose <code>type</code> and{' '}
              <code>target</code> are <code>GenAI</code>, with legacy <code>ExecuteTool</code> names as a fallback.
              GenAI agent invocations and output messages are not counted as tool calls.{' '}
              Volume uses <code>sum(itemCount)</code> to correct for ingestion sampling. This is runtime usage — for the
              connectors an agent is <em>configured</em> with, see the{' '}
              <Link href="/power-platform/copilot-studio/connector-report" className="text-(--portal-standard-info-text) hover:underline">
                Agent Connector Report
              </Link>.
            </p>
          </div>
        </>
      )}
    </div>
  )
}
