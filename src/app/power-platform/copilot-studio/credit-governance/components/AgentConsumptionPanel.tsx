'use client'

import { ArrowPathIcon } from '@heroicons/react/24/outline'
import { useEffect, useMemo, useState } from 'react'

import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { readError } from '../governance'

/**
 * Per-agent Copilot Credit consumption, sourced from the Copilot Studio
 * regional gateway's `analytics/billing/summary` operation — the same figure
 * the maker portal shows on an agent's billing view.
 *
 * The daily series renders as a real table with a bar drawn inside each
 * row, rather than a canvas chart, so the numbers are readable by a screen
 * reader without a parallel text alternative.
 */

export interface ConsumptionAgent {
  botid: string
  name: string
  environmentId: string
  environmentDisplayName: string
  createdon?: string
}

interface ConsumptionPoint {
  timestamp: string
  value: number
}

interface LimitDetails {
  limit: number | null
  usage: number | null
  status: string | null
  agentStoppedByTenant: boolean | null
  agentStoppedByLimit: boolean | null
}

interface Consumption {
  totalCredits: number | null
  overTime: ConsumptionPoint[]
  breakdownByFeature: Array<{ label: string; count: number }>
  limitDetails: LimitDetails | null
}

const WINDOW_OPTIONS = [
  { days: 7, label: 'Last 7 days' },
  { days: 30, label: 'Last 30 days' },
  { days: 90, label: 'Last 90 days' },
] as const

const creditFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const dayFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })

/** Midnight UTC, `offsetDays` from today. Matches how the maker portal bounds the window. */
function utcDayBoundary(offsetDays: number): string {
  const date = new Date()
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCDate(date.getUTCDate() + offsetDays)
  return date.toISOString()
}

