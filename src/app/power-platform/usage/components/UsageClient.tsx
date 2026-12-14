'use client'

import { useCallback, useMemo, useRef, useState } from 'react'
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { ChartBarIcon } from '@heroicons/react/24/outline'

import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { fetcher, useApiData } from '@/lib/apiClient'
import type { EnvironmentsData } from '@/app/power-platform/environments/types'
import { buildCsv } from '@/lib/dataverse/auditExport'
import {
  describeFlowOwner,
  describeFlowOwnerLookupProblem,
  findUsageResourceIdColumn,
  flowOwnerExportValues,
  flowOwnerSortValue,
  ownerForFlow,
  type FlowOwner,
  type FlowOwnerLookup,
} from '@/lib/power-platform/usageFlowOwners'

type Workload = 'powerApps' | 'powerAutomate' | 'copilotStudio'
type TimeGrain = 'Day' | 'Week' | 'Month'

interface UsageResponse {
  workload: Workload
  view: 'summary' | 'timeseries'
  dataset: string
  from: string
  to: string
  timeGrain?: TimeGrain
  /** Total rows the service reports; null when it does not report one. */
  count: number | null
  value: Array<Record<string, unknown>>
  /** Owner of each flow in `value`; only Power Automate summary responses carry it. */
  owners?: FlowOwnerLookup
}

/** The API's maximum page size; the trend always asks for it so a range is not cut short. */
const TREND_MAX_ROWS = 500

const WORKLOADS: Array<{ id: Workload; label: string; accentHex: string }> = [
  { id: 'powerApps', label: 'Power Apps', accentHex: '#a855f7' },
  { id: 'powerAutomate', label: 'Power Automate', accentHex: '#0ea5e9' },
  { id: 'copilotStudio', label: 'Copilot Studio', accentHex: '#10b981' },
]

const SERIES_COLORS = ['#22d3ee', '#a855f7', '#f59e0b', '#34d399', '#f472b6', '#60a5fa']

/** Fields that describe the row rather than measure it — never charted. */
const DIMENSION_HINTS = /(id|name|url|type|region|owner|email|upn|state|status|date|time)$/i

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function defaultRange(): { from: string; to: string } {
  const to = new Date()
  const from = new Date(to)
  from.setDate(from.getDate() - 28)
  return { from: isoDate(from), to: isoDate(to) }
}

function humanize(key: string): string {
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Case/separator-insensitive key for matching columns from the upstream dataset. */
function normalizeColumnKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** Columns dropped entirely from the usage detail table and CSV export. */
const HIDDEN_COLUMN_KEYS = new Set(['tenantid'])

/** Key of the synthetic owner column; no upstream usage column uses it. */
const FLOW_OWNER_COLUMN_KEY = '__flowOwner'

/** Friendly header overrides for columns whose raw name doesn't read well as-is. */
const COLUMN_LABEL_OVERRIDES: Record<string, string> = {
  lastactivitydate: 'Last Activity',
  lastactivity: 'Last Activity',
  lastmodifieddate: 'Last Modified',
  lastmodified: 'Last Modified',
  environmentid: 'Environment',
  environmentname: 'Environment',
}

/**
 * Columns rendered as a friendly localized date/time instead of a raw timestamp.
 * The pattern is matched on the normalized key so upstream variants such as
 * `LastActivityDay`, `LastActivityDate`, `CreatedOn`, and `LastModifiedTime` are
 * all covered; the set catches known names the suffix pattern misses.
 */
const DATE_TIME_COLUMN_PATTERN = /(date|datetime|day|time|timestamp|createdon|modifiedon)$/
const DATE_TIME_COLUMN_KEYS = new Set(['lastactivity', 'lastmodified', 'lastrun', 'lastsignin'])

function isDateTimeColumn(normalizedKey: string): boolean {
  return DATE_TIME_COLUMN_PATTERN.test(normalizedKey) || DATE_TIME_COLUMN_KEYS.has(normalizedKey)
}

/** ISO-8601 date, optionally with a time component. */
const ISO_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2})?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/

/** Columns whose GUID value is resolved to the environment's display name when known. */
const ENVIRONMENT_COLUMN_KEYS = new Set(['environmentid', 'environmentname'])

function columnLabel(column: string): string {
  return COLUMN_LABEL_OVERRIDES[normalizeColumnKey(column)] ?? humanize(column)
}

/**
 * Formats an ISO date or timestamp for display. A date-only value is rendered in
 * the local calendar without a bogus midnight time, because `new Date('2026-08-04')`
 * is parsed as UTC and would shift the day backwards west of Greenwich.
 */
