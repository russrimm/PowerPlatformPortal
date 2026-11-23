'use client'

import { buildNativePortalLink } from '@/lib/nativePortalLinks'
import { useApiData } from '@/lib/apiClient'
import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn, type DataTableState } from '@/components/ui/data-table'
import {
  ArrowTopRightOnSquareIcon,
  BoltIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  FunnelIcon,
  LightBulbIcon,
  XCircleIcon,
} from '@heroicons/react/24/outline'
import { useState } from 'react'
import { formatCalendarDate } from '@/lib/time'
import { safeHttpUrl } from './safe-http-url'

export const dynamic = 'force-dynamic'

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** PascalCase / camelCase → readable title.
 *  "SharedCanvasApps" → "Shared Canvas Apps"
 *  "DLPForProduction" → "DLP For Production"
 */
function prettifyScenario(name: string): string {
  if (!name) return 'Recommendation'
  return name
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .trim()
}

function formatDate(iso: string | null | undefined): string | null {
  if (!iso) return null
  return formatCalendarDate(iso, '') || null
}

// ─── Config ───────────────────────────────────────────────────────────────────

type SeverityKey = 'high' | 'medium' | 'low' | 'info'
type StatusKey = 'active' | 'resolved' | 'dismissed'

const SEVERITY: Record<SeverityKey, { icon: typeof ExclamationTriangleIcon; color: string; bg: string; border: string; label: string }> = {
  high:   { icon: ExclamationTriangleIcon, color: 'text-(--portal-standard-danger-text)',    bg: 'bg-(--portal-standard-danger-bg)',       border: 'border-(--portal-standard-danger-text)',    label: 'High' },
  medium: { icon: ExclamationTriangleIcon, color: 'text-(--portal-standard-warning-text)', bg: 'bg-(--portal-standard-warning-bg)', border: 'border-(--portal-standard-warning-text)', label: 'Medium' },
  low:    { icon: LightBulbIcon,           color: 'text-(--portal-standard-info-text)',   bg: 'bg-(--portal-standard-info-bg)',     border: 'border-(--portal-standard-info-text)',   label: 'Low' },
  info:   { icon: LightBulbIcon,           color: 'text-(--portal-standard-muted)',   bg: 'bg-(--portal-standard-surface)',        border: 'border-(--portal-standard-border)', label: 'Info' },
}

const STATUS: Record<StatusKey, { icon: typeof CheckCircleIcon; color: string; bg: string; label: string }> = {
  active:    { icon: ClockIcon,       color: 'text-(--portal-standard-info-text)',   bg: 'bg-(--portal-standard-info-bg)',   label: 'Active' },
  resolved:  { icon: CheckCircleIcon, color: 'text-(--portal-standard-success-text)', bg: 'bg-(--portal-standard-success-bg)', label: 'Resolved' },
  dismissed: { icon: XCircleIcon,     color: 'text-(--portal-standard-muted)',                      bg: 'bg-(--portal-standard-surface)',      label: 'Dismissed' },
}

function getSeverity(s?: string) {
  const k = (s?.toLowerCase() ?? '') as SeverityKey
  return SEVERITY[k] ?? SEVERITY.info
}

function getStatus(s?: string) {
  const k = (s?.toLowerCase() ?? '') as StatusKey
  return STATUS[k] ?? STATUS.active
}

// ─── Types ─────────────────────────────────────────────────────────────────────

interface Rec {
  scenario: string
  title: string
  description: string | null
  action: string | null
  learnMore: string | null
  category: string | null
  severity: string | null
  status: string | null
  resourceCount: number
  lastRefreshed: string | null
  nextRefresh: string | null
}

interface Resource {
  resourceName?: string
  resourceType?: string
  resourceSubType?: string
  environmentName?: string
  resourceOwner?: string
  resourceUsage?: number
  lastAccessedDate?: string
  lastModifiedDate?: string
  resourceActionStatus?: string
  resourceDescription?: string
  resourceId?: string
  environmentId?: string
}

// ─── ResourceTable ─────────────────────────────────────────────────────────────

