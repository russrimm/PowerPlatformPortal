'use client'

import { useEffect, useMemo, useState } from 'react'
import { DataTable, type DataTableColumn, type DataTableSort } from '@/components/ui/data-table'
import { buildDataTableCsv } from '@/lib/table/dataTableCsv'
import { triggerDownload } from '@/lib/exportUtils'
import { describeClientApiError } from '@/lib/clientApiError'
import { inventoryReportHref } from '../inventoryReportView'
import { inventoryTableRows } from '../inventoryTableView'
import {
  CONSOLIDATED_VIEWS, MISSING_FILTER, NOT_REPORTED, consolidatedFiltersSchema, consolidatedSnapshotSchema,
  filterLandscapeResources, groupLandscapeResources, inventoryLandscapeMetrics, resourceTypeLabel,
  type ConsolidatedFilters, type ConsolidatedReportId, type ConsolidatedSnapshot, type ConsolidatedView,
  type LandscapeBucket, type LandscapeResource,
} from '@/lib/power-platform/inventoryConsolidated'

const viewLabels: Record<ConsolidatedView, string> = {
  types: 'Resource types', environments: 'Environments', regions: 'Resource regions',
  'type-region': 'Type by region', owners: 'Reported owners', creators: 'Creators', resources: 'Resource drilldown',
}
const describe = (value: unknown) => value === null || value === undefined || value === '' ? NOT_REPORTED
  : typeof value === 'boolean' ? value ? 'Yes' : 'No' : String(value)
const detailFields: Array<[keyof LandscapeResource, string]> = [
  ['id', 'Inventory record ID'], ['name', 'Resource ID'], ['resourceType', 'Resource type'],
  ['recordKind', 'Record kind'], ['region', 'Reported resource region'], ['reportedEnvironmentId', 'Original environment field'],
  ['environmentId', 'Resolved environment scope'], ['environmentName', 'Environment name'],
  ['environmentType', 'Environment type'], ['environmentRegion', 'Environment region'],
  ['environmentGroupId', 'Environment group ID'], ['environmentGroupName', 'Environment group name'], ['environmentManaged', 'Managed Environment'],
  ['environmentResolved', 'Environment metadata resolved'], ['ownerId', 'Reported owner ID'],
  ['ownerName', 'Reported owner name'], ['ownerAttribution', 'Owner attribution quality'],
  ['creatorId', 'Creator ID'], ['creatorName', 'Creator name'], ['createdAt', 'Created'],
  ['lastModifiedAt', 'Last modified'], ['lastUsed', 'Latest reported usage'], ['usageTracked', 'Usage tracking supported'],
  ['resourceManaged', 'Resource / solution management flag (not Managed Environment)'],
  ['quarantined', 'Quarantined'], ['subType', 'Subtype'], ['status', 'Reported status'], ['createdIn', 'Authoring tool'],
]

export function consolidatedFailureMessage(status: number, payload: unknown) {
  if (payload && typeof payload === 'object'
    && (('consentRequired' in payload && payload.consentRequired === true)
      || ('interactionRequired' in payload && payload.interactionRequired === true))) {
    return describeClientApiError({ ...payload, status }, 'Power Platform inventory').message
  }
  if (status === 401) return 'Sign in again before loading inventory.'
  if (status === 403) return 'Inventory access was denied (403). Ask your administrator to verify the selected tenant, your active Power Platform / Dynamics 365 / Global Administrator role, and delegated Power Platform API consent. If using PIM, activate the role, then sign out and sign in again. No counts can be established from this denied request.'
  if (status === 409) return 'Select the signed-in home tenant. Delegated inventory queries cannot switch to a secondary tenant.'
  if (status === 429) return 'Power Platform is throttling inventory requests. Wait before retrying.'
  return 'Inventory could not be loaded. Check service availability and your connection, then retry. No counts are available from this failed request.'
}

function Metric({ label, value, note }: { label: string; value: number; note: string }) {
  return <div className="portal-card min-w-0 rounded-xl border p-4">
    <dt className="text-sm font-semibold">{label}</dt>
    <dd className="mt-2">
      <span className="text-3xl font-semibold tabular-nums">{value.toLocaleString('en-US')}</span>
      <p className="portal-standard-muted mt-2 text-xs">{note}</p>
    </dd>
  </div>
}