export default function AgentConsumptionPanel({ agent, revision = 0 }: { agent: ConsumptionAgent | null; revision?: number }) {
  const [windowDays, setWindowDays] = useState<number>(7)
  const [consumption, setConsumption] = useState<Consumption | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      if (!agent) {
        setConsumption(null)
        setError(null)
        setLoading(false)
        return
      }
      setLoading(true)
      setConsumption(null)
      setError(null)
      try {
        const query = new URLSearchParams({
          startTime: utcDayBoundary(1 - windowDays),
          // Exclusive upper bound: tomorrow's midnight includes everything today.
          endTime: utcDayBoundary(1),
        })
        if (agent.createdon) query.set('botCreateDate', agent.createdon)

        const response = await fetch(
          `/api/power-platform/licensing/copilot-governance/consumption/${encodeURIComponent(agent.environmentId)}/${encodeURIComponent(agent.botid)}?${query.toString()}`,
          { signal: controller.signal }
        )
        if (!response.ok) throw new Error(await readError(response))
        const body = await response.json() as Consumption
        if (!controller.signal.aborted) setConsumption(body)
      } catch (loadError) {
        if (controller.signal.aborted) return
        setConsumption(null)
        setError(loadError instanceof Error ? loadError.message : 'Unable to load credit consumption')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [agent, windowDays, refresh, revision])

  const peak = consumption?.overTime.reduce((max, point) => Math.max(max, point.value), 0) ?? 0
  const dailyColumns = useMemo<DataTableColumn<ConsumptionPoint>[]>(() => [
    {
      key: 'day',
      header: 'Day',
      rowHeader: true,
      sortable: true,
      sortValue: (point) => {
        const parsed = Date.parse(point.timestamp)
        return Number.isNaN(parsed) ? point.timestamp : parsed
      },
      exportValue: (point) => point.timestamp,
      className: 'whitespace-nowrap',
      cell: (point) => {
        const parsed = Date.parse(point.timestamp)
        return Number.isNaN(parsed) ? point.timestamp : dayFormatter.format(parsed)
      },
    },
    {
      key: 'credits',
      header: 'Credits',
      numeric: true,
      sortable: true,
      sortValue: (point) => point.value,
      cell: (point) => creditFormatter.format(point.value),
    },
    {
      key: 'relative',
      header: 'Relative consumption',
      headerVisuallyHidden: true,
      exportable: false,
      width: '50%',
      cell: (point) => (
        <div className="h-2 w-full rounded-full" aria-hidden="true">
          <div
            className="h-2 rounded-full bg-current opacity-70"
            style={{ width: peak > 0 ? `${(point.value / peak) * 100}%` : '0%' }}
          />
        </div>
      ),
    },
  ], [peak])
  const limit = consumption?.limitDetails
  const reportedLimit = limit?.status === 'NoLimit' ? 'No limit set'
    : limit?.limit != null ? creditFormatter.format(limit.limit) : 'Not reported'

  return (
    <section className="portal-card min-w-0 rounded-xl border p-4 sm:p-6" aria-labelledby="agent-consumption">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 id="agent-consumption" className="text-lg font-semibold">Reported credit consumption</h3>
          <p className="mt-1 text-sm leading-6">
            Usage reported by Copilot Studio, separate from allocated capacity.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-sm">
            <span className="mb-2 block">Reporting window</span>
            <select
              className="portal-input min-h-11 px-3 py-2"
              value={windowDays}
              onChange={(event) => setWindowDays(Number(event.target.value))}
              disabled={!agent || loading}
            >
              {WINDOW_OPTIONS.map((option) => (
                <option key={option.days} value={option.days}>{option.label}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="portal-btn portal-btn-secondary"
            onClick={() => setRefresh((value) => value + 1)}
            disabled={!agent || loading}
          >
            <ArrowPathIcon className="size-4" aria-hidden="true" />
            Refresh consumption
          </button>
        </div>
      </div>

      <div>
        {loading && <p className="mt-4 text-sm" role="status">Loading reported consumption…</p>}
        {!agent && (
          <p className="mt-5 text-sm">Select a harness agent above to see its credit consumption.</p>
        )}

        {agent && error && (
          <p className="mt-5 text-sm" role="alert">{error} Use Refresh consumption to retry.</p>
        )}

        {agent && !error && !loading && consumption && (
          <>
            <dl className="mt-6 grid gap-5 border-y border-[var(--portal-standard-border)] py-5 sm:grid-cols-2">
              <div>
                <dt className="text-sm">Credits consumed</dt>
                <dd className="mt-1 text-3xl font-semibold tabular-nums">
                  {consumption.totalCredits == null ? 'Not reported' : creditFormatter.format(consumption.totalCredits)}
                </dd>
              </div>
              <div>
                <dt className="text-sm">Agent limit</dt>
                <dd className="mt-1 text-2xl font-semibold tabular-nums">
                  {reportedLimit}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-sm">Enforcement</dt>
                <dd className="mt-1 text-sm font-semibold">
                  {limit?.agentStoppedByLimit
                      ? 'Stopped — agent reached its limit'
                      : limit?.agentStoppedByTenant
                        ? 'Stopped by tenant'
                        : limit?.agentStoppedByLimit === false && limit?.agentStoppedByTenant === false
                          ? 'No stop reported' : 'Not reported'}
                </dd>
              </div>
            </dl>

            {consumption.overTime.length > 0 && (
              <details className="mt-5">
                <summary className="cursor-pointer py-2 text-sm font-semibold">Daily breakdown ({consumption.overTime.length} reported days)</summary>
                <DataTable<ConsumptionPoint>
                  className="mt-5"
                  caption={`Daily Copilot Credit consumption (UTC) for ${agent.name} in ${agent.environmentDisplayName}`}
                  captionVisuallyHidden={false}
                  columns={dailyColumns}
                  rows={consumption.overTime}
                  getRowKey={(point) => point.timestamp}
                  scrollRegion={{ label: 'Daily credit consumption', maxHeight: '20rem' }}
                />
              </details>
            )}
            {consumption.overTime.length === 0 && <p className="mt-5 text-sm">No daily breakdown was reported for this window.</p>}

            {consumption.breakdownByFeature.length > 0 && (
              <p className="mt-4 text-sm">
                By feature:{' '}
                {consumption.breakdownByFeature
                  .map((entry) => `${entry.label} ${creditFormatter.format(entry.count)}`)
                  .join(' · ')}
              </p>
            )}

            <p className="mt-4 text-sm">
              Copilot Studio does not document this reporting endpoint, so treat these figures as
              directional. Reconcile against the Power Platform admin center before billing on them.
            </p>
          </>
        )}
      </div>
    </section>
  )
}