const ACTION_STATUS_COLOR: Record<string, string> = {
  active:   'text-(--portal-standard-success-text)',
  inactive: 'text-(--portal-standard-danger-text)',
  orphaned: 'text-(--portal-standard-warning-text)',
}

const RESOURCE_COLUMNS: DataTableColumn<Resource>[] = [
  {
    key: 'resource',
    header: 'Resource',
    cell: (r) => (
      <div className="max-w-[200px]" title={r.resourceName}>
        <div className="truncate font-medium">{r.resourceName ?? '—'}</div>
        {r.resourceDescription && (
          <div className="truncate font-normal text-(--portal-standard-muted)">{r.resourceDescription}</div>
        )}
      </div>
    ),
    exportValue: (r) => r.resourceName ?? '',
    sortable: true,
    sortValue: (r) => r.resourceName ?? '',
    rowHeader: true,
    disableHiding: true,
  },
  {
    key: 'type',
    header: 'Type',
    cell: (r) => (
      <span className="whitespace-nowrap">
        {r.resourceType ?? '—'}
        {r.resourceSubType && <span> / {r.resourceSubType}</span>}
      </span>
    ),
    exportValue: (r) => [r.resourceType, r.resourceSubType].filter(Boolean).join(' / '),
    sortable: true,
    sortValue: (r) => r.resourceType ?? '',
  },
  {
    key: 'environment',
    header: 'Environment',
    cell: (r) => (
      <div className="max-w-[150px] truncate" title={r.environmentName}>
        {r.environmentName ?? r.environmentId ?? '—'}
      </div>
    ),
    exportValue: (r) => r.environmentName ?? r.environmentId ?? '',
    sortable: true,
    sortValue: (r) => r.environmentName ?? r.environmentId ?? '',
  },
  {
    key: 'owner',
    header: 'Owner',
    cell: (r) => (
      <div className="max-w-[140px] truncate" title={r.resourceOwner}>
        {r.resourceOwner ?? '—'}
      </div>
    ),
    exportValue: (r) => r.resourceOwner ?? '',
    sortable: true,
    sortValue: (r) => r.resourceOwner ?? '',
  },
  {
    key: 'usage',
    header: 'Usage (30d)',
    cell: (r) => (r.resourceUsage != null ? r.resourceUsage.toLocaleString() : '—'),
    exportValue: (r) => r.resourceUsage ?? '',
    numeric: true,
    sortable: true,
    sortValue: (r) => r.resourceUsage ?? null,
  },
  {
    key: 'lastAccessed',
    header: 'Last accessed',
    cell: (r) => <span className="whitespace-nowrap">{formatDate(r.lastAccessedDate) ?? formatDate(r.lastModifiedDate) ?? '—'}</span>,
    exportValue: (r) => r.lastAccessedDate ?? r.lastModifiedDate ?? '',
    sortable: true,
    sortValue: (r) => {
      const time = Date.parse(r.lastAccessedDate ?? r.lastModifiedDate ?? '')
      return Number.isNaN(time) ? null : time
    },
  },
  {
    key: 'status',
    header: 'Status',
    cell: (r) => {
      const statusColor = ACTION_STATUS_COLOR[(r.resourceActionStatus ?? '').toLowerCase()] ?? 'text-(--portal-standard-muted)'
      return <span className={`font-medium capitalize ${statusColor}`}>{r.resourceActionStatus ?? '—'}</span>
    },
    exportValue: (r) => r.resourceActionStatus ?? '',
    sortable: true,
    sortValue: (r) => r.resourceActionStatus ?? '',
  },
]

