'use client'

import { useState, useCallback, useMemo } from 'react'
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
} from 'recharts'
import { ArrowPathIcon, ChartBarIcon } from '@heroicons/react/24/outline'
import {
  DEFAULT_TELEMETRY_QUERY_ID,
  getTelemetryQuery,
  groupTelemetryQueries,
  resolveAggregate,
  isPercentageKey,
  type TelemetryQueryDef as QueryDef,
} from '@/lib/copilot-studio/telemetryQueries'
import { formatAbsoluteDateTime } from '@/lib/time'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { formatAxisDate } from './telemetryFormat'

// ─── Tooltip style (matches AgentAnalyticsPanel) ──────────────────────────────
const TOOLTIP_STYLE = {
  contentStyle: {
    backgroundColor: '#1e293b',
    border: '1px solid #334155',
    borderRadius: '8px',
    color: '#f1f5f9',
    fontSize: 12,
  },
  labelStyle: { color: '#94a3b8', marginBottom: 4 },
  itemStyle: { color: '#e2e8f0' },
  cursor: { fill: 'rgba(255,255,255,0.05)' },
}

// Tailwind can only see class names it finds as complete literals, so the KPI
// grid widths are enumerated rather than interpolated.
const KPI_GRID_COLS: Record<number, string> = {
  1: 'sm:grid-cols-1',
  2: 'sm:grid-cols-2',
  3: 'sm:grid-cols-3',
  4: 'sm:grid-cols-4',
}


// ─── Helpers ──────────────────────────────────────────────────────────────────

function truncateLabel(s: string, max = 22): string {
  if (!s) return '(empty)'
  return s.length > max ? s.slice(0, max) + '…' : s
}

// ─── Main component ───────────────────────────────────────────────────────────

interface TelemetryResult {
  columns: { name: string; type: string }[]
  rows: Record<string, unknown>[]
  /** Tables Azure Monitor withheld from this caller, so the rows may be incomplete. */
  partialAccess?: { deniedTables: string[] }
}

interface Props {
  botId: string | null
  environmentId?: string | null
}

