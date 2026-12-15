'use client'

import { ArrowTopRightOnSquareIcon, KeyIcon } from '@heroicons/react/24/outline'
import { usePathname, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'

import PageHeader from '@/app/components/PageHeader'
import ActiveTenantLabel from '@/app/components/ActiveTenantLabel'
import ChipList from '@/components/ui/chip-list'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { LoadErrorNotice, describeLoadError, loadJson, type LoadError } from '@/components/ui/load-error-notice'
import {
  FILTER_LABELS,
  FLAG_LABELS,
  POWER_AUTOMATE_ACTIVITY_TEXT,
  POWER_PLATFORM_ADMIN_CENTER_URL,
  accountText,
  confidenceLabel,
  filterRows,
  flagsText,
  formatDays,
  licenseNames,
  licenseSourceText,
  powerAppsActivityText,
  signInText,
  statusLabel,
  type ReclamationFilter,
} from '@/lib/power-platform/license-reclamation/present'
import { isReclamationReport } from '@/lib/power-platform/license-reclamation/report-shape'
import { TIER_LABELS } from '@/lib/power-platform/license-reclamation/sku-catalog'
import type {
  ReclamationReport,
  ReclamationRow,
  ReclamationSkuBreakdown,
} from '@/lib/power-platform/license-reclamation/types'
import { RECLAMATION_DAYS_DEFAULT, parseReclamationDays } from '@/lib/schemas/power-platform-license-reclamation'

import PeriodControl from './PeriodControl'
import ReclamationDetailsDrawer from './ReclamationDetailsDrawer'
import SourcesPanel from './SourcesPanel'

const SUBJECT = 'license reclamation'
const FILTERS = Object.keys(FILTER_LABELS) as ReclamationFilter[]
const CONFIDENCE_RANK: Record<ReclamationRow['confidence'], number> = { high: 3, medium: 2, low: 1, none: 0 }

function timeOf(iso: string | null): number | null {
  if (!iso) return null
  const time = Date.parse(iso)
  return Number.isNaN(time) ? null : time
}

function statusBadgeClass(row: ReclamationRow): string {
  if (row.status === 'active') return 'portal-badge portal-badge-success'
  if (row.candidate && row.confidence === 'high') return 'portal-badge portal-badge-danger'
  return 'portal-badge portal-badge-neutral'
}

const SKU_COLUMNS: DataTableColumn<ReclamationSkuBreakdown>[] = [
  { key: 'product', header: 'License', label: 'License', rowHeader: true, disableHiding: true, sortable: true, sortValue: (sku) => sku.productName, exportValue: (sku) => sku.productName, cell: (sku) => (
    <span className="[overflow-wrap:anywhere]">{sku.productName}<span className="block text-xs text-[color:var(--portal-standard-muted)]">{sku.skuPartNumber}</span></span>
  ) },
  { key: 'tier', header: 'Type', label: 'Type', sortable: true, sortValue: (sku) => TIER_LABELS[sku.tier], exportValue: (sku) => TIER_LABELS[sku.tier], cell: (sku) => TIER_LABELS[sku.tier] },
  { key: 'assigned', header: 'Seats assigned', label: 'Seats assigned', numeric: true, sortable: true, sortValue: (sku) => sku.assigned, exportValue: (sku) => sku.assigned, cell: (sku) => sku.assigned.toLocaleString('en-US') },
  { key: 'purchased', header: 'Seats purchased', label: 'Seats purchased', numeric: true, sortable: true, sortValue: (sku) => sku.purchased, exportValue: (sku) => sku.purchased, cell: (sku) => sku.purchased.toLocaleString('en-US') },
  { key: 'read', header: 'Holders read', label: 'Holders read', numeric: true, sortable: true, sortValue: (sku) => sku.holdersRead, exportValue: (sku) => sku.holdersRead, cell: (sku) => sku.holdersRead.toLocaleString('en-US') },
  { key: 'candidates', header: 'Reclaim candidates', label: 'Reclaim candidates', numeric: true, sortable: true, sortValue: (sku) => sku.candidates, exportValue: (sku) => sku.candidates, cell: (sku) => sku.candidates.toLocaleString('en-US') },
]

function buildColumns(onOpen: (row: ReclamationRow) => void): DataTableColumn<ReclamationRow>[] {
  return [
    {
      key: 'user',
      header: 'User',
      label: 'User',
      exportHeader: 'Display name',
      rowHeader: true,
      disableHiding: true,
      sortable: true,
      sortValue: (row) => row.displayName,
      exportValue: (row) => row.displayName,
      cell: (row) => (
        <div className="min-w-0 space-y-1">
          <button
            type="button"
            className="text-left font-medium underline-offset-2 hover:underline [overflow-wrap:anywhere]"
            onClick={() => onOpen(row)}
          >
            {row.displayName}
            <span className="sr-only">: open details</span>
          </button>
          {row.flags.length > 0 && (
            <ul className="flex flex-wrap gap-1" aria-label="Flags">
              {row.flags.map((flag) => (
                <li key={flag} className={`portal-badge portal-badge-plain ${flag === 'disabled' ? 'portal-badge-danger' : 'portal-badge-neutral'}`}>
                  {FLAG_LABELS[flag]}
                </li>
              ))}
            </ul>
          )}
        </div>
      ),
    },
    { key: 'upn', header: 'User principal name', label: 'User principal name', sortable: true, sortValue: (row) => row.userPrincipalName, exportValue: (row) => row.userPrincipalName, className: 'wrap-anywhere', cell: (row) => row.userPrincipalName },
    { key: 'department', header: 'Department', label: 'Department', sortable: true, sortValue: (row) => row.department ?? '', exportValue: (row) => row.department ?? '', cell: (row) => row.department ?? '—' },
    { key: 'account', header: 'Account', label: 'Account', sortable: true, sortValue: (row) => accountText(row), exportHeader: 'Account enabled', exportValue: (row) => accountText(row), cell: (row) => accountText(row) },
    {
      key: 'licenses',
      header: 'Premium licenses',
      label: 'Premium licenses',
      sortable: true,
      sortValue: (row) => licenseNames(row).join(', '),
      exportValue: (row) => licenseNames(row).join('; '),
      cell: (row) => <ChipList items={licenseNames(row)} label={`Premium licenses for ${row.displayName}`} max={2} />,
    },
    { key: 'source', header: 'License source', label: 'License source', sortable: true, sortValue: (row) => licenseSourceText(row), exportValue: (row) => licenseSourceText(row), className: 'wrap-anywhere', cell: (row) => licenseSourceText(row) },
    { key: 'powerApps', header: 'Last Power Apps activity', label: 'Last Power Apps activity', sortable: true, sortValue: (row) => timeOf(row.lastPowerAppsActivity), exportValue: (row) => powerAppsActivityText(row), cell: (row) => powerAppsActivityText(row) },
    { key: 'powerAutomate', header: 'Last Power Automate activity', label: 'Last Power Automate activity', exportValue: () => POWER_AUTOMATE_ACTIVITY_TEXT, cell: () => POWER_AUTOMATE_ACTIVITY_TEXT },
    { key: 'signIn', header: 'Last sign-in (any app)', label: 'Last sign-in (any app)', sortable: true, sortValue: (row) => timeOf(row.lastSignIn), exportValue: (row) => signInText(row), cell: (row) => signInText(row) },
    { key: 'daysSinceUse', header: 'Days since Power Apps launch', label: 'Days since Power Apps launch', numeric: true, sortable: true, sortValue: (row) => row.daysSincePowerAppsActivity, exportValue: (row) => row.daysSincePowerAppsActivity ?? '', cell: (row) => row.daysSincePowerAppsActivity === null ? '—' : row.daysSincePowerAppsActivity.toLocaleString('en-US') },
    { key: 'daysSinceSignIn', header: 'Days since sign-in', label: 'Days since sign-in', numeric: true, sortable: true, sortValue: (row) => row.daysSinceSignIn, exportValue: (row) => row.daysSinceSignIn ?? '', cell: (row) => row.daysSinceSignIn === null ? '—' : row.daysSinceSignIn.toLocaleString('en-US') },
    { key: 'status', header: 'Status', label: 'Status', sortable: true, sortValue: (row) => statusLabel(row.status), exportValue: (row) => statusLabel(row.status), cell: (row) => <span className={statusBadgeClass(row)}>{statusLabel(row.status)}</span> },
    { key: 'confidence', header: 'Confidence', label: 'Confidence', sortable: true, sortValue: (row) => (row.candidate ? CONFIDENCE_RANK[row.confidence] : -1), exportValue: (row) => confidenceLabel(row), cell: (row) => confidenceLabel(row) },
    { key: 'reason', header: 'Why', label: 'Why', exportValue: (row) => row.reason, className: 'min-w-[16rem] wrap-anywhere', cell: (row) => row.reason },
    { key: 'flags', header: 'Flags', label: 'Flags', exportValue: (row) => flagsText(row), cell: (row) => flagsText(row) || '—' },
  ]
}

const INITIAL_COLUMNS = [
  'user', 'upn', 'department', 'account', 'licenses', 'source', 'signIn', 'daysSinceSignIn', 'status', 'confidence', 'reason',
] as const

function SummaryCards({ report, days }: { report: ReclamationReport; days: number }) {
  const { summary } = report
  const cards: Array<{ label: string; value: string; caption: string }> = [
    { label: 'Premium seats assigned', value: summary.premiumSeatsAssigned.toLocaleString('en-US'), caption: `${summary.premiumHolders.toLocaleString('en-US')} holders read` },
    { label: 'Reclaim candidates', value: summary.candidates.toLocaleString('en-US'), caption: `${summary.highConfidenceCandidates.toLocaleString('en-US')} high confidence` },
    { label: `Active in ${formatDays(days)}`, value: summary.active.toLocaleString('en-US'), caption: 'Power Apps launch on record' },
    { label: 'Not determined', value: summary.undetermined.toLocaleString('en-US'), caption: 'Unknown, or data window too short' },
    { label: 'Included with Dynamics 365', value: summary.dynamicsIncludedSeats.toLocaleString('en-US'), caption: 'Not reclaimable on their own' },
    { label: 'Estimated monthly cost', value: 'Not estimated', caption: 'The portal has no sourced price data for these licenses, so seat counts are shown instead.' },
  ]
  return (
    <section aria-label={`License reclamation summary for ${formatDays(days)}`}>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-6">
        {cards.map((card) => (
          <div key={card.label} className="portal-card flex min-w-0 flex-col rounded-2xl border p-3 md:p-4">
            <dt className="text-xs leading-5 text-(--portal-standard-muted)">{card.label}</dt>
            <dd className="mt-1 text-2xl font-bold text-(--portal-standard-text) tabular-nums">{card.value}</dd>
            <dd className="mt-1 text-xs leading-5 text-(--portal-standard-muted) wrap-anywhere">{card.caption}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function ReportContent({
  report,
  days,
  filter,
  onFilterChange,
  onOpen,
}: {
  report: ReclamationReport
  days: number
  filter: ReclamationFilter
  onFilterChange: (filter: ReclamationFilter) => void
  onOpen: (row: ReclamationRow) => void
}) {
  const filterId = useId()
  const rows = useMemo(() => filterRows(report.rows, filter), [report.rows, filter])
  const columns = useMemo(() => buildColumns(onOpen), [onOpen])
  const { summary } = report
  const noHolders = report.rows.length === 0 && report.complete

  const emptyMessage = noHolders
    ? 'No user in this tenant holds a premium Power Apps or Power Automate license.'
    : filter === 'candidates'
      ? `No holder is a reclaim candidate for ${formatDays(days)}.${summary.undetermined > 0 ? ` ${summary.undetermined.toLocaleString('en-US')} could not be determined from the available data.` : ''}`
      : 'No holder matches this view.'

  return (
    <div className="space-y-4">
      <SummaryCards report={report} days={days} />

      <SourcesPanel report={report} />

      <section aria-labelledby="reclamation-sku-heading" className="space-y-2">
        <h2 id="reclamation-sku-heading" className="text-base font-semibold">Premium licenses by product</h2>
        <DataTable<ReclamationSkuBreakdown>
          caption="Premium Power Platform licenses by product, with assigned seats and reclaim candidates"
          columns={SKU_COLUMNS}
          rows={summary.skus}
          getRowKey={(sku) => sku.skuId}
          state={summary.skus.length === 0 && report.complete ? 'empty' : 'ready'}
          emptyMessage="No premium Power Apps or Power Automate license product is subscribed in this tenant."
        />
      </section>

      <section aria-labelledby="reclamation-holders-heading" className="space-y-2">
        <h2 id="reclamation-holders-heading" className="text-base font-semibold">Premium license holders</h2>
        <DataTable<ReclamationRow>
          caption={`Premium license holders, ${FILTER_LABELS[filter].toLowerCase()}, no use for more than ${formatDays(days)}. Select a name to open its details.`}
          columns={columns}
          rows={rows}
          getRowKey={(row) => row.userId}
          state={noHolders ? 'empty' : 'ready'}
          emptyMessage={emptyMessage}
          filteredEmptyMessage="No loaded holder matches that search."
          loadedCount={report.rows.length}
          defaultSort={{ key: 'status', direction: 'asc' }}
          columnPicker={{ storageKey: 'portal360:power-platform-license-reclamation:columns', initiallyVisible: INITIAL_COLUMNS }}
          exportFileName={`power-platform-license-reclamation-${days}d.csv`}
          stickyHeader
          search={{
            label: 'Search loaded holders',
            placeholder: 'Search by name, user principal name, department, or license',
            searchValue: (row) => [row.displayName, row.userPrincipalName, row.department, licenseNames(row).join(' '), statusLabel(row.status)].filter(Boolean).join(' '),
          }}
          toolbar={(
            <div className="flex items-center gap-2">
              <label htmlFor={filterId} className="text-sm text-[color:var(--portal-standard-muted)]">Show</label>
              <select
                id={filterId}
                className="portal-input w-auto"
                value={filter}
                onChange={(event) => onFilterChange(event.target.value as ReclamationFilter)}
              >
                {FILTERS.map((option) => (
                  <option key={option} value={option}>{FILTER_LABELS[option]}</option>
                ))}
              </select>
            </div>
          )}
          truncation={{
            complete: report.complete,
            shownCount: report.rows.length,
            noun: 'premium license holders',
            action: 'Open the Microsoft 365 admin center to see the remaining license assignments.',
          }}
        />
      </section>
    </div>
  )
}

interface LoadResult {
  key: string
  data: ReclamationReport | null
  error: LoadError | null
  readAt: string | null
}

export default function ReclamationClient() {
  const params = useSearchParams()
  const pathname = usePathname()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [result, setResult] = useState<LoadResult | null>(null)
  const forceRefresh = useRef(false)

  const rawDays = params.get('days')
  const parsedDays = parseReclamationDays(rawDays)
  const days = parsedDays.ok ? parsedDays.days : RECLAMATION_DAYS_DEFAULT
  const rawView = params.get('view')
  const filter: ReclamationFilter = FILTERS.find((option) => option === rawView) ?? 'candidates'

  const key = `${days}|${reload}`
  useEffect(() => {
    const controller = new AbortController()
    const refresh = forceRefresh.current
    forceRefresh.current = false
    const query = new URLSearchParams({ days: String(days) })
    if (refresh) query.set('refresh', 'true')
    loadJson<unknown>(`/api/power-platform/licensing/reclamation?${query}`, SUBJECT, controller.signal)
      .then((body) => {
        if (controller.signal.aborted) return
        if (!isReclamationReport(body)) {
          throw new Error('The license reclamation report came back in a form the portal could not read. Try again.')
        }
        setResult({ key, data: body, error: null, readAt: body.generatedAt })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        // A failed read never shows an empty table. A failed refresh keeps the last report for the same period, labeled stale.
        setResult((previous) => {
          const keep = refresh && previous?.data?.days === days ? previous : null
          return { key, data: keep?.data ?? null, error: describeLoadError(error, SUBJECT), readAt: keep?.readAt ?? null }
        })
      })
      .finally(() => {
        if (!controller.signal.aborted) setRefreshing(false)
      })
    return () => controller.abort()
  }, [days, key])

  const setParam = useCallback(
    (name: string, value: string | null) => {
      const next = new URLSearchParams(window.location.search)
      if (value === null) next.delete(name)
      else next.set(name, value)
      const query = next.toString()
      window.history.replaceState(null, '', `${pathname}${query ? `?${query}` : ''}`)
    },
    [pathname],
  )

  const refresh = useCallback(() => {
    forceRefresh.current = true
    setRefreshing(true)
    setReload((value) => value + 1)
  }, [])
  const retry = useCallback(() => {
    setResult(null)
    refresh()
  }, [refresh])

  // Only a result for the period on screen is shown; a report for another period is never relabeled.
  const current = result && (result.key === key || result.data?.days === days) ? result : null
  const report = current?.data ?? null
  const selected = useMemo(
    () => (selectedId && report ? report.rows.find((row) => row.userId === selectedId) ?? null : null),
    [report, selectedId],
  )
  const open = useCallback((row: ReclamationRow) => setSelectedId(row.userId), [])
  const loading = current === null

  return (
    <div className="mx-auto min-w-0 max-w-[110rem] space-y-4 p-3 sm:p-5 lg:p-6">
      <PageHeader
        className="mb-0!"
        eyebrow="Power Platform"
        title="License reclamation"
        description="Users who hold a premium Power Apps or Power Automate license but show no use for more than the period you choose. Read-only: nothing here changes a license."
        icon={<KeyIcon />}
        accent="amber"
        scope={<ActiveTenantLabel />}
        updatedAt={current?.readAt ?? null}
        stale={!!current?.error && !!report}
        refreshing={loading || refreshing}
        onRefresh={refresh}
        actions={(
          <a href={POWER_PLATFORM_ADMIN_CENTER_URL} target="_blank" rel="noopener noreferrer" className="portal-btn portal-btn-secondary portal-btn-sm">
            Open Power Platform admin center
            <ArrowTopRightOnSquareIcon className="size-4 shrink-0" aria-hidden="true" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
      />

      <section aria-label="Inactivity period" className="portal-card space-y-2 p-4">
        <PeriodControl days={days} onChange={(next) => setParam('days', String(next))} />
        {!parsedDays.ok && (
          <p role="alert" className="text-sm text-[color:var(--portal-standard-danger-fg)]">
            The days value in this link is not valid. {parsedDays.message} Showing {RECLAMATION_DAYS_DEFAULT} days instead.
          </p>
        )}
      </section>

      {loading && <p role="status" className="portal-card p-4 text-sm">Reading license assignments from Microsoft Graph…</p>}
      {current?.error && (
        <LoadErrorNotice error={current.error} onRetry={retry} retrying={refreshing} staleSince={report ? current.readAt : undefined} />
      )}
      {report && (
        <ReportContent
          report={report}
          days={report.days}
          filter={filter}
          onFilterChange={(next) => setParam('view', next === 'candidates' ? null : next)}
          onOpen={open}
        />
      )}

      <ReclamationDetailsDrawer row={selected} days={report?.days ?? days} onClose={() => setSelectedId(null)} />
    </div>
  )
}
