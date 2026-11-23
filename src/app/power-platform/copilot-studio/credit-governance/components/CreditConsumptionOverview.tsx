'use client'

import dynamic from 'next/dynamic'
import { useMemo, useState } from 'react'

import {
  buildCreditChartModel, buildFeatureCreditSummary, formatCredits, MAX_CHART_ENVIRONMENTS,
} from '@/lib/copilot-studio/licensingReportChart'
import type { LicensingReportPreview, LicensingReportRequest } from '@/lib/copilot-studio/licensingReportContracts'

// Charts are lazy-loaded so recharts stays out of the credit-governance bundle.
function ChartLoading({ height }: { height: number }) {
  return <div role="status" className="flex items-center justify-center text-sm" style={{ height }}>Loading chart...</div>
}
const DailyCreditChart = dynamic(() => import('./LicensingReportCharts').then(m => m.DailyCreditChart), {
  ssr: false, loading: () => <ChartLoading height={288} />,
})
const EnvironmentCreditChart = dynamic(() => import('./LicensingReportCharts').then(m => m.EnvironmentCreditChart), {
  ssr: false, loading: () => <ChartLoading height={288} />,
})

function Swatch({ className }: { className: string }) {
  return <span aria-hidden="true" className={`mr-2 inline-block size-3 rounded-sm ${className}`} />
}

export default function CreditConsumptionOverview({ preview, requested }: {
  preview: LicensingReportPreview
  requested: LicensingReportRequest
}) {
  const model = useMemo(
    () => buildCreditChartModel(preview, requested.granularity, requested),
    [preview, requested],
  )
  if (requested.reportName === 'FeatureDetailsPerResource') return <FeatureCreditOverview preview={preview} />
  if (!model) {
    return (
      <section aria-labelledby="credit-consumption-title" className="space-y-2">
        <h3 id="credit-consumption-title" className="text-lg font-semibold">Copilot Credit consumption</h3>
        <p role="status" className="text-sm">
          A consumption chart is not available for this report: it has no rows or is missing the environment or consumed-credit columns.
          Nothing is assumed to be zero. Use the table below or download the original file.
        </p>
      </section>
    )
  }

  const { totals, environments, daily, peakDay } = model
  const range = `${requested.startDate} through ${requested.endDate} (UTC)`
  const environmentHeight = Math.max(240, environments.length * 36 + 80)
  const missingDays = model.granularity === 'Daily' && model.expectedDays !== null && daily.length < model.expectedDays
  const nothingConsumed = totals.total === 0
  const totalsSummary = `Prepaid ${formatCredits(totals.prepaid)} credits and pay-as-you-go ${formatCredits(totals.payg)} credits`
  const dailyLabel = `Stacked bar chart of daily Copilot Credit consumption, ${range}. ${totalsSummary}.` +
    (peakDay ? ` Highest day ${peakDay.date} with ${formatCredits(peakDay.total)} credits.` : '') +
    ' The full values are in the report table below.'
  const environmentTop = environments.find(item => !item.combined)
  const environmentLabel = `Horizontal stacked bar chart of Copilot Credit consumption by environment, ${range}. ` +
    `${model.environmentCount} environments${model.combinedEnvironmentCount ? `, showing the top ${MAX_CHART_ENVIRONMENTS}` : ''}.` +
    (environmentTop ? ` Highest: ${environmentTop.label} with ${formatCredits(environmentTop.total)} credits.` : '') +
    ' The full values are in the report table below.'

  return (
    <section aria-labelledby="credit-consumption-title" className="min-w-0 space-y-4">
      <div>
        <h3 id="credit-consumption-title" className="text-lg font-semibold">Copilot Credit consumption</h3>
        <p className="mt-1 text-sm">
          Credits consumed {range}, summed across every environment, entitlement, and billing policy in this report.
          Charts round values for display; the table keeps the original decimal text.
        </p>
      </div>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="portal-card min-w-0 rounded-lg border p-3">
          <dt className="flex items-center text-sm"><Swatch className="bg-(--portal-chart-blue)" />Prepaid consumed</dt>
          <dd className="mt-1 text-2xl font-semibold tabular-nums">{formatCredits(totals.prepaid)}</dd>
        </div>
        <div className="portal-card min-w-0 rounded-lg border p-3">
          <dt className="flex items-center text-sm"><Swatch className="bg-(--portal-chart-magenta)" />Pay-as-you-go consumed</dt>
          <dd className="mt-1 text-2xl font-semibold tabular-nums">{formatCredits(totals.payg)}</dd>
        </div>
        <div className="portal-card min-w-0 rounded-lg border p-3">
          <dt className="text-sm">Total consumed</dt>
          <dd className="mt-1 text-2xl font-semibold tabular-nums">{formatCredits(totals.total)}</dd>
        </div>
        <div className="portal-card min-w-0 rounded-lg border p-3">
          <dt className="text-sm">Environments with rows</dt>
          <dd className="mt-1 text-2xl font-semibold tabular-nums">{model.environmentCount}</dd>
        </div>
      </dl>
      {nothingConsumed ? (
        <p role="status" className="text-sm">No prepaid or pay-as-you-go consumption is reported for this range.</p>
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-2">
          {daily.length > 0 && (
            <figure className="min-w-0">
              <figcaption className="mb-2 text-sm font-semibold">Daily consumption (credits, UTC)</figcaption>
              <div role="img" aria-label={dailyLabel} className="h-72 min-w-0"><DailyCreditChart data={daily} /></div>
            </figure>
          )}
          <figure className="min-w-0">
            <figcaption className="mb-2 text-sm font-semibold">
              Consumption by environment{model.combinedEnvironmentCount ? ` (top ${MAX_CHART_ENVIRONMENTS})` : ''}
            </figcaption>
            <div role="img" aria-label={environmentLabel} className="min-w-0" style={{ height: environmentHeight }}>
              <EnvironmentCreditChart data={environments} />
            </div>
          </figure>
        </div>
      )}
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {missingDays && (
          <li>The report has rows for {daily.length} of {model.expectedDays} days in the requested range. Days without rows are not drawn and are not assumed to be zero.</li>
        )}
        {model.combinedEnvironmentCount > 0 && (
          <li>The chart shows the {MAX_CHART_ENVIRONMENTS} environments with the most consumption; {model.combinedEnvironmentCount} others are combined into one bar. The table lists every environment.</li>
        )}
        <li>Allocated capacity-pack credits are not summed across dates or environments. They remain in the table for daily reports.</li>
      </ul>
    </section>
  )
}