export function InventoryConsolidatedResults({ snapshot, reportId, filters, onFiltersChange }: {
  snapshot: ConsolidatedSnapshot
  reportId: ConsolidatedReportId
  filters: ConsolidatedFilters
  onFiltersChange: (filters: ConsolidatedFilters) => void
}) {
  const [page, setPage] = useState(1)
  const [resourceSort, setResourceSort] = useState<DataTableSort | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const now = Date.parse(snapshot.retrievedAt)
  const rows = useMemo(() => filterLandscapeResources(snapshot.resources, filters), [snapshot.resources, filters])
  const metrics = useMemo(() => inventoryLandscapeMetrics(rows, filters.days, now), [rows, filters.days, now])
  const buckets = useMemo(() => groupLandscapeResources(rows, filters.view, filters.days, now), [rows, filters.view, filters.days, now])
  const drillDown = (filter: Partial<ConsolidatedFilters>) => {
    setPage(1)
    onFiltersChange({ ...filters, ...filter, view: 'resources' })
  }
  const columns: DataTableColumn<LandscapeBucket>[] = [
    { key: 'label', header: viewLabels[filters.view], rowHeader: true,
      cell: row => <div className="min-w-52 max-w-lg">
        <button type="button" className="break-words text-left font-semibold underline underline-offset-4"
          onClick={() => drillDown(row.filter)} aria-label={`Inspect ${row.label}`}>{row.label}</button>
        {row.detail && <p className="portal-standard-muted mt-1 break-all text-xs">{row.detail}</p>}
      </div> },
    { key: 'resourceCount', header: 'Inventory records', numeric: true, cell: row => row.resourceCount.toLocaleString('en-US') },
    { key: 'share', header: 'Share of filtered records', cell: row => <div className="min-w-28">
      <span className="tabular-nums">{(row.share * 100).toFixed(1)}%</span>
      <div aria-hidden="true" className="mt-1 h-1.5 overflow-hidden rounded-full bg-(--portal-standard-border)">
        <div className="h-full rounded-full bg-(--portal-standard-focus)" style={{ width: `${row.share * 100}%` }} />
      </div>
    </div> },
    { key: 'typeMix', header: 'Resource composition', cell: row => <span className="block min-w-52 max-w-md text-xs">{row.typeMix}</span> },
    { key: 'environments', header: 'Environment IDs', numeric: true, cell: row => row.environments },
    { key: 'regions', header: 'Reported regions', numeric: true, cell: row => row.regions },
    { key: 'recentCreations', header: `Created in ${filters.days} days`, numeric: true, cell: row => row.recentCreations },
    { key: 'active', header: `Used in ${filters.days} days`, numeric: true, cell: row => row.active },
    { key: 'unknownUsage', header: 'Usage not reported', numeric: true, cell: row => row.unknownUsage },
    ...(filters.view === 'owners' ? [{
      key: 'flowCreatorProxy', header: 'Flow creator proxies (not verified owners)', numeric: true,
      cell: (row: LandscapeBucket) => row.flowCreatorProxy,
    }] : []),
  ]
  const resourceColumns = useMemo<DataTableColumn<LandscapeResource>[]>(() => [
    { key: 'displayName', header: 'Resource', rowHeader: true, sortable: true,
      sortValue: row => row.displayName ?? row.name ?? row.id, cell: row => <div className="min-w-48 max-w-md">
      <span className="break-all font-semibold">{row.displayName ?? row.name ?? row.id}</span>
      <p className="portal-standard-muted mt-1 break-all text-xs">{row.resourceType}</p>
    </div> },
    { key: 'environmentName', header: 'Environment', sortable: true,
      sortValue: row => row.environmentName ?? row.environmentId, cell: row => row.environmentName ?? row.environmentId ?? NOT_REPORTED },
    { key: 'region', header: 'Resource region', sortable: true, sortValue: row => row.region, cell: row => describe(row.region) },
    { key: 'ownerId', header: 'Reported owner / flow creator', sortable: true,
      sortValue: row => row.ownerAttribution === 'not-applicable' ? null : row.ownerName ?? row.ownerId, cell: row => <div className="max-w-60 break-all">
      {row.ownerAttribution === 'not-applicable' ? 'Not applicable' : row.ownerName ?? row.ownerId ?? NOT_REPORTED}
      {row.ownerAttribution === 'flow-creator-proxy' && <p className="portal-standard-muted text-xs">Flow creator proxy, not verified current ownership</p>}
    </div> },
    { key: 'creatorId', header: 'Creator', sortable: true,
      sortValue: row => row.creatorApplicable ? row.creatorName ?? row.creatorId : null,
      cell: row => row.creatorApplicable ? row.creatorName ?? row.creatorId ?? NOT_REPORTED : 'Not applicable' },
    { key: 'environmentManaged', header: 'Managed Environment', sortable: true,
      sortValue: row => row.environmentManaged === null ? null : Number(row.environmentManaged),
      cell: row => row.environmentManaged === null ? 'Unknown / not applicable' : describe(row.environmentManaged) },
    { key: 'lastUsed', header: 'Latest reported usage', sortable: true,
      sortValue: row => row.usageTracked ? row.lastUsed : null, cell: row => row.usageTracked ? describe(row.lastUsed) : 'Not applicable' },
    { key: 'createdAt', header: 'Created', sortable: true, sortValue: row => row.createdAt, cell: row => describe(row.createdAt) },
  ], [])
  const sortedResources = useMemo(() => inventoryTableRows(rows,
    resourceColumns.map(column => ({ key: column.key, label: column.key })),
    { query: '', column: '', sort: resourceSort },
    (row, key) => resourceColumns.find(column => column.key === key)?.sortValue?.(row),
  ).map(item => item.row), [rows, resourceColumns, resourceSort])
  const total = filters.view === 'resources' ? rows.length : buckets.length
  const currentPage = Math.min(page, Math.max(1, Math.ceil(total / 25)))
  const pageStart = (currentPage - 1) * 25
  const coverageLabel = snapshot.coverage.complete ? 'Provider scan complete' : 'Partial / completeness unknown'
  const exportRows = () => {
    try {
      const metadata = { tenantId: snapshot.tenantId, retrievedAt: snapshot.retrievedAt, coverage: coverageLabel,
        appliedFilters: JSON.stringify(filters), appliedSort: filters.view === 'resources' ? JSON.stringify(resourceSort) : '' }
      const data = filters.view === 'resources' ? sortedResources.map(row => ({ ...metadata, ...row }))
        : buckets.map(({ filter: _filter, ...row }) => ({ ...metadata, ...row }))
      const keys = Object.keys(data[0] ?? metadata)
      const csv = buildDataTableCsv(data, keys.map(key => ({
        key, header: key, value: (row: Record<string, unknown>) => row[key],
      })))
      triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), `${reportId}-${filters.view}.csv`)
      setDownloadError(null)
    } catch {
      setDownloadError('Unable to prepare the CSV download. Try downloading the JSON snapshot.')
    }
  }
  const headline = reportId === 'resource-landscape'
    ? [
      ['Inventory records', metrics.inventoryRecords, 'All returned types, including usage telemetry.'],
      ['Resources', metrics.resources, `${metrics.usageRecords.toLocaleString('en-US')} telemetry records counted separately.`],
      ['Distinct resource types', metrics.distinctTypes, 'Includes newly observed types; no fixed-type allowlist.'],
      ['Reported quarantined', metrics.quarantined, 'Only explicit true flags, not inferred restrictions.'],
    ] as const : reportId === 'environment-footprint' ? [
      ['Environment IDs', metrics.environments, 'Distinct IDs, including environments not resolved in inventory.'],
      ['Reported resource regions', metrics.regions, 'Not a guarantee of workload data residency.'],
      ['Unresolved environment context', metrics.unresolvedEnvironment, `${metrics.missingEnvironment} resources have no environment ID; some may be tenant-level.`],
      ['Unknown environment management', metrics.environmentManagementUnknown, 'Includes unavailable / inapplicable environment context.'],
    ] as const : [
      ['Reported owner IDs', metrics.owners, 'Excludes unreliable flow creator proxies from the owner KPI.'],
      ['Creator IDs', metrics.creators, 'Creation attribution, not current ownership.'],
      ['No reported owner ID', metrics.missingOwner, `${metrics.flowCreatorProxy} flow records separately use creator-proxy ownership.`],
      ['No reported creator ID', metrics.missingCreator, 'Only applicable resource types; not proof of an abandoned asset.'],
    ] as const
  return <div className="min-w-0 space-y-5">
    <div role="status" className="portal-strip rounded-xl border p-4 text-sm">
      <p className="font-semibold">{coverageLabel} · {rows.length.toLocaleString('en-US')} filtered records of {snapshot.resources.length.toLocaleString('en-US')} unique loaded records</p>
      <p className="mt-1">{snapshot.coverage.pages} provider pages; {snapshot.coverage.duplicateRows} repeated identities removed.
        {!snapshot.coverage.complete && ` Counts describe loaded records only, not tenant totals. Reason: ${snapshot.coverage.reason}. Narrowing local filters cannot recover unloaded records.`}</p>
      <p className="mt-1 break-all">Tenant: {snapshot.tenantId} · Retrieved {snapshot.retrievedAt}; retrieval is not the inventory update time.</p>
    </div>
    <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {headline.map(([label, value, note]) => <Metric key={label} label={label} value={value} note={note} />)}
    </dl>
    <section aria-label="Activity and coverage" className="portal-card rounded-xl border p-4">
      <h3 className="font-semibold">Activity and attribution context</h3>
      <p className="mt-2 text-sm">In the last {filters.days} days: <strong>{metrics.recentCreations}</strong> reported creations and <strong>{metrics.active}</strong> resources with reported usage.
        {' '}<strong>{metrics.olderUsage}</strong> have older reported usage; <strong>{metrics.usageUnknown}</strong> tracked resources have no usable usage timestamp;
        {' '}<strong>{metrics.usageNotApplicable}</strong> resources do not support this usage feed.</p>
      <p className="portal-standard-muted mt-2 text-xs">No usage record does not mean inactive. Modification age is not usage.
        {' '}{metrics.creationUnknown} resources have no creation timestamp and {metrics.creationInvalid} have an invalid timestamp.
        {' '}{snapshot.coverage.unmatchedUsageRecords} usage records could not be matched and {snapshot.coverage.ambiguousUsageRecords} were ambiguous; ambiguous records were not attributed.
        Counts above describe the current filters, while these matching diagnostics describe the full loaded scan.</p>
    </section>
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-semibold">Report view</legend>
      <div className="flex flex-wrap gap-2">
        {CONSOLIDATED_VIEWS[reportId].map(view => <button key={view} type="button" aria-pressed={filters.view === view}
          className={`portal-btn ${filters.view === view ? 'portal-btn-primary' : 'portal-btn-secondary'}`}
          onClick={() => { setPage(1); onFiltersChange({ ...filters, view }) }}>{viewLabels[view]}</button>)}
      </div>
    </fieldset>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm">{filters.view === 'resources'
        ? 'Expand a resource to inspect its metadata. Sorting applies to all matching loaded records before pagination and export, not just this page. Sort order is not saved in filter links.'
        : 'Select a group to cross-filter the resource drilldown.'}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="portal-btn portal-btn-secondary" disabled={!total} onClick={exportRows}>Export filtered {filters.view === 'resources' ? 'resources' : 'summary'} CSV</button>
        <button type="button" className="portal-btn portal-btn-secondary" onClick={() => {
          try {
            triggerDownload(new Blob([JSON.stringify({ ...snapshot,
              resources: filters.view === 'resources' ? sortedResources : rows, appliedFilters: filters,
              appliedSort: filters.view === 'resources' ? resourceSort : null }, null, 2)],
              { type: 'application/json' }), `${reportId}-filtered-snapshot.json`)
            setDownloadError(null)
          } catch { setDownloadError('Unable to prepare the JSON download. Try the CSV export.') }
        }}>Download filtered JSON</button>
      </div>
    </div>
    {downloadError && <p role="alert">{downloadError}</p>}
    {filters.view === 'resources' ? <DataTable
      caption="Filtered inventory resource drilldown" columns={resourceColumns} rows={sortedResources.slice(pageStart, pageStart + 25)}
      getRowKey={row => row.id} loadedCount={rows.length}
      sort={resourceSort} onSortChange={sort => { setResourceSort(sort); setPage(1) }}
      emptyMessage="No loaded inventory records match these filters. This does not establish absence in the tenant."
      pagination={{ page: currentPage, pageSize: 25, totalItems: total, onPageChange: setPage }}
      scrollRegion={{ label: 'Resource drilldown', maxHeight: '65vh' }}
      expandable={{ rowLabel: row => row.displayName ?? row.name ?? row.id,
        renderExpandedRow: row => <dl className="grid gap-3 p-3 sm:grid-cols-2 xl:grid-cols-3">
          {detailFields.map(([key, label]) => <div key={key} className="min-w-0">
            <dt className="portal-standard-muted text-xs">{label}</dt><dd className="mt-1 break-all text-sm">{describe(row[key])}</dd>
          </div>)}
        </dl> }}
    /> : <DataTable
      caption={`${viewLabels[filters.view]} distribution of filtered inventory records`}
      columns={columns} rows={buckets.slice(pageStart, pageStart + 25)} getRowKey={row => row.key}
      loadedCount={buckets.length}
      emptyMessage="No loaded groups match these filters. Clear filters or refresh the scan."
      pagination={{ page: currentPage, pageSize: 25, totalItems: total, onPageChange: setPage }}
      scrollRegion={{ label: 'Inventory distribution', maxHeight: '65vh' }}
    />}
  </div>
}

