'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  BarChart,
} from 'recharts'
import { InformationCircleIcon } from '@heroicons/react/24/outline'

import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { describeCaughtClientError } from '@/lib/clientApiError'
import { flowIdsToResolve } from '@/lib/power-platform/environment-telemetry/flows'
import {
  MAX_FLOW_NAME_LOOKUPS,
  PROVIDER_LABELS,
  TIME_RANGES,
  type ComponentOption,
  type DestinationsPayload,
  type DrilldownPayload,
  type EnvironmentTelemetryRow,
  type ExceptionRow,
  type SectionResult,
  type SlowOperationRow,
  type TelemetryProvider,
  type TimeRangeId,
} from '@/lib/power-platform/environment-telemetry/types'

import AgentConnections from './AgentConnections'
import { buildFailingColumns, type FlowNameView } from './failingColumns'
import { FailureNotice, toFailure, type ClientFailure } from './failure'
import { ConfidenceTag, OriginTag, dash, formatInt, formatMs, formatPercent, rateClass } from './format'
import { useFlowNames } from './useFlowNames'

const ENDPOINT = '/api/power-platform/environment-telemetry'

const AXIS = { stroke: 'var(--portal-chart-axis)', tick: { fill: 'var(--portal-chart-text)', fontSize: 11 } } as const
const LEGEND_STYLE = { color: 'var(--portal-chart-text)', fontSize: 12 } as const