function formatFriendlyDateTime(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value !== 'string') return renderCell(value)

  const match = ISO_DATE_TIME_PATTERN.exec(value.trim())
  if (!match) return renderCell(value)

  const [, year, month, day, hour] = match

  if (hour === undefined) {
    const localDate = new Date(Number(year), Number(month) - 1, Number(day))
    if (Number.isNaN(localDate.getTime())) return renderCell(value)
    return localDate.toLocaleDateString(undefined, { dateStyle: 'medium' })
  }

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return renderCell(value)
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function columnsFor(rows: Array<Record<string, unknown>>): string[] {
  const seen = new Set<string>()
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (key.startsWith('@odata')) continue
      if (HIDDEN_COLUMN_KEYS.has(normalizeColumnKey(key))) continue
      seen.add(key)
    }
  }
  return Array.from(seen)
}

function numericColumns(rows: Array<Record<string, unknown>>, columns: string[]): string[] {
  return columns.filter((key) => {
    if (DIMENSION_HINTS.test(key)) return false
    return rows.some((row) => typeof row[key] === 'number')
  })
}

function findDateColumn(columns: string[]): string | null {
  return (
    columns.find((key) => key.toLowerCase() === 'date') ??
    columns.find((key) => /date|time|period/i.test(key)) ??
    null
  )
}

function renderCell(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'number') return value.toLocaleString()
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

/** Renders a usage-detail cell, applying friendly date/time and environment-name overrides. */
function renderSummaryCell(
  column: string,
  value: unknown,
  environmentNames: Map<string, string>
): string {
  const key = normalizeColumnKey(column)
  if (isDateTimeColumn(key)) return formatFriendlyDateTime(value)
  if (ENVIRONMENT_COLUMN_KEYS.has(key)) {
    const raw = value === null || value === undefined ? '' : String(value)
    if (!raw) return renderCell(value)
    return environmentNames.get(raw) ?? raw
  }
  return renderCell(value)
}

type SummaryRow = Record<string, unknown> & { __rowIndex: number }

/** Prefer the GUID column so filtering is stable even when names repeat. */
function findEnvironmentColumn(columns: string[]): string | null {
  return (
    columns.find((column) => normalizeColumnKey(column) === 'environmentid') ??
    columns.find((column) => normalizeColumnKey(column) === 'environmentname') ??
    null
  )
}

/**
 * Sort key for a usage-detail cell: numbers sort numerically, date columns
 * chronologically, and environment IDs by their display name.
 */
function summarySortValue(
  normalizedKey: string,
  value: unknown,
  environmentNames: Map<string, string>
): string | number | Date | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value ? 1 : 0
  const text = String(value)
  if (isDateTimeColumn(normalizedKey) && ISO_DATE_TIME_PATTERN.test(text.trim())) {
    const date = new Date(text)
    return Number.isNaN(date.getTime()) ? text : date
  }
  if (ENVIRONMENT_COLUMN_KEYS.has(normalizedKey)) return environmentNames.get(text) ?? text
  return text
}

function buildUrl(params: {
  workload: Workload
  view: 'summary' | 'timeseries'
  from: string
  to: string
  top: number
  timeGrain: TimeGrain
}): string {
  const search = new URLSearchParams({
    workload: params.workload,
    view: params.view,
    from: params.from,
    to: params.to,
    top: String(params.top),
  })
  if (params.view === 'timeseries') search.set('timeGrain', params.timeGrain)
  return `/api/power-platform/usage?${search.toString()}`
}

interface CsvColumn {
  header: string
  value: (row: Record<string, unknown>) => unknown
}

function toCsv(rows: Array<Record<string, unknown>>, columns: CsvColumn[]): string {
  return buildCsv(
    columns.map((column) => column.header),
    rows.map((row) => columns.map((column) => column.value(row)))
  )
}

/** Second line of the owner cell and a tooltip carry the detail; the name or fallback is always shown. */
function FlowOwnerCell({ owner }: { owner: FlowOwner }) {
  const description = describeFlowOwner(owner)
  return (
    <span className="flex flex-col" title={description.title}>
      <span className={description.tone === 'warning' ? 'italic text-(--portal-standard-warning-text)' : undefined}>
        {description.primary}
      </span>
      {description.secondary ? (
        <span className="text-xs text-(--portal-standard-muted)">{description.secondary}</span>
      ) : null}
    </span>
  )
}