export default function AppInsightsTelemetryPanel({ botId, environmentId }: Props) {
  const [selectedQueryId, setSelectedQueryId] = useState(DEFAULT_TELEMETRY_QUERY_ID)
  const [days, setDays] = useState(30)
  const [customKql, setCustomKql] = useState(() => getTelemetryQuery('custom-kql').kql(30))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<TelemetryResult | null>(null)
  const [ranQueryId, setRanQueryId] = useState<string | null>(null)

  const selectedQuery = getTelemetryQuery(selectedQueryId)
  const queryGroups = groupTelemetryQueries()

  const handleQueryChange = (id: string) => {
    setSelectedQueryId(id)
    setResult(null)
    setError(null)
    // Seed custom KQL text box when switching to custom mode
    if (id === 'custom-kql') {
      setCustomKql(getTelemetryQuery('custom-kql').kql(days))
    }
  }

  const runQuery = useCallback(async () => {
    setLoading(true)
    setError(null)
    setResult(null)

    const kql = selectedQueryId === 'custom-kql'
      ? customKql
      : selectedQuery.kql(days)

    // The server resolves the agent's configured App Insights resource from the bot/environment pair.
    const url = botId
      ? `/api/power-platform/copilot-studio/agents/${encodeURIComponent(botId)}/appinsights-telemetry`
      : '/api/power-platform/copilot-studio/agents/_/appinsights-telemetry'

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: kql, days, environmentId }),
      })

      const data = await res.json() as TelemetryResult & { error?: string }
      if (!res.ok || data.error) {
        setError(data.error ?? `Request failed (${res.status})`)
        return
      }
      setResult({ columns: data.columns, rows: data.rows, partialAccess: data.partialAccess })
      setRanQueryId(selectedQueryId)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [botId, environmentId, selectedQueryId, selectedQuery, days, customKql])

  // Determine the active query def for chart rendering (may differ if still showing old result)
  const activeQuery = ranQueryId ? getTelemetryQuery(ranQueryId) : selectedQuery
  const chartKeys = activeQuery.valueKeys.filter((vk) => vk.inChart !== false)

  // Normalize chart data: for a date xKey format it, for a label xKey truncate it
  const isDateX = activeQuery.xKind === 'date'
  const chartData = result?.rows.map((row) => {
    const out: Record<string, unknown> = {}
    Object.entries(row).forEach(([k, v]) => {
      if (k === activeQuery.xKey && isDateX) {
        out[k] = formatAxisDate(String(v ?? ''))
      } else if (k === activeQuery.xKey) {
        out[k] = truncateLabel(String(v ?? ''))
      } else {
        out[k] = typeof v === 'number' ? v : parseFloat(String(v)) || v
      }
    })
    return out
  }) ?? []

  return (
    <div className="space-y-4">
      {/* Controls */}
      <div className="portal-card border rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex items-center gap-2">
          <ChartBarIcon className="w-4 h-4 text-(--portal-standard-info-text) flex-shrink-0" />
          <h2 className="text-sm font-semibold text-(--portal-standard-text)">
            Application Insights telemetry
          </h2>
          <span className="ml-auto text-xs text-(--portal-standard-muted)">
            Powered by Azure Monitor
          </span>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex flex-col sm:flex-row gap-3 items-end">
            {/* Query picker */}
            <div className="w-56 space-y-1">
              <label className="block text-xs font-medium text-(--portal-standard-muted)">Query</label>
              <select
                aria-label="Query"
                value={selectedQueryId}
                onChange={(e) => handleQueryChange(e.target.value)}
                className="w-full text-sm rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
              >
                {queryGroups.map((group) => (
                  <optgroup key={group.category} label={group.category}>
                    {group.queries.map((q) => (
                      <option key={q.id} value={q.id}>{q.label}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            {/* Time range */}
            {selectedQueryId !== 'custom-kql' && (
              <div className="space-y-1">
                <label className="block text-xs font-medium text-(--portal-standard-muted)">Time range</label>
                <select
                  aria-label="Time range"
                  value={days}
                  onChange={(e) => setDays(Number(e.target.value))}
                  className="text-sm rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                >
                  <option value={7}>Last 7 days</option>
                  <option value={30}>Last 30 days</option>
                  <option value={90}>Last 90 days</option>
                </select>
              </div>
            )}

            {/* Run button */}
            <button
              onClick={runQuery}
              disabled={loading}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) text-white transition disabled:opacity-50"
            >
              <ArrowPathIcon className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              {loading ? 'Running…' : 'Run Query'}
            </button>
          </div>
          <p className="text-xs text-(--portal-standard-muted)">{selectedQuery.description}</p>
        </div>

        {/* Custom KQL editor */}
        {selectedQueryId === 'custom-kql' && (
          <div className="space-y-1">
            <label className="block text-xs font-medium text-(--portal-standard-muted)">
              KQL Query
            </label>
            <textarea
              aria-label="KQL query"
              value={customKql}
              onChange={(e) => setCustomKql(e.target.value)}
              rows={6}
              spellCheck={false}
              className="w-full text-xs font-mono rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-surface) text-(--portal-standard-text) dark:text-white px-3 py-2 focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) resize-y"
            />
            <p className="text-xs text-(--portal-standard-muted)">
              Queries run against this agent&apos;s Application Insights workspace. The{' '}
              <code className="font-mono bg-(--portal-standard-surface) px-1 rounded">customEvents</code>,{' '}
              <code className="font-mono bg-(--portal-standard-surface) px-1 rounded">dependencies</code>, and{' '}
              <code className="font-mono bg-(--portal-standard-surface) px-1 rounded">exceptions</code>{' '}
              tables contain Copilot Studio telemetry.
              Key <code className="font-mono bg-(--portal-standard-surface) px-1 rounded">customDimensions</code>{' '}
              fields: <code className="font-mono bg-(--portal-standard-surface) px-1 rounded">TopicName</code>,{' '}
              <code className="font-mono bg-(--portal-standard-surface) px-1 rounded">channelId</code>,{' '}
              <code className="font-mono bg-(--portal-standard-surface) px-1 rounded">designMode</code>{' '}
              (True = test canvas), <code className="font-mono bg-(--portal-standard-surface) px-1 rounded">type</code>,{' '}
              <code className="font-mono bg-(--portal-standard-surface) px-1 rounded">fromId</code>,{' '}
              <code className="font-mono bg-(--portal-standard-surface) px-1 rounded">text</code>,{' '}
              <code className="font-mono bg-(--portal-standard-surface) px-1 rounded">locale</code>.{' '}
              See{' '}
              <a
                href="https://learn.microsoft.com/en-us/microsoft-copilot-studio/advanced-bot-framework-composer-capture-telemetry"
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-slate-300"
              >
                Microsoft docs
              </a>.
            </p>
          </div>
        )}
      </div>

      {/* Error */}
      {error && (
        <div className="rounded-xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-4">
          <p className="text-sm text-(--portal-standard-danger-text) font-medium">Query failed</p>
          <p className="text-xs text-(--portal-standard-danger-text) mt-1 font-mono whitespace-pre-wrap break-all">{error}</p>
          {error.includes('No Application Insights connection string') && (
            <p className="text-xs text-(--portal-standard-danger-text) mt-2">
              Configure App Insights via the <strong>BeakerIcon</strong> button on the agent card in the Copilot Studio agents list.
            </p>
          )}
          {(error.toLowerCase().includes('monitoring reader') || error.toLowerCase().includes('insufficient') || error.toLowerCase().includes('permission')) && (
            <p className="text-xs text-(--portal-standard-danger-text) mt-2">
              To fix this: queries run as your signed-in account. Ask an owner to grant you the <strong>Monitoring Reader</strong> role on the <strong>Application Insights resource</strong> (Azure Portal → <strong>Access control (IAM)</strong> → <strong>Add role assignment</strong>) and read access to its Log Analytics workspace.
            </p>
          )}
        </div>
      )}

      {/* Results */}
      {result?.partialAccess && result.partialAccess.deniedTables.length > 0 && (
        <div role="status" className="portal-severity-surface portal-severity-warning p-3 text-sm">
          Azure Monitor withheld {result.partialAccess.deniedTables.join(', ')} from your account, so these results may be incomplete.
        </div>
      )}
      {result && result.rows.length === 0 && (
        <div className="portal-card border rounded-2xl p-6 text-center">
          <p className="text-sm text-(--portal-standard-muted)">
            No data returned for this query and time range. The agent may not have telemetry yet, or the query filters may not match any events.
          </p>
        </div>
      )}

      {result && result.rows.length > 0 && (
        <>
          {/* KPI summary row */}
          <SummaryKpis query={activeQuery} rows={result.rows} />

          {/* Chart */}
          {(activeQuery.chartType === 'line' || activeQuery.chartType === 'bar') && activeQuery.xKey && chartKeys.length > 0 && chartData.length > 0 && (
            <div className="portal-card border rounded-2xl p-4 sm:p-5">
              <h3 className="text-xs font-semibold text-(--portal-standard-muted) uppercase tracking-wider mb-4">
                {activeQuery.label}
              </h3>
              <ResponsiveContainer width="100%" height={260}>
                {activeQuery.chartType === 'line' ? (
                  <LineChart data={chartData} margin={{ top: 4, right: 16, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey={activeQuery.xKey} tick={{ fontSize: 11, fill: '#64748b' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                    <Tooltip {...TOOLTIP_STYLE} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    {chartKeys.map((vk) => (
                      <Line
                        key={vk.key}
                        type="monotone"
                        dataKey={vk.key}
                        name={vk.label}
                        stroke={vk.color}
                        strokeWidth={2}
                        dot={false}
                        activeDot={{ r: 4 }}
                      />
                    ))}
                  </LineChart>
                ) : (
                  <BarChart data={chartData} margin={{ top: 4, right: 16, left: 0, bottom: 48 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis
                      dataKey={activeQuery.xKey}
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      angle={chartData.length > 8 ? -35 : 0}
                      textAnchor={chartData.length > 8 ? 'end' : 'middle'}
                      interval={0}
                    />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                    <Tooltip {...TOOLTIP_STYLE} />
                    {chartKeys.length > 1 && <Legend wrapperStyle={{ fontSize: 12 }} />}
                    {chartKeys.map((vk) => (
                      <Bar key={vk.key} dataKey={vk.key} name={vk.label} fill={vk.color} radius={[3, 3, 0, 0]} />
                    ))}
                  </BarChart>
                )}
              </ResponsiveContainer>
            </div>
          )}

          {/* Data table */}
          <ResultTable columns={result.columns} rows={result.rows} />
        </>
      )}
    </div>
  )
}

// ─── Summary KPI cards ────────────────────────────────────────────────────────

function SummaryKpis({ query, rows }: { query: QueryDef; rows: Record<string, unknown>[] }) {
  if (query.valueKeys.length === 0) return null

  const summaries = query.valueKeys
    .filter((vk) => vk.key !== '' && rows.some((r) => typeof r[vk.key] === 'number' || !isNaN(Number(r[vk.key]))))
    .map((vk) => {
      const values = rows
        .map((r) => parseFloat(String(r[vk.key] ?? '')))
        .filter((n) => !isNaN(n))
      if (values.length === 0) return null

      const total = values.reduce((a, b) => a + b, 0)
      // Latencies, percentiles and rates are meaningless when summed.
      const useAverage = resolveAggregate(vk) === 'avg'
      const rolled = useAverage ? total / values.length : total
      const isPercent = isPercentageKey(vk.key)

      const displayValue = useAverage
        ? rolled.toFixed(1)
        : rolled >= 1000
        ? (rolled / 1000).toFixed(1) + 'k'
        : String(rolled)

      return {
        label: vk.label,
        value: displayValue + (isPercent ? '%' : ''),
        caption: useAverage ? 'avg over period' : 'total over period',
      }
    })
    .filter(Boolean)

  if (summaries.length === 0) return null

  return (
    <div className={`grid grid-cols-2 ${KPI_GRID_COLS[Math.min(summaries.length, 4)]} gap-3`}>
      {summaries.map((s) => s && (
        <div key={s.label} className="portal-card border rounded-xl p-4 flex flex-col gap-1">
          <div className="text-xs text-(--portal-standard-muted)">{s.label}</div>
          <div className="text-2xl font-bold text-(--portal-standard-text) dark:text-white">{s.value}</div>
          <div className="text-xs text-(--portal-standard-muted)">{s.caption}</div>
        </div>
      ))}
    </div>
  )
}

// ─── Data table ───────────────────────────────────────────────────────────────

function ResultTable({ columns, rows }: { columns: { name: string; type: string }[]; rows: Record<string, unknown>[] }) {
  const [showAll, setShowAll] = useState(false)
  const displayRows = showAll ? rows : rows.slice(0, 25)
  const tableColumns = useMemo<DataTableColumn<Record<string, unknown>>[]>(
    () => columns.map((col) => ({
      key: col.name,
      header: col.name,
      className: 'align-top whitespace-nowrap',
      exportValue: (row) => row[col.name],
      cell: (row) => {
        const val = row[col.name]
        if (val === null || val === undefined) return <span className="text-(--portal-standard-muted)">—</span>
        if (col.type === 'datetime') {
          return <span className="font-mono text-(--portal-standard-muted)">{formatAbsoluteDateTime(String(val), String(val))}</span>
        }
        if (typeof val === 'number') return <span className="font-mono text-(--portal-standard-text)">{val.toLocaleString()}</span>
        return <span className="text-(--portal-standard-text) truncate max-w-xs block" title={String(val)}>{String(val)}</span>
      },
    })),
    [columns],
  )

  return (
    <div className="portal-card border rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-(--portal-standard-border) flex items-center justify-between">
        <h3 className="text-xs font-semibold text-(--portal-standard-muted) uppercase tracking-wider">
          Raw results <span className="normal-case font-normal ml-1">({rows.length} rows)</span>
        </h3>
      </div>
      <DataTable
        caption="Raw results"
        columns={tableColumns}
        rows={displayRows}
        loadedCount={rows.length}
        getRowKey={(_, index) => String(index)}
      />
      {rows.length > 25 && (
        <div className="px-4 py-3 border-t border-(--portal-standard-border)">
          <button
            onClick={() => setShowAll(!showAll)}
            className="text-xs text-(--portal-standard-info-text) hover:underline"
          >
            {showAll ? 'Show fewer rows' : `Show all ${rows.length} rows`}
          </button>
        </div>
      )}
    </div>
  )
}