function formatBin(bin: string, range: TimeRangeId): string {
  const date = new Date(bin)
  if (Number.isNaN(date.getTime())) return bin
  return range === '30d'
    ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function when(value: string | null): string {
  if (!value) return dash
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? dash : date.toLocaleString()
}

function Card({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="portal-card p-4 sm:p-5">
      <h3 className="text-base font-semibold text-(--portal-standard-text)">{title}</h3>
      {description && <p className="mt-0.5 text-xs text-(--portal-standard-muted)">{description}</p>}
      <div className="mt-3">{children}</div>
    </section>
  )
}

function Kpi({ label, value, hint, valueClass }: { label: string; value: string; hint?: string; valueClass?: string }) {
  return (
    <div className="portal-card p-4">
      <p className="text-xs uppercase tracking-wide text-(--portal-standard-muted)">{label}</p>
      <p className={`mt-1 text-2xl font-bold ${valueClass ?? 'text-(--portal-standard-text)'}`}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-(--portal-standard-muted)">{hint}</p>}
    </div>
  )
}

function truncationOf(section: SectionResult<unknown>, noun: string) {
  return {
    complete: !section.truncated,
    shownCount: section.rows.length,
    noun,
    action: 'Narrow the time range, or open the resource in Azure Monitor Logs to see the rest.',
  }
}

function SectionNote({ section }: { section: SectionResult<unknown> }) {
  if (section.status === 'ok' || !section.note) return null
  return <p role="status" className="mb-2 text-xs text-(--portal-standard-muted)">{section.note}</p>
}

const exceptionColumns: DataTableColumn<ExceptionRow>[] = [
  { key: 'problem', header: 'Problem ID', sortable: true, sortValue: (r) => r.problemId, rowHeader: true, className: 'max-w-[240px]', cell: (r) => <span className="block truncate" title={r.problemId}>{r.problemId}</span> },
  { key: 'type', header: 'Type', sortable: true, sortValue: (r) => r.type, className: 'max-w-[200px] text-xs', cell: (r) => <span className="block truncate" title={r.type}>{r.type}</span> },
  { key: 'source', header: 'Plug-in / source', sortable: true, sortValue: (r) => r.source, className: 'max-w-[200px] text-xs', cell: (r) => r.source || dash },
  { key: 'entity', header: 'Table', sortable: true, sortValue: (r) => r.entityName, className: 'text-xs', cell: (r) => r.entityName || dash },
  { key: 'count', header: 'Count', numeric: true, sortable: true, sortValue: (r) => r.count, cell: (r) => formatInt(r.count) },
  { key: 'first', header: 'First seen', sortable: true, sortValue: (r) => r.firstSeen ?? '', exportValue: (r) => r.firstSeen ?? '', cell: (r) => when(r.firstSeen), className: 'whitespace-nowrap text-xs' },
  { key: 'last', header: 'Last seen', sortable: true, sortValue: (r) => r.lastSeen ?? '', exportValue: (r) => r.lastSeen ?? '', cell: (r) => when(r.lastSeen), className: 'whitespace-nowrap text-xs' },
  { key: 'message', header: 'Sample message (sanitized)', cell: (r) => <span className="block max-w-[320px] truncate text-xs" title={r.sampleMessage}>{r.sampleMessage || dash}</span>, exportValue: (r) => r.sampleMessage },
]

const slowColumns: DataTableColumn<SlowOperationRow>[] = [
  { key: 'kind', header: 'Kind', sortable: true, sortValue: (r) => r.kind, cell: (r) => (r.kind === 'api' ? 'Dataverse API' : 'Plug-in'), className: 'whitespace-nowrap text-xs' },
  { key: 'name', header: 'Operation', sortable: true, sortValue: (r) => r.name, rowHeader: true, className: 'max-w-[320px]', cell: (r) => <span className="block truncate" title={r.name}>{r.name}</span> },
  { key: 'calls', header: 'Calls', numeric: true, sortable: true, sortValue: (r) => r.calls, cell: (r) => formatInt(r.calls) },
  { key: 'failed', header: 'Failed', numeric: true, sortable: true, sortValue: (r) => r.failed, cell: (r) => formatInt(r.failed) },
  { key: 'p50', header: 'p50', numeric: true, sortable: true, sortValue: (r) => r.p50Ms, cell: (r) => formatMs(r.p50Ms) },
  { key: 'p95', header: 'p95', numeric: true, sortable: true, sortValue: (r) => r.p95Ms, cell: (r) => formatMs(r.p95Ms) },
  { key: 'p99', header: 'p99', numeric: true, sortable: true, sortValue: (r) => r.p99Ms, cell: (r) => formatMs(r.p99Ms) },
  { key: 'max', header: 'Max', numeric: true, sortable: true, sortValue: (r) => r.maxMs, cell: (r) => formatMs(r.maxMs) },
]

interface Props {
  row: EnvironmentTelemetryRow
  range: TimeRangeId
}

/** Errors and metrics for one environment, read from its destination with the signed-in user's token. */
export default function TelemetryDrilldown({ row, range }: Props) {
  const [chosenId, setChosenId] = useState<string | null>(null)
  const [chosenName, setChosenName] = useState<string | null>(null)
  const [options, setOptions] = useState<DestinationsPayload | null>(null)
  const [optionsLoading, setOptionsLoading] = useState(false)
  const [optionsFailure, setOptionsFailure] = useState<ClientFailure | null>(null)
  const [data, setData] = useState<DrilldownPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState<ClientFailure | null>(null)
  const [source, setSource] = useState<'all' | TelemetryProvider>('all')
  const controller = useRef<AbortController | null>(null)

  const canQuery = chosenId !== null || row.destinations.length > 0

  const load = useCallback(async () => {
    controller.current?.abort()
    if (!canQuery) {
      setData(null)
      setFailure(null)
      setLoading(false)
      return
    }
    const current = new AbortController()
    controller.current = current
    setLoading(true)
    setFailure(null)
    try {
      const response = await fetch(`${ENDPOINT}/drilldown`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ environmentId: row.environmentId, range, ...(chosenId ? { resourceId: chosenId } : {}) }),
        signal: current.signal,
      })
      const body: unknown = await response.json().catch(() => null)
      if (current.signal.aborted) return
      if (!response.ok) {
        setData(null)
        setFailure(toFailure(response.status, body, 'environment telemetry'))
        return
      }
      setData(body as DrilldownPayload)
    } catch (error) {
      if (current.signal.aborted) return
      setData(null)
      setFailure({ kind: 'failed', message: describeCaughtClientError(error, 'environment telemetry').message })
    } finally {
      if (controller.current === current) setLoading(false)
    }
  }, [canQuery, chosenId, range, row.environmentId])

  useEffect(() => {
    void load()
    return () => controller.current?.abort()
  }, [load])

  async function loadOptions() {
    setOptionsLoading(true)
    setOptionsFailure(null)
    try {
      const response = await fetch(`${ENDPOINT}/destinations`)
      const body: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        setOptionsFailure(toFailure(response.status, body, 'Application Insights resources'))
        return
      }
      setOptions(body as DestinationsPayload)
    } catch (error) {
      setOptionsFailure({ kind: 'failed', message: describeCaughtClientError(error, 'Application Insights resources').message })
    } finally {
      setOptionsLoading(false)
    }
  }

  const timeline = useMemo(() => {
    const byBin = new Map<string, { bin: string; label: string; Succeeded: number; Failed: number; Throttled: number }>()
    for (const point of data?.timeline.rows ?? []) {
      if (source !== 'all' && point.provider !== source) continue
      const entry = byBin.get(point.bin) ?? { bin: point.bin, label: formatBin(point.bin, range), Succeeded: 0, Failed: 0, Throttled: 0 }
      entry.Failed += point.failed
      entry.Succeeded += Math.max(0, point.operations - point.failed)
      entry.Throttled += point.throttled
      byBin.set(point.bin, entry)
    }
    return [...byBin.values()].sort((a, b) => a.bin.localeCompare(b.bin))
  }, [data, range, source])

  const latency = useMemo(
    () => (data?.summary.rows ?? [])
      .filter((summary) => summary.p50Ms !== null || summary.p95Ms !== null || summary.p99Ms !== null)
      .map((summary) => ({ name: PROVIDER_LABELS[summary.provider], p50: summary.p50Ms, p95: summary.p95Ms, p99: summary.p99Ms })),
    [data],
  )

  const hasThrottling = timeline.some((point) => point.Throttled > 0)
  const chosenOption: ComponentOption | undefined = options?.components.find((component) => component.resourceId === chosenId)
  const discovered = row.destinations[0] ?? null
  const destinationName = data?.destination.name ?? chosenOption?.name ?? chosenName ?? (chosenId ? null : discovered?.name ?? null)
  const destinationOrigin = data ? data.destination.origin : chosenId ? 'chosen' : discovered?.origin ?? null

  // Flow names resolve after the telemetry has rendered; the table shows IDs until (and unless) they arrive.
  const flowTargets = useMemo(() => {
    const { ids, overLimit } = flowIdsToResolve(data?.failingOperations.rows ?? [], MAX_FLOW_NAME_LOOKUPS)
    return { lookup: ids.length ? { environmentId: row.environmentId, flowIds: ids } : null, overLimit }
  }, [data, row.environmentId])
  const flowNames = useFlowNames(flowTargets.lookup)
  const flowNameView = useMemo<FlowNameView>(
    () => ({ names: flowNames.names, loading: flowNames.loading, failed: flowNames.failed, overLimit: flowTargets.overLimit }),
    [flowNames, flowTargets],
  )
  const failingColumns = useMemo(() => buildFailingColumns(flowNameView), [flowNameView])
  const showsFlows = flowTargets.lookup !== null

  function choose(resourceId: string | null, name: string | null) {
    setChosenId(resourceId)
    setChosenName(name)
    setData(null)
  }

  return (
    <div className="space-y-4">
      <section className="portal-card p-4 sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-(--portal-standard-text) [overflow-wrap:anywhere]">{row.displayName}</h2>
            <p className="mt-1 text-sm text-(--portal-standard-muted)">
              {destinationOrigin ? (
                <>
                  Reading{' '}
                  <span className="font-medium text-(--portal-standard-text)">{destinationName ?? 'the resource you chose'}</span>{' '}
                  <OriginTag origin={destinationOrigin} />
                </>
              ) : (
                'No Application Insights destination was found for this environment.'
              )}
            </p>
            {row.exports.length > 0 && (
              <ul aria-label="Data export packages" className="mt-2 flex flex-wrap gap-2 text-xs">
                {row.exports.map((entry, index) => {
                  const notConnected = entry.scenarios.filter((scenario) => !/^connected$/i.test(scenario.state))
                  return (
                    <li key={`${entry.provider}-${index}`} className="rounded border border-(--portal-standard-border) px-2 py-1 text-(--portal-standard-muted)">
                      <span className="font-medium text-(--portal-standard-text)">{entry.provider === 'other' ? entry.label : PROVIDER_LABELS[entry.provider]}</span>
                      {': '}
                      {notConnected.length
                        ? `${notConnected.length} of ${entry.scenarios.length} scenarios not connected`
                        : entry.scenarios.length ? 'all scenarios connected' : 'no scenario status reported'}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          <div className="w-full lg:w-80">
            {options ? (
              <>
                <label htmlFor="et-resource" className="mb-1 block text-xs font-medium text-(--portal-standard-text)">
                  Query a specific Application Insights resource
                </label>
                <select
                  id="et-resource"
                  value={chosenId ?? ''}
                  onChange={(event) => {
                    const picked = options.components.find((component) => component.resourceId === event.target.value)
                    choose(event.target.value || null, picked?.name ?? null)
                  }}
                  className="w-full rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                >
                  <option value="">{row.destinations.length ? 'Use the discovered destination' : 'Choose a resource…'}</option>
                  {chosenId && !chosenOption && <option value={chosenId}>{chosenName ?? 'The resource you chose'}</option>}
                  {options.components.map((component) => (
                    <option key={component.resourceId} value={component.resourceId}>
                      {component.name} · {component.resourceGroup}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-(--portal-standard-muted)">
                  Held in this view only; nothing is saved.
                  {options.truncated ? ' The list is capped, so some resources are not shown.' : ''}
                </p>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void loadOptions()}
                disabled={optionsLoading}
                className="portal-btn text-sm"
              >
                {optionsLoading ? 'Loading resources…' : 'Choose a different resource'}
              </button>
            )}
            {optionsFailure && <div className="mt-2"><FailureNotice failure={optionsFailure} onRetry={() => void loadOptions()} busy={optionsLoading} /></div>}
          </div>
        </div>
      </section>

      <AgentConnections
        environmentId={row.environmentId}
        chosenId={chosenId}
        onChoose={(resourceId, name) => choose(resourceId, name)}
      />

      {!canQuery && (
        <div role="status" className="portal-card flex gap-2 p-4 text-sm text-(--portal-standard-muted)">
          <InformationCircleIcon className="h-5 w-5 shrink-0 text-(--portal-standard-info-text)" aria-hidden="true" />
          <p>{row.reason ?? 'No destination was found.'} Choose a resource above to query it for this environment.</p>
        </div>
      )}

      {loading && !data && <div className="portal-card p-6 text-sm text-(--portal-standard-muted)" role="status">Querying Application Insights…</div>}
      {failure && <FailureNotice failure={failure} onRetry={() => void load()} busy={loading} />}

      {data && (
        <>
          {data.partialAccess && (
            <div role="status" className="portal-card border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) p-3 text-xs text-(--portal-standard-warning-text)">
              Azure Monitor withheld {data.partialAccess.deniedTables.join(', ')} for your account, so the figures below are incomplete.
            </div>
          )}

          <SectionNote section={data.summary} />
          {data.summary.rows.length === 0 && data.summary.status === 'ok' ? (
            <div role="status" className="portal-card p-4 text-sm text-(--portal-standard-muted)">
              No Dataverse requests, flow runs, or agent turns were found for this environment in the {TIME_RANGES[range].label.toLowerCase()}.
              What appears here depends on which telemetry this environment exports.
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {data.summary.rows.map((summary) => (
                <Kpi
                  key={summary.provider}
                  label={PROVIDER_LABELS[summary.provider]}
                  value={`${formatInt(summary.operations)} ops`}
                  valueClass={rateClass(summary.errorRatePct)}
                  hint={`${formatPercent(summary.errorRatePct)} failed (${formatInt(summary.failed)})${summary.p95Ms !== null ? ` · p95 ${formatMs(summary.p95Ms)}` : ''}${summary.throttled ? ` · ${formatInt(summary.throttled)} throttled (429)` : ''}`}
                />
              ))}
            </div>
          )}

          <div className="grid gap-4 xl:grid-cols-3">
            <div className="xl:col-span-2">
              <Card
                title="Volume and failures over time"
                description="Operations per interval, split by outcome. Throttled requests (HTTP 429) are drawn as a line."
              >
                <div className="mb-2 flex items-center gap-2">
                  <label htmlFor="et-source" className="text-xs font-medium text-(--portal-standard-text)">Source</label>
                  <select
                    id="et-source"
                    value={source}
                    onChange={(event) => setSource(event.target.value as typeof source)}
                    className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                  >
                    <option value="all">All sources</option>
                    {data.summary.rows.map((summary) => (
                      <option key={summary.provider} value={summary.provider}>{PROVIDER_LABELS[summary.provider]}</option>
                    ))}
                  </select>
                </div>
                <SectionNote section={data.timeline} />
                {timeline.length === 0 ? (
                  <p className="py-8 text-center text-sm text-(--portal-standard-muted)">No telemetry in this window for the selected source.</p>
                ) : (
                  <div role="img" aria-label={`Operations per interval over the ${TIME_RANGES[range].label.toLowerCase()}, split into succeeded and failed. The same data is in the tables below.`} className="h-[260px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={timeline} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--portal-chart-grid)" />
                        <XAxis dataKey="label" {...AXIS} minTickGap={24} />
                        <YAxis {...AXIS} allowDecimals={false} width={48} />
                        <Tooltip />
                        <Legend wrapperStyle={LEGEND_STYLE} />
                        <Bar dataKey="Succeeded" stackId="ops" fill="var(--portal-chart-blue)" />
                        <Bar dataKey="Failed" stackId="ops" fill="var(--portal-chart-outcome-failed)" />
                        {hasThrottling && <Line type="monotone" dataKey="Throttled" stroke="var(--portal-chart-outcome-in-progress)" strokeWidth={2} dot={false} name="Throttled (429)" />}
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </Card>
            </div>

            <Card title="Latency percentiles" description="Request and turn duration by source. Durations are not comparable across sources.">
              {latency.length === 0 ? (
                <p className="py-8 text-center text-sm text-(--portal-standard-muted)">No duration data in this window.</p>
              ) : (
                <div role="img" aria-label="Latency percentiles p50, p95, and p99 by source." className="h-[260px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={latency} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--portal-chart-grid)" />
                      <XAxis dataKey="name" {...AXIS} />
                      <YAxis {...AXIS} width={56} unit=" ms" />
                      <Tooltip />
                      <Legend wrapperStyle={LEGEND_STYLE} />
                      <Bar dataKey="p50" fill="var(--portal-chart-green)" />
                      <Bar dataKey="p95" fill="var(--portal-chart-blue)" />
                      <Bar dataKey="p99" fill="var(--portal-chart-purple)" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Card>
          </div>

          <Card title="Top failing operations" description="Dataverse API operations, flows (by name when Power Automate returns it, always with the flow ID), and agents with failures, most failures first.">
            <SectionNote section={data.failingOperations} />
            {showsFlows && (
              <p role="status" className="mb-2 text-xs text-(--portal-standard-muted)">
                Flow names are looked up separately in Power Automate as you <ConfidenceTag confidence="undocumented" /> and can be missing;
                the flow ID is always shown.{flowNames.note ? ` ${flowNames.note}` : ''}
              </p>
            )}
            <DataTable
              caption="Top failing operations"
              columns={failingColumns}
              rows={data.failingOperations.rows}
              getRowKey={(r) => `${r.provider}|${r.operation}`}
              defaultSort={{ key: 'failed', direction: 'desc' }}
              exportFileName="environment-telemetry-failing-operations"
              emptyMessage={data.summary.rows.length ? 'No failed operations in this window.' : 'No telemetry in this window.'}
              truncation={truncationOf(data.failingOperations, 'operations')}
              state={data.failingOperations.status === 'unavailable' ? 'error' : undefined}
              errorMessage={data.failingOperations.note}
            />
          </Card>

          <Card
            title="Exceptions"
            description="Dataverse plug-in and SDK exceptions grouped by problem ID. Messages are truncated and sanitized but can still contain tenant data, so this view is for administrators."
          >
            <SectionNote section={data.exceptions} />
            <DataTable
              caption="Dataverse exceptions"
              columns={exceptionColumns}
              rows={data.exceptions.rows}
              getRowKey={(r) => `${r.problemId}|${r.type}|${r.source}|${r.entityName}`}
              defaultSort={{ key: 'count', direction: 'desc' }}
              exportFileName="environment-telemetry-exceptions"
              emptyMessage={data.exceptions.status === 'skipped' ? (data.exceptions.note ?? 'Not applicable.') : 'No exceptions in this window.'}
              truncation={truncationOf(data.exceptions, 'exception groups')}
              state={data.exceptions.status === 'unavailable' ? 'error' : undefined}
              errorMessage={data.exceptions.note}
            />
          </Card>

          <Card title="Slowest operations" description="Dataverse API operations and plug-ins with at least five calls, slowest by p95 first.">
            <SectionNote section={data.slowOperations} />
            <DataTable
              caption="Slowest operations"
              columns={slowColumns}
              rows={data.slowOperations.rows}
              getRowKey={(r) => `${r.kind}|${r.name}`}
              defaultSort={{ key: 'p95', direction: 'desc' }}
              exportFileName="environment-telemetry-slow-operations"
              emptyMessage="No operation had enough calls to rank in this window."
              truncation={truncationOf(data.slowOperations, 'operations')}
              state={data.slowOperations.status === 'unavailable' ? 'error' : undefined}
              errorMessage={data.slowOperations.note}
            />
          </Card>
        </>
      )}
    </div>
  )
}
