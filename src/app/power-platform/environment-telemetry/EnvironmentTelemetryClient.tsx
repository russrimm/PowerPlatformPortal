'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { InformationCircleIcon, SignalIcon } from '@heroicons/react/24/outline'

import PageHeader from '@/app/components/PageHeader'
import PartialResultsBanner from '@/app/components/PartialResultsBanner'
import { TableSkeleton } from '@/app/components/Skeleton'
import { describeCaughtClientError } from '@/lib/clientApiError'
import {
  DEFAULT_TIME_RANGE,
  DEGRADED_ERROR_RATE_PCT,
  MIN_OPERATIONS_FOR_RATE,
  TIME_RANGES,
  TIME_RANGE_IDS,
  type OverviewPayload,
  type TimeRangeId,
} from '@/lib/power-platform/environment-telemetry/types'

import { FailureNotice, toFailure, type ClientFailure } from './failure'
import OverviewTable from './OverviewTable'
import TelemetryDrilldown from './TelemetryDrilldown'

const OVERVIEW_ENDPOINT = '/api/power-platform/environment-telemetry/overview'

export default function EnvironmentTelemetryClient() {
  const [range, setRange] = useState<TimeRangeId>(DEFAULT_TIME_RANGE)
  const [overview, setOverview] = useState<OverviewPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<ClientFailure | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const controller = useRef<AbortController | null>(null)
  const detailRef = useRef<HTMLElement | null>(null)

  const load = useCallback(async (refresh: boolean) => {
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    setLoading(true)
    setFailure(null)
    try {
      const response = await fetch(`${OVERVIEW_ENDPOINT}?range=${range}${refresh ? '&refresh=true' : ''}`, { signal: current.signal })
      const body: unknown = await response.json().catch(() => null)
      if (current.signal.aborted) return
      if (!response.ok) {
        setFailure(toFailure(response.status, body, 'environment telemetry'))
        return
      }
      setOverview(body as OverviewPayload)
    } catch (error) {
      if (current.signal.aborted) return
      setFailure({ kind: 'failed', message: describeCaughtClientError(error, 'environment telemetry').message })
    } finally {
      if (controller.current === current) setLoading(false)
    }
  }, [range])

  useEffect(() => {
    void load(false)
    return () => controller.current?.abort()
  }, [load])

  const basis = overview?.discovery.basis ?? 'observed'
  const selected = useMemo(
    () => overview?.rows.find((row) => row.environmentId === selectedId) ?? null,
    [overview, selectedId],
  )

  useEffect(() => {
    if (selectedId) detailRef.current?.focus()
  }, [selectedId])

  const rows = overview?.rows ?? []
  const stale = Boolean(failure && overview)

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Power Platform"
        title="Environment telemetry"
        icon={SignalIcon}
        accent="teal"
        description="Errors and metrics from the Application Insights resource each environment reports to: Dataverse API calls and plug-ins, cloud flow runs, and Copilot Studio agent turns. Read-only; queries run as you."
        scope={overview ? `Loaded ${overview.environmentsLoaded} of ${overview.environmentsTotal} environments` : undefined}
        updatedAt={overview?.generatedAt ?? null}
        stale={stale}
        onRefresh={() => load(true)}
        refreshing={loading}
      />

      <div className="portal-card flex flex-col gap-3 p-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <label htmlFor="et-range" className="mb-1 block text-xs font-medium text-(--portal-standard-text)">Time range</label>
          <select
            id="et-range"
            value={range}
            onChange={(event) => setRange(event.target.value as TimeRangeId)}
            className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
          >
            {TIME_RANGE_IDS.map((id) => <option key={id} value={id}>{TIME_RANGES[id].label}</option>)}
          </select>
        </div>
        <p className="flex max-w-3xl gap-2 text-xs text-(--portal-standard-muted)">
          <InformationCircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-(--portal-standard-info-text)" aria-hidden="true" />
          <span>
            Signals depend on what each environment exports; a missing signal is shown as missing, never as zero. Cloud flow and Copilot
            Studio export are previews that need a managed environment. Degraded means at least {DEGRADED_ERROR_RATE_PCT}% of{' '}
            {MIN_OPERATIONS_FOR_RATE}+ operations failed, or an export scenario is not connected.
          </span>
        </p>
      </div>

      {failure && <FailureNotice failure={failure} onRetry={() => void load(true)} busy={loading} />}

      {overview && (
        <>
          <DiscoveryNotice discovery={overview.discovery} />
          <PartialResultsBanner
            complete={overview.environmentsLoaded >= overview.environmentsTotal}
            shownCount={overview.environmentsLoaded}
            noun="environments"
            action="Environments with a Data export package are listed first."
          />
        </>
      )}

      {loading && !overview ? (
        <div role="status" aria-label="Loading environment telemetry"><TableSkeleton rows={6} cols={6} /></div>
      ) : overview ? (
        <OverviewTable rows={rows} basis={basis} selectedId={selectedId} onSelect={setSelectedId} loading={loading} />
      ) : null}

      {selected && (
        <section ref={detailRef} tabIndex={-1} aria-label={`Telemetry details for ${selected.displayName}`} className="space-y-4 outline-none">
          <TelemetryDrilldown key={selected.environmentId} row={selected} range={range} />
        </section>
      )}
      {!selected && overview && rows.length > 0 && (
        <p className="text-sm text-(--portal-standard-muted)">Select an environment to see its errors, latency, and failing operations.</p>
      )}
    </div>
  )
}

function DiscoveryNotice({ discovery }: { discovery: OverviewPayload['discovery'] }) {
  const fromExport = discovery.basis === 'dataExport'
  return (
    <div role="status" className="portal-card border border-(--portal-standard-border) p-4 text-sm text-(--portal-standard-text)">
      <p className="font-medium">
        {fromExport ? 'Destinations come from the Data export packages configured in the Power Platform admin center.' : 'Destinations are inferred from telemetry you can read.'}
      </p>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-xs text-(--portal-standard-muted)">
        <li>
          Data export lookup (undocumented service): {discovery.dataExport.note}
        </li>
        {discovery.observed && (
          <li>
            Observed (Azure Resource Graph and Azure Monitor Logs): {discovery.observed.note}
            {discovery.observed.componentsFailed > 0 && ` ${discovery.observed.componentsFailed} of ${discovery.observed.componentsScanned} resources could not be read.`}
          </li>
        )}
      </ul>
    </div>
  )
}