function FeatureCreditOverview({ preview }: { preview: LicensingReportPreview }) {
  const [threshold, setThreshold] = useState('1000')
  const value = threshold.trim() ? Number(threshold) : NaN
  const summary = useMemo(() => buildFeatureCreditSummary(preview, value), [preview, value])
  return (
    <section className="space-y-3" aria-labelledby="feature-credit-title">
      <h3 id="feature-credit-title" className="text-lg font-semibold">Feature credit consumption</h3>
      <p className="text-sm">Billed and nonbilled classifications are not prepaid and pay-as-you-go funding. Totals sum only the rows in this report, not allocations or user counts.</p>
      {summary ? <dl className="grid gap-3 sm:grid-cols-3">
        <div className="portal-card rounded-lg border p-3"><dt>Billed credits</dt><dd className="text-2xl font-semibold">{formatCredits(summary.billed)}</dd></div>
        <div className="portal-card rounded-lg border p-3"><dt>Nonbilled credits</dt><dd className="text-2xl font-semibold">{formatCredits(summary.nonBilled)}</dd></div>
        <div className="portal-card rounded-lg border p-3"><dt>Total reported credits</dt><dd className="text-2xl font-semibold">{formatCredits(summary.total)}</dd></div>
      </dl> : <p role="status">No consumption summary is available for these rows or this threshold. Nothing is assumed to be zero.</p>}
      <label className="block text-sm">High-usage row threshold (credits, strictly greater than)
        <input type="number" min="0" step="any" value={threshold} onChange={event => setThreshold(event.target.value)}
          className="portal-input mt-1 min-h-11" />
      </label>
      {summary && <p className="text-sm">{summary.resourceCount} identified resources (environment plus resource ID).
        {' '}{summary.highUsageRows.length} rows exceed {formatCredits(value)} credits. Each row is evaluated independently; two 600-credit rows for one agent do not exceed a 1,000-credit row threshold.</p>}
      {summary && summary.highUsageRows.length > 0 && <p className="text-sm">
        High-usage report row numbers (first 50): {summary.highUsageRows.slice(0, 50).map(index => index + 1).join(', ')}. Match these against the full table below.
      </p>}
    </section>
  )
}
