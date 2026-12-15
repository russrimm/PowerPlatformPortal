'use client'
import UserNameWithPresence from '@/components/UserNameWithPresence'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import PageHeader from '@/app/components/PageHeader'
import { AccessStateNotice } from '@/components/ui/access-state'
import type { AccessState } from '@/lib/accessState'
import { failureFromCaught, throwPanelFailure } from '@/lib/panelFailure'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ChatBubbleLeftRightIcon,
  ExclamationTriangleIcon,
} from '@heroicons/react/24/outline'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  ComposedChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import DateTime from '@/app/components/DateTime'
import { buildCsv } from '@/lib/dataverse/auditExport'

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

const WINDOW_OPTIONS = [7, 14, 30, 60, 90]
const TOP_N = 10

interface PromptSample {
  text: string
  timestamp: string | null
}

interface UserPromptRow {
  environmentId: string
  environmentName: string
  environmentInstanceUrl: string
  agentId: string | null
  agentName: string
  entraObjectId: string
  userDisplayName: string | null
  userPrincipalName: string | null
  day: string
  prompts: number
  samplePrompts: PromptSample[]
  samplesTruncated: boolean
}

interface Summary {
  totalPrompts: number
  uniqueUsers: number
  uniqueAgents: number
  uniqueEnvironments: number
  uniqueDays: number
  byDay: Array<{ day: string; prompts: number; users: number }>
  byAgent: Array<{ key: string; agentId: string | null; prompts: number; users: number }>
  byUser: Array<{
    key: string
    entraObjectId: string
    userPrincipalName: string | null
    prompts: number
    agents: number
  }>
  byEnvironment: Array<{ key: string; environmentId: string; prompts: number; users: number }>
}

interface EnvStatus {
  environmentId: string
  environmentName: string
  /** `unavailable`: the environment has no conversation transcript table, which is not the same as no rows. */
  status: 'ok' | 'forbidden' | 'error' | 'token_failed' | 'unavailable'
  transcriptsScanned: number
  promptsFound: number
  /** User messages without an Entra object ID: anonymous users, or channels that do not report one. */
  promptsWithoutEntraId?: number
  /** More transcripts existed than the scan read, so counts are a lower bound. */
  truncated: boolean
  httpStatus?: number
}

interface ApiResponse {
  summary: Summary
  rows: UserPromptRow[]
  envSummary: EnvStatus[]
  environments: Array<{ environmentId: string; displayName: string }>
  windowDays: number
  cutoff: string
  totalRows: number
  returnedRows: number
  truncated: boolean
  /** An environment was skipped, failed, or hit the transcript cap. */
  partial?: boolean
  /** Prompts with no Entra object ID across the environments read. They are not in any total. */
  promptsWithoutEntraId?: number
  userDirectory?: { requested: number; unresolved: number; lookupIncomplete: boolean }
  fetchedAt: string
}

const STATUS_LABEL: Record<EnvStatus['status'], string> = {
  ok: 'Scanned',
  forbidden: 'No transcript read access',
  error: 'Read failed',
  token_failed: 'Token acquisition failed',
  unavailable: 'No conversation transcript table (Dataverse for Teams environments do not write transcripts)',
}

function describeEnvIssue(env: EnvStatus): string {
  if (env.status === 'ok') return 'Transcript limit reached, so counts are a lower bound'
  const status = env.httpStatus ? ` (HTTP ${env.httpStatus})` : ''
  const partial =
    env.transcriptsScanned > 0
      ? `; stopped after ${env.transcriptsScanned.toLocaleString()} transcripts, so counts are a lower bound`
      : ''
  return `${STATUS_LABEL[env.status]}${status}${partial}`
}