function ScopedInventoryConsolidatedReport({ reportId, requestedTenantId, initialFilters, initialError, onApplyFilters }: {
  reportId: ConsolidatedReportId
  requestedTenantId?: string
  initialFilters?: ConsolidatedFilters
  initialError?: string
  onApplyFilters: (filters: ConsolidatedFilters) => void
}) {
  const [filters, setFilters] = useState(() => initialFilters ?? consolidatedFiltersSchema.parse({ view: CONSOLIDATED_VIEWS[reportId][0] }))
  const [draft, setDraft] = useState(filters)
  const [snapshot, setSnapshot] = useState<ConsolidatedSnapshot | null>(null)
  const [error, setError] = useState<string | null>(initialError ?? null)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [loading, setLoading] = useState(!initialError)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (initialError) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 120_000)
    let active = true
    setLoading(true)
    setError(null)
    setSnapshot(null)
    void (async () => {
      try {
        const params = new URLSearchParams()
        if (requestedTenantId) params.set('tenant', requestedTenantId)
        const response = await fetch(`/api/power-platform/inventory-reports/${reportId}?${params}`, {
          cache: 'no-store', signal: controller.signal,
        })
        const payload: unknown = await response.json().catch(() => null)
        if (!response.ok) {
          if (active) setError(consolidatedFailureMessage(response.status, payload))
          return
        }
        const parsed = consolidatedSnapshotSchema.safeParse(payload)
        if (!parsed.success || parsed.data.reportId !== reportId
          || (requestedTenantId && parsed.data.tenantId.toLowerCase() !== requestedTenantId.toLowerCase())) {
          if (active) setError('The inventory response did not match this report and tenant. Refresh before continuing.')
          return
        }
        if (active) setSnapshot(parsed.data)
      } catch {
        if (active) setError(controller.signal.aborted
          ? 'The inventory scan timed out. No complete results are available; retry after checking service availability.'
          : 'Unable to load the inventory scan. Check your connection and try again.')
      } finally {
        window.clearTimeout(timer)
        if (active) setLoading(false)
      }
    })()
    return () => { active = false; controller.abort(); window.clearTimeout(timer) }
  }, [reportId, requestedTenantId, revision, initialError])
  const apply = (next: ConsolidatedFilters) => { setValidationError(null); setFilters(next); setDraft(next); onApplyFilters(next) }
  const facets = (key: 'resourceType' | 'environmentId' | 'region' | 'environmentType') => {
    const values = new Map<string, string>()
    for (const row of snapshot?.resources ?? []) {
      const value = row[key]
      if (value) values.set(value.toLowerCase(), key === 'environmentId' && row.environmentName ? `${row.environmentName} (${value})` : value)
    }
    return [...values].sort((a, b) => a[1].localeCompare(b[1]))
  }
  const activeFilters = Object.entries(filters).filter(([key, value]) =>
    key !== 'view' && (key === 'days' ? value !== '30' : value && value !== 'all')).length
  return <section aria-label="Consolidated inventory report" className="min-w-0 space-y-5">
    <a className="inline-block underline" href={inventoryReportHref(reportId, requestedTenantId, filters)}>Link to applied report filters</a>
    <div className="portal-strip rounded-xl border p-4 text-sm">
      <p>One tenant-scoped Resource Query scan powers every view, including environment records and usage telemetry.
        All reported resource types are retained; desktop flows available only in Dataverse remain in their specialized report.</p>
      <p className="mt-2">Inventory is delayed and may be incomplete. Missing metadata is not proof of absence.
        Flow owner fields can describe the creator rather than current ownership; model-driven apps and connector catalog records do not have supported owner metadata.
        Names are shown when inventory reports them; otherwise IDs remain visible.</p>
      <a className="mt-2 inline-block underline" href="https://learn.microsoft.com/en-us/power-platform/admin/inventory-schema" target="_blank" rel="noopener noreferrer">Microsoft inventory schema (opens in a new tab)</a>
    </div>
    {!initialError && <details className="portal-card min-w-0 rounded-xl border p-4">
      <summary className="cursor-pointer font-semibold">Filters and activity window
        <span className="portal-standard-muted ml-2 text-sm font-normal">{activeFilters ? `${activeFilters} applied` : 'All loaded records'}</span>
      </summary>
      <form className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-4"
      onSubmit={event => {
        event.preventDefault()
        const parsed = consolidatedFiltersSchema.safeParse(draft)
        if (parsed.success) apply(parsed.data)
        else setValidationError('Check the filter lengths and activity window (1-365 days).')
      }}>
      <label className="min-w-0 text-sm font-semibold">Search all loaded metadata
        <input className="portal-input mt-2 min-h-11 w-full px-3 py-2" value={draft.search} maxLength={512}
          onChange={event => setDraft({ ...draft, search: event.target.value })} /></label>
      {([
        ['resourceType', 'Resource type'], ['environmentId', 'Environment'],
        ['region', 'Reported resource region'], ['environmentType', 'Environment type'],
      ] as const).map(([key, label]) => <label key={key} className="min-w-0 text-sm font-semibold">{label}
        <select className="portal-input mt-2 min-h-11 w-full px-3 py-2" value={draft[key].toLowerCase()} onChange={event => setDraft({ ...draft, [key]: event.target.value })}>
          <option value="">All loaded values</option><option value={MISSING_FILTER}>Not reported / not applicable</option>
          {draft[key] && draft[key] !== MISSING_FILTER && !facets(key).some(([value]) => value === draft[key].toLowerCase())
            && <option value={draft[key].toLowerCase()}>{draft[key]} (not loaded)</option>}
          {facets(key).map(([value, name]) => <option key={value} value={value}>{key === 'resourceType' ? `${resourceTypeLabel(value)} (${name})` : name}</option>)}
        </select></label>)}
      {([['ownerId', 'Reported owner ID'], ['creatorId', 'Creator ID']] as const).map(([key, label]) =>
        <label key={key} className="min-w-0 text-sm font-semibold">{label}
          <input className="portal-input mt-2 min-h-11 w-full px-3 py-2" maxLength={512} value={draft[key]}
            onChange={event => setDraft({ ...draft, [key]: event.target.value })} /></label>)}
      <label className="text-sm font-semibold">Managed Environment
        <select className="portal-input mt-2 min-h-11 w-full px-3 py-2" value={draft.managed}
          onChange={event => setDraft({ ...draft, managed: consolidatedFiltersSchema.shape.managed.parse(event.target.value) })}>
          <option value="all">All states</option><option value="managed">Explicitly managed</option>
          <option value="unmanaged">Explicitly unmanaged</option><option value="unknown">Unknown / not applicable</option>
        </select></label>
      <label className="text-sm font-semibold">Attribution coverage
        <select className="portal-input mt-2 min-h-11 w-full px-3 py-2" value={draft.attribution}
          onChange={event => setDraft({ ...draft, attribution: consolidatedFiltersSchema.shape.attribution.parse(event.target.value) })}>
          <option value="all">All records</option><option value="missing-owner">No reported owner ID</option>
          <option value="missing-creator">No reported creator ID</option><option value="flow-creator-proxy">Flow creator used as owner proxy</option>
        </select></label>
      <label className="text-sm font-semibold">Record kind
        <select className="portal-input mt-2 min-h-11 w-full px-3 py-2" value={draft.recordKind}
          onChange={event => setDraft({ ...draft, recordKind: consolidatedFiltersSchema.shape.recordKind.parse(event.target.value) })}>
          <option value="all">All inventory records</option><option value="resources">Resources (exclude usage telemetry)</option><option value="usage">Usage telemetry only</option>
        </select></label>
      <label className="text-sm font-semibold">Activity window in days
        <input className="portal-input mt-2 min-h-11 w-full px-3 py-2" type="number" min="1" max="365" required value={draft.days}
          onChange={event => setDraft({ ...draft, days: event.target.value })} /></label>
      <div className="flex flex-wrap items-end gap-2">
        <button type="submit" className="portal-btn portal-btn-primary">Apply filters</button>
        <button type="button" className="portal-btn portal-btn-secondary" onClick={() => apply(consolidatedFiltersSchema.parse({ view: filters.view }))}>Clear filters</button>
      </div>
      <p className="portal-standard-muted text-xs sm:col-span-2 xl:col-span-4">
        Filters cross-filter the loaded scan, not just the visible table page. Summary and resource exports include all matching loaded rows, with coverage metadata.
        {JSON.stringify(draft) !== JSON.stringify(filters) && ' Filters changed; select Apply filters to update results.'}
      </p>
      {validationError && <p role="alert" className="sm:col-span-2 xl:col-span-4">{validationError}</p>}
    </form></details>}
    <button type="button" className="portal-btn portal-btn-secondary" disabled={loading || !!initialError}
      onClick={() => setRevision(value => value + 1)}>{loading ? 'Scanning inventory...' : 'Refresh inventory scan'}</button>
    {loading && <p role="status">Reading inventory pages and reconciling resource, environment, and usage identities...</p>}
    {error && <div role="alert" className="rounded-xl border border-(--portal-standard-warning-text) bg-(--portal-standard-warning-bg) p-4 text-sm text-(--portal-standard-warning-text)">{error}</div>}
    {snapshot && !loading && <InventoryConsolidatedResults key={JSON.stringify(filters)} snapshot={snapshot}
      reportId={reportId} filters={filters} onFiltersChange={apply} />}
    {snapshot && <details className="portal-card rounded-xl border p-4">
      <summary className="cursor-pointer font-semibold">Source coverage and executed KQL</summary>
      <p className="mt-3 text-sm">This read-only query runs with tenant authorization and provider pagination (1,000 records per page, up to 25 pages).
        There are no joins that multiply resource counts. Usage timestamps are matched separately by resource identity, type and environment when reported; ambiguous matches remain unknown.
        Environment and resource regions are separate fields. Local filters are applied after reconciliation and do not alter this KQL.
        No external directory lookup is inferred when inventory does not include a principal name.</p>
      <pre className="mt-3 whitespace-pre-wrap break-all text-xs">{snapshot.kql}</pre>
    </details>}
  </section>
}
export default function InventoryConsolidatedReport(props: Parameters<typeof ScopedInventoryConsolidatedReport>[0]) {
  return <ScopedInventoryConsolidatedReport key={JSON.stringify([props.reportId, props.requestedTenantId, props.initialFilters, props.initialError])} {...props} />
}