function ResourceTable({
  resources,
  state,
  errorMessage,
}: {
  resources: Resource[]
  state: DataTableState
  errorMessage?: string
}) {
  return (
    <DataTable<Resource>
      caption="Affected resources"
      columns={RESOURCE_COLUMNS}
      rows={resources}
      getRowKey={(r, i) => r.resourceId ?? String(i)}
      state={state}
      errorMessage={errorMessage}
      emptyMessage="No resource details returned by the API."
      filteredEmptyMessage="No loaded resources match that search."
      search={{
        label: 'Search affected resources',
        placeholder: 'Search by resource, type, environment, or owner',
        searchValue: (r) =>
          [r.resourceName, r.resourceDescription, r.resourceType, r.resourceSubType, r.environmentName, r.environmentId, r.resourceOwner, r.resourceActionStatus]
            .filter(Boolean)
            .join(' '),
      }}
      exportFileName="power-platform-recommendation-resources.csv"
    />
  )
}

// ─── RecommendationCard ───────────────────────────────────────────────────────

function RecommendationCard({ rec }: { rec: Rec }) {
  const [expanded, setExpanded] = useState(false)
  const { data, isLoading, error } = useApiData<{ resources: Resource[] }>(
    expanded
      ? `/api/power-platform/analytics/recommendations/${encodeURIComponent(rec.scenario)}/resources`
      : null,
    { dedupingInterval: 300_000 },
  )

  const sev = getSeverity(rec.severity ?? undefined)
  const sta = getStatus(rec.status ?? undefined)
  const SevIcon = sev.icon
  const StaIcon = sta.icon
  const resources: Resource[] = data?.resources ?? []

  return (
    <div className="bg-(--portal-standard-panel) rounded-lg shadow border border-(--portal-standard-border)">
      <div className="p-5">
        <div className="flex items-start gap-4">
          {/* Severity icon */}
          <div className={`p-2 rounded-lg ${sev.bg} shrink-0 mt-0.5`}>
            <SevIcon className={`h-5 w-5 ${sev.color}`} />
          </div>

          <div className="flex-1 min-w-0">
            {/* Title + badges */}
            <div className="flex items-start justify-between gap-3 mb-2">
              <h3 className="text-base font-semibold text-(--portal-standard-text) leading-snug">
                {rec.title}
              </h3>
              <div className="flex items-center gap-2 shrink-0">
                {rec.status && (
                  <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${sta.bg} ${sta.color}`}>
                    <StaIcon className="h-3 w-3" />
                    {sta.label}
                  </span>
                )}
                {rec.severity && (
                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${sev.bg} ${sev.color}`}>
                    {sev.label}
                  </span>
                )}
              </div>
            </div>

            {/* Description */}
            {rec.description && (
              <p className="text-sm text-(--portal-standard-muted) mb-3 leading-relaxed">
                {rec.description}
              </p>
            )}

            {/* Metadata row */}
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-(--portal-standard-muted) mb-3">
              {rec.category && (
                <span>
                  <span className="font-medium text-(--portal-standard-text)">Category: </span>
                  {rec.category}
                </span>
              )}
              <span>
                <span className="font-medium text-(--portal-standard-text)">Affected resources: </span>
                <span className={rec.resourceCount > 0 ? 'text-(--portal-standard-warning-text) font-semibold' : ''}>
                  {rec.resourceCount.toLocaleString()}
                </span>
              </span>
              {rec.lastRefreshed && (
                <span>
                  <span className="font-medium text-(--portal-standard-text)">Last refreshed: </span>
                  {formatDate(rec.lastRefreshed)}
                </span>
              )}
              {rec.nextRefresh && (
                <span>
                  <span className="font-medium text-(--portal-standard-text)">Next refresh: </span>
                  {formatDate(rec.nextRefresh)}
                </span>
              )}
            </div>

            {/* Recommended action */}
            {rec.action && (
              <div className="mb-3 p-3 bg-(--portal-standard-info-bg) rounded-md border border-(--portal-standard-info-text)/30">
                <p className="text-xs font-semibold text-(--portal-standard-info-text) mb-1 flex items-center gap-1">
                  <BoltIcon className="h-3.5 w-3.5" />
                  Recommended action
                </p>
                <p className="text-xs text-(--portal-standard-info-text) leading-relaxed">{rec.action}</p>
              </div>
            )}

            {/* Footer */}
            <div className="flex items-center justify-between gap-3">
              {safeHttpUrl(rec.learnMore) ? (
                <a
                  href={safeHttpUrl(rec.learnMore) ?? undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-(--portal-standard-info-text) hover:underline"
                >
                  Learn more <ArrowTopRightOnSquareIcon aria-hidden="true" className="h-3 w-3" />
                </a>
              ) : <span />}

              {rec.resourceCount > 0 && (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-(--portal-standard-muted)
                             hover:text-(--portal-standard-text) transition-colors"
                >
                  {expanded
                    ? <><ChevronUpIcon className="h-3.5 w-3.5" />Hide resources</>
                    : <><ChevronDownIcon className="h-3.5 w-3.5" />View {rec.resourceCount.toLocaleString()} resource{rec.resourceCount !== 1 ? 's' : ''}</>
                  }
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Expandable resources panel */}
      {expanded && (
        <div className="border-t border-(--portal-standard-border) bg-(--portal-standard-surface) rounded-b-lg">
          <ResourceTable
            resources={resources}
            state={isLoading ? 'loading' : error ? 'error' : resources.length === 0 ? 'empty' : 'ready'}
            errorMessage={`Failed to load resources: ${error instanceof Error ? error.message : String(error)}`}
          />
        </div>
      )}
    </div>
  )
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function PowerPlatformRecommendationsPage() {
  const [selectedCategory, setSelectedCategory] = useState('all')
  const [selectedStatus, setSelectedStatus] = useState('all')
  const [selectedSeverity, setSelectedSeverity] = useState('all')
  const [showFilters, setShowFilters] = useState(false)

  const { data, error: fetchError, isLoading, isValidating, mutate } = useApiData<any>(
    '/api/power-platform/analytics/recommendations',
    { dedupingInterval: 30_000 },
  )

  const allRecs: any[] = Array.isArray(data) ? data : (data?.value ?? data?.recommendations ?? [])

  // Normalize API fields into typed display objects once
  const displayRecs: Rec[] = allRecs.map((rec: any) => {
    const scenario: string = rec.scenario ?? rec.ruleId ?? rec.recommendationId ?? rec.id ?? ''
    const details = rec.details as Record<string, any> | undefined
    return {
      scenario,
      title:
        rec.recommendationDisplayName ??
        rec.displayName ??
        rec.title ??
        rec.name ??
        prettifyScenario(scenario),
      description:
        rec.description ??
        rec.recommendationDescription ??
        rec.summary ??
        (rec.shortDescription?.text as string | undefined) ??
        null,
      action: rec.recommendedAction ?? rec.remediationDescription ?? rec.remediationSteps ?? null,
      learnMore: rec.learnMoreLink ?? rec.documentationUrl ?? rec.learnMoreUrl ?? null,
      category: rec.category ?? null,
      severity: rec.severity ?? rec.impact ?? rec.priority ?? null,
      status: rec.status ?? null,
      resourceCount: (details?.resourceCount as number) ?? 0,
      lastRefreshed: (details?.lastRefreshedTimestamp as string) ?? null,
      nextRefresh: (details?.expectedNextRefreshTimestamp as string) ?? null,
    }
  })

  // Client-side filtering
  const filteredRecs = displayRecs.filter((r) => {
    if (selectedCategory !== 'all' && (r.category?.toLowerCase() ?? '') !== selectedCategory.toLowerCase()) return false
    if (selectedStatus !== 'all' && (r.status?.toLowerCase() ?? '') !== selectedStatus.toLowerCase()) return false
    if (selectedSeverity !== 'all' && (r.severity?.toLowerCase() ?? '') !== selectedSeverity.toLowerCase()) return false
    return true
  })

  const categories = [...new Set(displayRecs.map((r) => r.category).filter(Boolean))] as string[]
  const severities = [...new Set(displayRecs.map((r) => r.severity).filter(Boolean))] as string[]

  // "notConfigured" means tenant analytics is not enabled, which is different from "no recommendations".
  let errorMsg: string | null = null
  let errorDetail: string | null = null
  let analyticsNotConfigured = false
  if (fetchError) {
    const info = (fetchError as any).info
    if (info?.notConfigured) {
      analyticsNotConfigured = true
    } else {
      errorMsg = info?.error ?? fetchError.message ?? 'Failed to fetch recommendations'
      errorDetail = info?.details ?? null
    }
  }

  const totalResources = displayRecs.reduce((s, r) => s + r.resourceCount, 0)
  const highCount = displayRecs.filter((r) => r.severity?.toLowerCase() === 'high').length

  return (
    <div className="space-y-6 pb-8">
      {/* ── Header ────────────────────────────────────────────────────────── */}
      <PageHeader
        title="Power Platform recommendations"
        description="Advisor recommendations across your Power Platform environments"
        icon={LightBulbIcon}
        accent="blue"
        className="!mb-0"
        onRefresh={() => mutate()}
        refreshing={isLoading || isValidating}
        actions={
          <button
            type="button"
            aria-expanded={showFilters}
            onClick={() => setShowFilters((v) => !v)}
            className="portal-btn portal-btn-secondary"
          >
            <FunnelIcon className="h-4 w-4" aria-hidden="true" />
            Filters
            {(selectedCategory !== 'all' || selectedStatus !== 'all' || selectedSeverity !== 'all') && ' (active)'}
          </button>
        }
      />

      {/* ── Summary stats ─────────────────────────────────────────────────── */}
      {!isLoading && !errorMsg && displayRecs.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { label: 'Recommendations',  value: displayRecs.length,              color: 'text-(--portal-standard-info-text)' },
            { label: 'Affected resources', value: totalResources.toLocaleString(), color: 'text-(--portal-standard-warning-text)' },
            { label: 'High priority',    value: highCount,                       color: 'text-(--portal-standard-danger-text)' },
            { label: 'Categories',       value: categories.length,               color: 'text-(--portal-standard-text)' },
          ].map((s) => (
            <div key={s.label} className="bg-(--portal-standard-panel) rounded-lg shadow p-4 text-center">
              <div className={`text-2xl font-bold ${s.color}`}>{s.value}</div>
              <div className="text-xs text-(--portal-standard-muted) mt-0.5">{s.label}</div>
            </div>
          ))}
        </div>
      )}

      {/* ── Filters panel ─────────────────────────────────────────────────── */}
      {showFilters && (
        <div className="bg-(--portal-standard-panel) rounded-lg shadow p-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">Category</label>
              <select
                value={selectedCategory}
                onChange={(e) => setSelectedCategory(e.target.value)}
                aria-label="Filter by category"
                className="w-full px-3 py-2 border border-(--portal-standard-border) rounded-md
                           bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) text-sm"
              >
                <option value="all">All Categories</option>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">Severity</label>
              <select
                value={selectedSeverity}
                onChange={(e) => setSelectedSeverity(e.target.value)}
                aria-label="Filter by severity"
                className="w-full px-3 py-2 border border-(--portal-standard-border) rounded-md
                           bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) text-sm"
              >
                <option value="all">All severities</option>
                {(severities.length > 0 ? severities : ['High', 'Medium', 'Low']).map((s) => (
                  <option key={s} value={s.toLowerCase()}>{s}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">Status</label>
              <select
                value={selectedStatus}
                onChange={(e) => setSelectedStatus(e.target.value)}
                aria-label="Filter by status"
                className="w-full px-3 py-2 border border-(--portal-standard-border) rounded-md
                           bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) text-sm"
              >
                <option value="all">All statuses</option>
                <option value="active">Active</option>
                <option value="resolved">Resolved</option>
                <option value="dismissed">Dismissed</option>
              </select>
            </div>
          </div>
          {(selectedCategory !== 'all' || selectedStatus !== 'all' || selectedSeverity !== 'all') && (
            <button
              type="button"
              onClick={() => { setSelectedCategory('all'); setSelectedStatus('all'); setSelectedSeverity('all') }}
              className="mt-3 text-xs text-(--portal-standard-info-text) hover:underline"
            >
              Clear all filters
            </button>
          )}
        </div>
      )}

      {/* ── Loading ────────────────────────────────────────────────────────── */}
      {isLoading && (
        <div role="status" className="bg-(--portal-standard-panel) rounded-lg shadow p-12 text-center">
          <div aria-hidden="true" className="inline-block h-8 w-8 animate-spin motion-reduce:animate-none rounded-full border-4 border-(--portal-standard-border) border-t-(--portal-standard-accent)" />
          <p className="mt-4 text-sm text-(--portal-standard-muted)">Loading recommendations…</p>
        </div>
      )}

      {/* ── Analytics not enabled ──────────────────────────────────────────── */}
      {analyticsNotConfigured && !isLoading && (
        <div role="status" className="bg-(--portal-standard-warning-bg) border border-(--portal-standard-warning-text)/30 rounded-lg p-4">
          <p className="text-sm font-medium text-(--portal-standard-warning-text)">
            Tenant-level analytics is not enabled, so recommendations are not available yet.
          </p>
          <p className="mt-1 text-xs text-(--portal-standard-warning-text)">
            Open the{' '}
            <a href={buildNativePortalLink('powerPlatform.home').href} target="_blank" rel="noopener noreferrer" className="underline">Power Platform admin center</a>
            , go to Analytics → Settings, and turn on tenant-level analytics. Data can take 24–48 hours to appear.
          </p>
        </div>
      )}

      {/* ── Error ──────────────────────────────────────────────────────────── */}
      {errorMsg && !isLoading && (
        <div role="alert" className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-lg p-4">
          <div className="flex items-start gap-3">
            <ExclamationTriangleIcon className="h-5 w-5 text-(--portal-standard-danger-text) shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-medium text-(--portal-standard-danger-text)">{errorMsg}</p>
              {errorDetail && <p className="mt-1 text-xs text-(--portal-standard-danger-text)">{errorDetail}</p>}
              {(errorMsg.includes('Analytics API') || errorMsg.includes('Tenant')) && (
                <div className="mt-3 text-xs text-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) p-3 rounded-md space-y-1">
                  <p className="font-semibold">Enable Tenant-Level Analytics to use this feature:</p>
                  <ol className="list-decimal list-inside space-y-1 pl-1">
                    <li>Open the <a href={buildNativePortalLink('powerPlatform.home').href} target="_blank" rel="noopener noreferrer" className="underline">Power Platform Admin Center</a></li>
                    <li>Go to <strong>Analytics → Settings</strong></li>
                    <li>Enable <strong>Tenant-level analytics</strong></li>
                    <li>Wait 24–48 hours for data to populate</li>
                  </ol>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Empty state ────────────────────────────────────────────────────── */}
      {!isLoading && !errorMsg && !analyticsNotConfigured && filteredRecs.length === 0 && (
        <div className="bg-(--portal-standard-panel) rounded-lg shadow p-12 text-center">
          <LightBulbIcon aria-hidden="true" className="h-12 w-12 text-(--portal-standard-muted) mx-auto mb-3" />
          <h3 className="text-base font-medium text-(--portal-standard-text) mb-1">
            {displayRecs.length === 0 ? 'No recommendations returned' : 'No recommendations match your filters. Clear the filters to see all recommendations.'}
          </h3>
          <p className="text-sm text-(--portal-standard-muted)">
            {displayRecs.length === 0
              ? 'The service returned no recommendations for this tenant. Refresh later to check again.'
              : 'Try adjusting or clearing your filters.'}
          </p>
        </div>
      )}

      {/* ── Recommendations list ───────────────────────────────────────────── */}
      {!isLoading && !errorMsg && filteredRecs.length > 0 && (
        <div className="space-y-4">
          <p className="text-xs text-(--portal-standard-muted)">
            Showing {filteredRecs.length} of {displayRecs.length} recommendation{displayRecs.length !== 1 ? 's' : ''}
            {filteredRecs.length !== displayRecs.length && ' (filtered)'}
          </p>
          {filteredRecs.map((rec, index) => (
            <RecommendationCard key={rec.scenario || `rec-${index}`} rec={rec} />
          ))}
        </div>
      )}
    </div>
  )
}