function errorMessage(error: unknown, dataset: string): string {
  const err = error as { status?: number; message?: string; details?: unknown } | undefined
  if (err?.status === 401 || err?.status === 403) {
    return `Access denied for ${dataset}. This report requires the Power Platform Administrator or Global Administrator role.`
  }
  if (err?.status === 404) {
    return `The ${dataset} dataset is not available in this tenant.`
  }
  const detail = typeof err?.details === 'string' && err.details ? err.details : err?.message
  return detail || `Failed to load ${dataset}.`
}

export default function UsageClient() {
  const initial = useMemo(() => defaultRange(), [])
  const [workload, setWorkload] = useState<Workload>('powerAutomate')
  const [from, setFrom] = useState(initial.from)
  const [to, setTo] = useState(initial.to)
  const [timeGrain, setTimeGrain] = useState<TimeGrain>('Day')
  const [top, setTop] = useState(50)

  const validRange = Boolean(from && to && from <= to)

  const bypassServerCache = useRef(false)
  // Refresh asks the BFF to drop this caller's cached owner lookup; ordinary loads may use it.
  const summaryFetcher = useCallback(
    (url: string) => fetcher<UsageResponse>(bypassServerCache.current ? `${url}&refresh=true` : url),
    []
  )

  const timeseries = useApiData<UsageResponse>(
    validRange ? buildUrl({ workload, view: 'timeseries', from, to, top: TREND_MAX_ROWS, timeGrain }) : null,
    { revalidateOnFocus: false, shouldRetryOnError: false }
  )
  const summary = useApiData<UsageResponse>(
    validRange ? buildUrl({ workload, view: 'summary', from, to, top, timeGrain }) : null,
    { revalidateOnFocus: false, shouldRetryOnError: false, fetcher: summaryFetcher }
  )
  const environments = useApiData<EnvironmentsData>('/api/power-platform/environments-for-user', {
    revalidateOnFocus: false,
  })
  const environmentNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const env of environments.data?.value ?? []) {
      const label = env.properties?.displayName || env.displayName
      if (!label) continue
      if (env.id) map.set(env.id, label)
      if (env.name) map.set(env.name, label)
    }
    return map
  }, [environments.data])

  const seriesRows = useMemo(() => timeseries.data?.value ?? [], [timeseries.data])
  const trendMayBeTruncated = seriesRows.length >= TREND_MAX_ROWS
  const seriesColumns = useMemo(() => columnsFor(seriesRows), [seriesRows])
  const dateColumn = useMemo(() => findDateColumn(seriesColumns), [seriesColumns])
  const seriesMetrics = useMemo(
    () => numericColumns(seriesRows, seriesColumns),
    [seriesRows, seriesColumns]
  )
  const chartData = useMemo(() => {
    if (!dateColumn) return []
    return seriesRows.map((row) => ({
      ...row,
      __label: String(row[dateColumn] ?? '').slice(0, 10),
    }))
  }, [seriesRows, dateColumn])

  const summaryRows = useMemo(() => summary.data?.value ?? [], [summary.data])
  const summaryColumns = useMemo(() => columnsFor(summaryRows), [summaryRows])

  const [environmentFilter, setEnvironmentFilter] = useState('')
  const environmentColumn = useMemo(() => findEnvironmentColumn(summaryColumns), [summaryColumns])
  const environmentOptions = useMemo(() => {
    if (!environmentColumn) return []
    const values = new Set<string>()
    for (const row of summaryRows) {
      const raw = row[environmentColumn]
      if (raw !== null && raw !== undefined && raw !== '') values.add(String(raw))
    }
    return [...values]
      .map((value) => ({ value, label: environmentNames.get(value) ?? value }))
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [environmentColumn, summaryRows, environmentNames])
  // A selection that no longer exists in the loaded rows (new workload or
  // range) would silently empty the table, so it is treated as "all".
  const activeEnvironmentFilter = environmentOptions.some((o) => o.value === environmentFilter)
    ? environmentFilter
    : ''
  const filteredSummaryRows = useMemo<SummaryRow[]>(() => {
    const indexed: SummaryRow[] = summaryRows.map((row, index) => ({ ...row, __rowIndex: index }))
    if (!environmentColumn || !activeEnvironmentFilter) return indexed
    return indexed.filter((row) => String(row[environmentColumn] ?? '') === activeEnvironmentFilter)
  }, [summaryRows, environmentColumn, activeEnvironmentFilter])

  const ownerLookup = summary.data?.owners
  const resourceIdColumn = useMemo(() => findUsageResourceIdColumn(summaryColumns), [summaryColumns])
  // The owner column needs a lookup result and the flow ID column it is matched on.
  const ownerColumnAfter = ownerLookup && resourceIdColumn ? resourceIdColumn : null
  const ownerOf = useCallback(
    (row: Record<string, unknown>) =>
      ownerForFlow(ownerLookup, resourceIdColumn ? row[resourceIdColumn] : undefined),
    [ownerLookup, resourceIdColumn]
  )
  const ownerProblem = describeFlowOwnerLookupProblem(ownerLookup)

  const tableColumns = useMemo<DataTableColumn<SummaryRow>[]>(() => {
    const columns: DataTableColumn<SummaryRow>[] = []
    for (const column of summaryColumns) {
      const key = normalizeColumnKey(column)
      const numeric = summaryRows.some((row) => typeof row[column] === 'number')
      columns.push({
        key: column,
        header: columnLabel(column),
        sortable: true,
        numeric,
        className: 'whitespace-nowrap',
        cell: (row) => renderSummaryCell(column, row[column], environmentNames),
        sortValue: (row) => summarySortValue(key, row[column], environmentNames),
        exportValue: (row) => row[column],
      })
      if (ownerColumnAfter === column) {
        columns.push({
          key: FLOW_OWNER_COLUMN_KEY,
          header: 'Flow owner',
          sortable: true,
          className: 'whitespace-nowrap',
          cell: (row) => <FlowOwnerCell owner={ownerOf(row)} />,
          sortValue: (row) => flowOwnerSortValue(ownerOf(row)),
          exportValue: (row) => flowOwnerExportValues(ownerOf(row)).name,
        })
      }
    }
    return columns
  }, [summaryColumns, summaryRows, environmentNames, ownerColumnAfter, ownerOf])

  const exportColumns = useMemo<CsvColumn[]>(() => {
    const columns: CsvColumn[] = []
    for (const key of summaryColumns) {
      columns.push({ header: key, value: (row) => row[key] })
      if (ownerColumnAfter === key) {
        columns.push({ header: 'FlowOwner', value: (row) => flowOwnerExportValues(ownerOf(row)).name })
        columns.push({
          header: 'FlowOwnerUserPrincipalName',
          value: (row) => flowOwnerExportValues(ownerOf(row)).userPrincipalName,
        })
      }
    }
    return columns
  }, [summaryColumns, ownerColumnAfter, ownerOf])

  const refresh = () => {
    timeseries.mutate()
    bypassServerCache.current = true
    void summary.mutate().finally(() => {
      bypassServerCache.current = false
    })
  }

  const exportCsv = () => {
    if (filteredSummaryRows.length === 0) return
    const blob = new Blob([toCsv(filteredSummaryRows, exportColumns)], {
      type: 'text/csv;charset=utf-8',
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${summary.data?.dataset ?? 'usage'}-${from}-to-${to}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  const activeWorkload = WORKLOADS.find((w) => w.id === workload)!

  return (
    <div className="space-y-4">
      <PageHeader
        eyebrow="Power Platform"
        title="Usage"
        description="Tenant-wide adoption trends and per-resource usage for Power Apps, Power Automate, and Copilot Studio."
        icon={ChartBarIcon}
        accent="cyan"
        refreshing={timeseries.isValidating || summary.isValidating}
        stale={Boolean((timeseries.error && timeseries.data) || (summary.error && summary.data))}
        onRefresh={refresh}
        actions={
          <button
            type="button"
            onClick={exportCsv}
            disabled={filteredSummaryRows.length === 0}
            className="portal-btn portal-btn-secondary portal-btn-sm"
          >
            Export CSV
          </button>
        }
      />

      <div className="portal-card p-4 space-y-4">
        <div role="group" aria-label="Workload" className="flex flex-wrap gap-2">
          {WORKLOADS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={workload === item.id}
              onClick={() => setWorkload(item.id)}
              className={`portal-btn portal-btn-sm ${
                workload === item.id ? 'portal-btn-primary' : 'portal-btn-ghost'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-(--portal-standard-muted)">
            From
            <input
              type="date"
              value={from}
              max={to}
              onChange={(event) => setFrom(event.target.value)}
              className="portal-input"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-(--portal-standard-muted)">
            To
            <input
              type="date"
              value={to}
              min={from}
              onChange={(event) => setTo(event.target.value)}
              className="portal-input"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-(--portal-standard-muted)">
            Interval
            <select
              value={timeGrain}
              onChange={(event) => setTimeGrain(event.target.value as TimeGrain)}
              className="portal-input"
            >
              <option value="Day">Day</option>
              <option value="Week">Week</option>
              <option value="Month">Month</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-(--portal-standard-muted)">
            Rows
            <select
              value={top}
              onChange={(event) => setTop(Number(event.target.value))}
              className="portal-input"
            >
              {[25, 50, 100, 250, 500].map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
        </div>

        {!validRange ? (
          <p className="text-sm text-(--portal-standard-warning-text)">
            The start date must be on or before the end date.
          </p>
        ) : null}
      </div>

      <section className="portal-card p-4">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="portal-section-title">{activeWorkload.label} trend</h2>
          <span className="text-xs text-(--portal-standard-muted)">
            {timeseries.data?.dataset ?? ''}
          </span>
        </div>

        {timeseries.isLoading ? (
          <p role="status" className="text-sm text-(--portal-standard-muted)">Loading trend…</p>
        ) : timeseries.error ? (
          <p role="alert" className="text-sm text-(--portal-standard-danger-text)">
            {errorMessage(timeseries.error, `${activeWorkload.label} time series`)}
          </p>
        ) : chartData.length === 0 || seriesMetrics.length === 0 ? (
          <p className="text-sm text-(--portal-standard-muted)">
            No trend data returned for this period.
          </p>
        ) : (
          <ResponsiveContainer width="100%" height={320}>
            <LineChart data={chartData} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.25)" />
              <XAxis dataKey="__label" tick={{ fontSize: 11 }} stroke="#94a3b8" />
              <YAxis tick={{ fontSize: 11 }} stroke="#94a3b8" allowDecimals={false} />
              <Tooltip
                contentStyle={{
                  background: 'rgba(15,23,42,0.95)',
                  border: '1px solid rgba(148,163,184,0.3)',
                  borderRadius: 8,
                  fontSize: 12,
                  color: '#e2e8f0',
                }}
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {seriesMetrics.map((metric, index) => (
                <Line
                  key={metric}
                  type="monotone"
                  dataKey={metric}
                  name={humanize(metric)}
                  stroke={SERIES_COLORS[index % SERIES_COLORS.length]}
                  strokeWidth={2}
                  dot={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        )}
        {trendMayBeTruncated && (
          <p className="mt-2 text-sm text-[color:var(--portal-severity-warning-text)]" role="status">
            The trend reached the {TREND_MAX_ROWS.toLocaleString()}-row limit, so later periods may be missing. Narrow the date range or choose a longer interval.
          </p>
        )}
        <p className="mt-2 text-xs text-[var(--portal-standard-muted)]">
          Source: the usage service behind the Power Platform admin center Usage page, which Microsoft documents as a preview. Its API is not documented, so fields can change without notice.
        </p>
      </section>

      <section className="portal-card p-4">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="portal-section-title">{activeWorkload.label} usage detail</h2>
          <span className="text-xs text-(--portal-standard-muted)">
            {summary.data
              ? summary.data.count === null
                ? `${summaryRows.length.toLocaleString()} rows loaded (total not reported) · ${summary.data.dataset}`
                : `${summaryRows.length.toLocaleString()} of ${summary.data.count.toLocaleString()} rows · ${summary.data.dataset}`
              : ''}
          </span>
        </div>

        {summary.isLoading ? (
          <p role="status" className="text-sm text-(--portal-standard-muted)">Loading usage…</p>
        ) : summary.error ? (
          <p role="alert" className="text-sm text-(--portal-standard-danger-text)">
            {errorMessage(summary.error, `${activeWorkload.label} usage`)}
          </p>
        ) : summaryRows.length === 0 ? (
          <p className="text-sm text-(--portal-standard-muted)">
            No usage recorded for this period.
          </p>
        ) : (
          <>
            {ownerProblem ? (
              <p role="status" className="mb-3 text-sm text-(--portal-standard-warning-text)">
                {ownerProblem}
              </p>
            ) : null}
            <DataTable<SummaryRow>
            caption={`${activeWorkload.label} usage detail`}
            columns={tableColumns}
            rows={filteredSummaryRows}
            getRowKey={(row) => String(row.__rowIndex)}
            emptyMessage="No rows match the selected environment."
            toolbar={
              environmentColumn ? (
                <label className="flex flex-col gap-1 text-xs text-(--portal-standard-muted)">
                  Environment
                  <select
                    value={activeEnvironmentFilter}
                    onChange={(event) => setEnvironmentFilter(event.target.value)}
                    className="portal-input max-w-xs"
                  >
                    <option value="">All environments ({environmentOptions.length})</option>
                    {environmentOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : undefined
            }
            truncation={{
              // When the service omits a total, a full page is treated as possibly incomplete.
              complete: summary.data?.count == null
                ? summaryRows.length < top
                : summaryRows.length >= summary.data.count,
              shownCount: summaryRows.length,
              noun: 'rows',
              action: 'Sorting and the environment filter apply to the loaded rows only. Increase Rows to include more.',
            }}
          />
          </>
        )}
      </section>
    </div>
  )
}