function exportCsv(rows: UserPromptRow[], windowDays: number) {
  const header = [
    'Day',
    'AgentName',
    'AgentId',
    'UserDisplayName',
    'UserPrincipalName',
    'EntraObjectId',
    'Prompts',
    'EnvironmentName',
    'EnvironmentId',
    'EnvironmentUrl',
  ]
  const body = rows.map((r) => [
    r.day,
    r.agentName,
    r.agentId ?? '',
    r.userDisplayName ?? '',
    r.userPrincipalName ?? '',
    r.entraObjectId,
    r.prompts,
    r.environmentName,
    r.environmentId,
    r.environmentInstanceUrl,
  ])
  const blob = new Blob([buildCsv(header, body)], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `copilot-studio-user-prompts-last-${windowDays}-days.csv`
  link.click()
  URL.revokeObjectURL(url)
}

function promptRowKey(r: UserPromptRow): string {
  return `${r.environmentId}-${r.agentId ?? 'none'}-${r.entraObjectId}-${r.day}`
}

function promptRowSearchText(r: UserPromptRow): string {
  return [r.agentName, r.userDisplayName, r.userPrincipalName, r.entraObjectId, r.environmentName, r.day]
    .filter(Boolean)
    .join('\n')
}

const tableColumns: DataTableColumn<UserPromptRow>[] = [
  {
    key: 'day',
    header: 'Day',
    sortable: true,
    sortValue: (r) => r.day,
    className: 'whitespace-nowrap font-mono text-xs',
    cell: (r) => r.day,
  },
  {
    key: 'user',
    header: 'User',
    sortable: true,
    sortValue: (r) => r.userDisplayName ?? r.entraObjectId,
    exportValue: (r) => r.userDisplayName ?? r.entraObjectId,
    cell: (r) => (
      <>
        <UserNameWithPresence userId={r.entraObjectId}>
          <div className="wrap-anywhere">{r.userDisplayName ?? r.entraObjectId}</div>
        </UserNameWithPresence>
        {r.userPrincipalName && (
          <div className="wrap-anywhere text-xs portal-standard-muted">{r.userPrincipalName}</div>
        )}
      </>
    ),
  },
  {
    key: 'agent',
    header: 'Agent',
    sortable: true,
    sortValue: (r) => r.agentName,
    cell: (r) => <span className="wrap-anywhere">{r.agentName}</span>,
  },
  {
    key: 'environment',
    header: 'Environment',
    sortable: true,
    sortValue: (r) => r.environmentName,
    cell: (r) => <span className="wrap-anywhere">{r.environmentName}</span>,
  },
  {
    key: 'prompts',
    header: 'Prompts',
    numeric: true,
    sortable: true,
    sortValue: (r) => r.prompts,
    cell: (r) => <span className="font-semibold">{r.prompts.toLocaleString()}</span>,
  },
]

function PromptSamples({ row }: { row: UserPromptRow }) {
  return (
    <div className="px-2 py-1">
      <div className="text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted) mb-2">
        Prompt text{row.samplesTruncated ? ` (showing ${row.samplePrompts.length} of ${row.prompts})` : ''}
      </div>
      <ul className="space-y-2">
        {row.samplePrompts.map((s, i) => (
          <li
            key={i}
            className="rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2"
          >
            {s.timestamp && (
              <div className="text-[11px] font-mono text-(--portal-standard-muted) mb-1">
                <DateTime value={s.timestamp} />
              </div>
            )}
            <div className="text-sm text-(--portal-standard-text) whitespace-pre-wrap break-words">
              {s.text}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

export default function UserPromptReportClient() {
  const [windowDays, setWindowDays] = useState(30)
  const [environmentId, setEnvironmentId] = useState('')
  const [includeTestSessions, setIncludeTestSessions] = useState(false)
  const [data, setData] = useState<ApiResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [access, setAccess] = useState<AccessState | null>(null)
  const [search, setSearch] = useState('')
  // Kept separately so the environment filter stays usable while a reload or a failed request has no data.
  const [environmentOptions, setEnvironmentOptions] = useState<Array<{ environmentId: string; displayName: string }>>([])
  const requestGeneration = useRef(0)
  const abortController = useRef<AbortController | null>(null)

  useEffect(() => () => {
    requestGeneration.current += 1
    abortController.current?.abort()
  }, [])

  // A newer request supersedes an older one, so a slow earlier response can
  // never replace the report for the filters now on screen.
  const fetchReport = useCallback(async () => {
    const generation = requestGeneration.current + 1
    requestGeneration.current = generation
    abortController.current?.abort()
    const controller = new AbortController()
    abortController.current = controller
    const isLatest = () => requestGeneration.current === generation && !controller.signal.aborted
    setLoading(true)
    setError(null)
    setAccess(null)
    try {
      const params = new URLSearchParams({
        windowDays: String(windowDays),
        includeTestSessions: String(includeTestSessions),
      })
      if (environmentId) params.set('environmentId', environmentId)

      const res = await fetch(`/api/power-platform/copilot-studio/user-prompt-report?${params.toString()}`, {
        signal: controller.signal,
      })
      if (!isLatest()) return
      if (!res.ok) await throwPanelFailure(res, 'the user prompt report')
      const body = await res.json().catch(() => ({}))
      if (!isLatest()) return
      const payload = body as ApiResponse
      setData(payload)
      if (payload.environments?.length && !environmentId) setEnvironmentOptions(payload.environments)
    } catch (e) {
      if (!isLatest()) return
      const failure = failureFromCaught(e, 'Unable to load the report.')
      setError(failure.access ? null : failure.message)
      setAccess(failure.access)
      setData(null)
    } finally {
      if (requestGeneration.current === generation) {
        abortController.current = null
        setLoading(false)
      }
    }
  }, [windowDays, environmentId, includeTestSessions])

  useEffect(() => {
    void fetchReport()
  }, [fetchReport])

  const rows = useMemo(() => data?.rows ?? [], [data])

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return rows
    return rows.filter((r) => promptRowSearchText(r).toLowerCase().includes(q))
  }, [rows, search])

  const summary = data?.summary
  const scanIssues = (data?.envSummary ?? []).filter((e) => e.status !== 'ok' || e.truncated)
  const userDirectory = data?.userDirectory
  const directoryNotice = !userDirectory
    ? null
    : userDirectory.lookupIncomplete
      ? 'Some users could not be looked up in Microsoft Entra ID, so their object IDs are shown instead of names.'
      : userDirectory.unresolved > 0
        ? `${userDirectory.unresolved.toLocaleString()} user${userDirectory.unresolved === 1 ? ' was' : 's were'} not found in the directory (for example, deleted accounts), so their object IDs are shown.`
        : null

  const stats = summary
    ? [
        { label: 'Total prompts', value: summary.totalPrompts.toLocaleString() },
        { label: 'Distinct users', value: summary.uniqueUsers.toLocaleString() },
        { label: 'Agents used', value: summary.uniqueAgents.toLocaleString() },
        { label: 'Environments', value: summary.uniqueEnvironments.toLocaleString() },
        { label: 'Days with activity', value: summary.uniqueDays.toLocaleString() },
      ]
    : []

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Copilot Studio"
        title="User Prompt Report"
        icon={ChatBubbleLeftRightIcon}
        accent="teal"
        description={
          <>
            Prompts sent to each Copilot Studio agent by each Entra user, per day. Built from Bot Framework
            activities in the Dataverse <code className="font-mono text-xs">conversationtranscript</code> table.
            You need read access to that table in every environment scanned. Dataverse keeps transcripts for 30
            days by default, so earlier days can be empty unless an admin changed the retention period.
          </>
        }
        updatedAt={data?.fetchedAt ?? null}
        stale={Boolean(error)}
        onRefresh={fetchReport}
        refreshing={loading}
        actions={
          rows.length > 0 ? (
            <button
              type="button"
              onClick={() => exportCsv(filteredRows, windowDays)}
              className="portal-btn portal-btn-secondary inline-flex items-center gap-1.5"
            >
              <ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
              Export CSV
            </button>
          ) : undefined
        }
      />

      {/* Filters */}
      <div className="portal-card p-4 flex flex-col lg:flex-row lg:items-center gap-4">
        <div className="flex items-center gap-2">
          <label htmlFor="window-days" className="text-sm font-medium text-(--portal-standard-text)">
            Time range
          </label>
          <select
            id="window-days"
            value={windowDays}
            onChange={(e) => setWindowDays(Number(e.target.value))}
            className="px-3 py-2 text-sm rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
          >
            {WINDOW_OPTIONS.map((d) => (
              <option key={d} value={d}>
                Last {d} days
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2 flex-1 min-w-0">
          <label htmlFor="environment" className="text-sm font-medium text-(--portal-standard-text) shrink-0">
            Environment
          </label>
          <select
            id="environment"
            value={environmentId}
            onChange={(e) => setEnvironmentId(e.target.value)}
            className="w-full lg:w-80 px-3 py-2 text-sm rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
          >
            <option value="">All Dataverse environments</option>
            {environmentOptions.map((e) => (
              <option key={e.environmentId} value={e.environmentId}>
                {e.displayName}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          <input
            id="include-tests"
            type="checkbox"
            checked={includeTestSessions}
            onChange={(e) => setIncludeTestSessions(e.target.checked)}
            className="h-4 w-4 rounded border-(--portal-standard-border) text-(--portal-standard-info-text) focus:ring-(--portal-standard-focus)"
          />
          <label htmlFor="include-tests" className="text-sm text-(--portal-standard-text)">
            Include test-pane sessions
          </label>
        </div>
      </div>

      {access && <AccessStateNotice state={access} onRetry={() => void fetchReport()} />}

      {error && (
        <div
          role="alert"
          className="portal-card p-4 border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg)"
        >
          <p className="text-sm font-medium text-(--portal-standard-danger-text)">Error loading report</p>
          <p className="text-xs text-(--portal-standard-danger-text) mt-1 break-words">{error}</p>
        </div>
      )}

      {loading && (
        <div role="status" className="portal-card p-8 text-center">
          <ArrowPathIcon className="h-8 w-8 animate-spin motion-reduce:animate-none text-(--portal-standard-info-text) mx-auto mb-3" aria-hidden="true" />
          <p className="text-sm text-(--portal-standard-muted)">
            Scanning conversation transcripts across environments. This can take a minute on chatty tenants.
          </p>
        </div>
      )}

      {!loading && summary && (
        <>
          {/* Stats */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
            {stats.map((s) => (
              <div key={s.label} className="portal-card p-4 text-center">
                <p className="text-2xl font-bold text-(--portal-standard-text)">{s.value}</p>
                <p className="text-xs text-(--portal-standard-muted) mt-0.5">{s.label}</p>
              </div>
            ))}
          </div>

          {scanIssues.length > 0 && (
            <div
              role="status"
              className="portal-severity-surface portal-severity-warning p-4"
            >
              <p className="flex items-center gap-2 text-sm font-medium">
                <ExclamationTriangleIcon className="h-4 w-4" aria-hidden="true" />
                {scanIssues.length} environment{scanIssues.length !== 1 ? 's were' : ' was'} skipped or partially
                scanned. The totals below only cover the transcripts that were read.
              </p>
              <ul className="mt-2 space-y-1 text-xs">
                {scanIssues.map((e) => (
                  <li key={e.environmentId}>
                    <span className="font-medium">{e.environmentName}</span> — {describeEnvIssue(e)}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {directoryNotice && (
            <div
              role="status"
              className="portal-severity-surface portal-severity-warning p-3 text-xs"
            >
              {directoryNotice}
            </div>
          )}

          {(data?.promptsWithoutEntraId ?? 0) > 0 && (
            <div role="status" className="portal-severity-surface portal-severity-info p-3 text-xs">
              {(data?.promptsWithoutEntraId ?? 0).toLocaleString()} prompt
              {(data?.promptsWithoutEntraId ?? 0) !== 1 ? 's' : ''} in this window came from users without an Entra
              object ID (anonymous users, or a channel that does not report one). They cannot be attributed to a
              person and are not in the totals above.
            </div>
          )}

          {summary.totalPrompts === 0 ? (
            <div className="portal-card p-8 text-center text-(--portal-standard-muted)">
              {(data?.envSummary.length ?? 0) === 0
                ? 'No Dataverse-backed environments were returned, so no conversation transcripts were scanned.'
                : data?.partial
                  ? 'No authenticated user prompts were found in the transcripts that could be read. Review the warnings above: the environments that were skipped or partially scanned may contain prompts.'
                  : 'No authenticated user prompts found in the selected window. Only messages carrying an Entra object ID are counted, so anonymous or unauthenticated channels are excluded.'}
            </div>
          ) : (
            <>
              {/* Prompts per day */}
              <div className="portal-card p-4">
                <h2 className="text-sm font-semibold text-(--portal-standard-text) mb-3">
                  Prompts per day
                </h2>
                <ResponsiveContainer width="100%" height={280}>
                  <ComposedChart data={summary.byDay}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.3} />
                    <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                    <YAxis yAxisId="left" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                    <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                    <Tooltip {...TOOLTIP_STYLE} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar yAxisId="left" dataKey="prompts" name="Prompts" fill="#0078d4" radius={[4, 4, 0, 0]} />
                    <Line
                      yAxisId="right"
                      type="monotone"
                      dataKey="users"
                      name="Distinct users"
                      stroke="#f97316"
                      strokeWidth={2}
                      dot={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>

              {/* Top agents / users */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="portal-card p-4">
                  <h2 className="text-sm font-semibold text-(--portal-standard-text) mb-3">
                    Top agents by prompts
                  </h2>
                  <ResponsiveContainer width="100%" height={280}>
                    <BarChart data={summary.byAgent.slice(0, TOP_N)} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.3} />
                      <XAxis type="number" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                      <YAxis
                        type="category"
                        dataKey="key"
                        width={150}
                        tick={{ fontSize: 11, fill: '#94a3b8' }}
                      />
                      <Tooltip {...TOOLTIP_STYLE} />
                      <Bar dataKey="prompts" name="Prompts" radius={[0, 4, 4, 0]}>
                        {summary.byAgent.slice(0, TOP_N).map((_, i) => (
                          <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                <div className="portal-card p-4">
                  <h2 className="text-sm font-semibold text-(--portal-standard-text) mb-3">
                    Top users by prompts
                  </h2>
                  <ResponsiveContainer width="100%" height={280}>
                    <BarChart data={summary.byUser.slice(0, TOP_N)} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.3} />
                      <XAxis type="number" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                      <YAxis
                        type="category"
                        dataKey="key"
                        width={190}
                        tick={{ fontSize: 11, fill: '#94a3b8' }}
                      />
                      <Tooltip {...TOOLTIP_STYLE} />
                      <Bar dataKey="prompts" name="Prompts" radius={[0, 4, 4, 0]}>
                        {summary.byUser.slice(0, TOP_N).map((_, i) => (
                          <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <DataTable<UserPromptRow>
                caption="Copilot Studio prompts by Entra user, agent, and day"
                columns={tableColumns}
                rows={rows}
                getRowKey={promptRowKey}
                defaultSort={{ key: 'day', direction: 'desc' }}
                search={{
                  label: 'Filter prompt rows',
                  labelVisuallyHidden: true,
                  placeholder: 'Filter by user, agent, environment, or date…',
                  value: search,
                  onChange: setSearch,
                  searchValue: promptRowSearchText,
                }}
                filteredEmptyMessage={`No rows match “${search.trim()}”. Clear the filter to see all rows.`}
                emptyMessage="No prompt rows found."
                truncation={{
                  complete: !data?.truncated,
                  shownCount: rows.length,
                  noun: 'user/agent/day rows',
                  action: 'Narrow the time range or pick a single environment.',
                }}
                scrollRegion={{ label: 'Prompt rows', maxHeight: '36rem' }}
                expandable={{
                  rowLabel: (r) => `${r.userDisplayName ?? r.entraObjectId} on ${r.day}`,
                  getRowCanExpand: (r) => r.samplePrompts.length > 0,
                  renderExpandedRow: (r) => <PromptSamples row={r} />,
                }}
              />
            </>
          )}
        </>
      )}
    </div>
  )
}
