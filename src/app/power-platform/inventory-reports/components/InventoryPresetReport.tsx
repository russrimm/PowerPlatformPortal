'use client'

import { useEffect, useMemo, useState } from 'react'
import { formatAbsoluteDateTime } from '@/lib/time'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { AccessStateNotice } from '@/components/ui/access-state'
import { resolveAccessState, type AccessState } from '@/lib/accessState'
import {
  INVENTORY_RESOURCE_TYPES,
  inventoryPresetPageSchema,
  inventoryReportFiltersSchema,
  inventoryReportSearchParams,
  PREVIEW_INVENTORY_RESOURCE_TYPES,
  type InventoryPresetPage,
  type InventoryReportFilters,
  type InventoryReportPreset,
} from '@/lib/power-platform/inventoryReportContracts'
import { inventoryReportHref } from '../inventoryReportView'

// Identifier columns the administrator already knows from the row; shown on request in a wide report.
const WIDE_REPORT_COLUMNS = 12
const HIDDEN_BY_DEFAULT_WHEN_WIDE = new Set(['id', 'tenantId'])

interface InventoryPresetReportProps {
  preset: InventoryReportPreset
  requestedTenantId?: string
  initialPresetFilters?: InventoryReportFilters
  onApplyFilters?: (filters: InventoryReportFilters) => void
}

interface SubmittedQuery {
  filters: InventoryReportFilters
  cursors: Array<string | null>
}

type PresetTableRow = { row: InventoryPresetPage['data'][number]; key: string }

function safeFailure(status: number): string {
  if (status === 401) return 'Sign in again before running this report.'
  if (status === 403) {
    return 'You do not have access to this inventory report in the selected tenant. Inventory needs the Global administrator, Power Platform administrator, or Dynamics 365 administrator role.'
  }
  if (status === 409) return 'Inventory reporting is not available for the selected tenant scope. Select the signed-in tenant and try again.'
  if (status === 400) return 'The report request was not accepted. Check the filters and run the report again.'
  if (status === 429) return 'Inventory requests are being throttled. Wait before trying again.'
  return 'Unable to load this inventory report. Try again later.'
}

function rowText(row: Record<string, unknown>): string {
  return Object.values(row).map(value => {
    if (value === null || value === undefined) return ''
    return typeof value === 'object' ? JSON.stringify(value) : String(value)
  }).join(' ').toLowerCase()
}

function ReportValue({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === '') return <>Not reported</>
  if (typeof value === 'object') {
    return <pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(value, null, 2)}</pre>
  }
  return <span className="break-words">{String(value)}</span>
}

function ScopedInventoryPresetReport({ preset, requestedTenantId, initialPresetFilters, onApplyFilters }: InventoryPresetReportProps) {
  const [draft, setDraft] = useState(() => initialPresetFilters ?? inventoryReportFiltersSchema.parse({}))
  const [query, setQuery] = useState<SubmittedQuery>(() => ({ filters: draft, cursors: [null] }))
  const [report, setReport] = useState<InventoryPresetPage | null>(null)
  // A report that needs an asset waits for one instead of sending a request the server would reject.
  const waitingForAsset = preset.requiresAsset === true && query.filters.asset.trim() === ''
  const [loading, setLoading] = useState(!waitingForAsset)
  const [error, setError] = useState<string | null>(null)
  // Why the report could not run, from the server's own flags and codes (never guessed from the status).
  const [access, setAccess] = useState<AccessState | null>(null)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [copyStatus, setCopyStatus] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const timeout = window.setTimeout(() => controller.abort(), 120_000)
    setReport(null)
    setError(null)
    setAccess(null)
    setCopyStatus(null)
    if (waitingForAsset) {
      setLoading(false)
      return
    }
    setLoading(true)
    void (async () => {
      // Same-tick cleanup can cancel a closed/replaced report before any query starts.
      await Promise.resolve()
      if (!active) return
      try {
        const params = inventoryReportSearchParams(preset, query.filters)
        if (requestedTenantId) params.set('tenant', requestedTenantId)
        const cursor = query.cursors.at(-1)
        if (cursor) params.set('skipToken', cursor)
        const response = await fetch(`/api/power-platform/inventory-reports/${preset.id}?${params}`, {
          signal: controller.signal,
          cache: 'no-store',
        })
        const payload: unknown = await response.json().catch(() => null)
        if (!response.ok) {
          if (active) {
            const state = resolveAccessState({ status: response.status, body: payload }, { subject: `the ${preset.name} report`, canRetry: true })
            setAccess(state)
            setError(state ? null : safeFailure(response.status))
          }
          return
        }
        const parsed = inventoryPresetPageSchema.safeParse(payload)
        if (!parsed.success || parsed.data.reportId !== preset.id
          || (requestedTenantId && parsed.data.tenantId.toLowerCase() !== requestedTenantId.toLowerCase())
          || parsed.data.hasMore !== !!parsed.data.skipToken
          || new Set(parsed.data.columns).size !== parsed.data.columns.length
          || (parsed.data.data.length > 0 && parsed.data.columns.length === 0)) {
          if (active) setError('The report response did not match the requested report and tenant. Refresh before continuing.')
          return
        }
        if (active) setReport(parsed.data)
      } catch {
        if (active) {
          setError(controller.signal.aborted
            ? 'The report timed out. Narrow the filters and try again.'
            : 'Unable to load this inventory report. Check your connection and try again.')
        }
      } finally {
        window.clearTimeout(timeout)
        if (active) setLoading(false)
      }
    })()
    return () => {
      active = false
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [preset, query, requestedTenantId, waitingForAsset])

  const rows = useMemo(() => {
    const occurrences = new Map<string, number>()
    return (report?.data ?? []).map(row => {
      const identity = JSON.stringify(row)
      const occurrence = occurrences.get(identity) ?? 0
      occurrences.set(identity, occurrence + 1)
      return { row, key: `${identity}:${occurrence}` }
    })
  }, [report])
  const tableColumns = useMemo<DataTableColumn<PresetTableRow>[]>(
    () => (report?.columns ?? []).map(column => ({
      key: column,
      header: column,
      className: 'align-top min-w-36 max-w-xl',
      cell: ({ row }) => <ReportValue value={row[column]} />,
      exportValue: ({ row }) => row[column],
    })),
    [report],
  )
  const dirty = JSON.stringify(draft) !== JSON.stringify(query.filters)
  const appliedHref = inventoryReportHref(preset.id, requestedTenantId, query.filters)
  const initiallyVisibleColumns = useMemo(() => {
    const columns = report?.columns ?? []
    return columns.length > WIDE_REPORT_COLUMNS ? columns.filter(column => !HIDDEN_BY_DEFAULT_WHEN_WIDE.has(column)) : columns
  }, [report])
  const totalText = report?.totalRecords === null || report?.totalRecords === undefined
    ? 'This is not a tenant-wide total.'
    : `The provider reports ${report.totalRecords.toLocaleString('en-US')} matching ${report.aggregate ? 'groups' : 'rows'} across all pages.`

  return (
    <section aria-label={`${preset.name} report`} className="min-w-0 space-y-4">
      <a href={appliedHref} className="inline-block underline">
        Link to applied report filters
      </a>
      <div className="portal-strip rounded-xl border p-4 text-sm">
        <p>{preset.notice}</p>
        <a className="mt-2 inline-block underline" href={preset.sourceUrl} target="_blank" rel="noopener noreferrer">
          {preset.sourceLabel ?? 'Microsoft inventory documentation'} (opens in a new tab)
        </a>
      </div>
      <form className="portal-card grid gap-4 rounded-xl border p-4 sm:grid-cols-2" onSubmit={event => {
        event.preventDefault()
        const parsed = inventoryReportFiltersSchema.safeParse(draft)
        if (!parsed.success) {
          setValidationError('Check the filters: owner must be a GUID, days must be 1-365, dates must be valid, and page size must be supported.')
          return
        }
        if (preset.supportsCreatedRange && parsed.data.createdAfter && parsed.data.createdBefore
          && parsed.data.createdAfter > parsed.data.createdBefore) {
          setValidationError('The created-on start date must not be after the end date.')
          return
        }
        if (preset.requiresAsset && !parsed.data.asset.trim()) {
          setValidationError('Enter an asset ID or name to run this report.')
          return
        }
        setValidationError(null)
        onApplyFilters?.(parsed.data)
        setQuery({ filters: parsed.data, cursors: [null] })
      }}>
        <label className="min-w-0 text-sm font-semibold">
          Exact asset ID, resource ID, or display name{preset.requiresAsset ? ' (required)' : ''}
          <input className="portal-input mt-2 w-full" maxLength={512} value={draft.asset} disabled={loading}
            aria-required={preset.requiresAsset === true}
            onChange={event => setDraft({ ...draft, asset: event.target.value })} />
        </label>
        {preset.supportsSearch && <label className="min-w-0 text-sm font-semibold">
          Search name, display name, or ID (contains)
          <input type="search" className="portal-input mt-2 w-full" maxLength={512} value={draft.search} disabled={loading}
            autoComplete="off" spellCheck={false}
            onChange={event => setDraft({ ...draft, search: event.target.value })} />
        </label>}
        {preset.supportsEnvironment && <label className="min-w-0 text-sm font-semibold">
          Environment ID
          <input className="portal-input mt-2 w-full" maxLength={512} value={draft.environmentId} disabled={loading}
            onChange={event => setDraft({ ...draft, environmentId: event.target.value })} />
        </label>}
        {preset.supportsOwner && <label className="min-w-0 text-sm font-semibold">
          Owner ID (GUID)
          <input className="portal-input mt-2 w-full" maxLength={36} value={draft.ownerId} disabled={loading}
            autoComplete="off" spellCheck={false}
            onChange={event => setDraft({ ...draft, ownerId: event.target.value })} />
        </label>}
        {preset.supportsResourceType && <label className="min-w-0 text-sm font-semibold">
          Resource type
          <select className="portal-input mt-2 w-full" value={draft.resourceType} disabled={loading}
            onChange={event => setDraft({
              ...draft, resourceType: inventoryReportFiltersSchema.shape.resourceType.parse(event.target.value),
            })}>
            <option value="All">All supported resource types</option>
            {INVENTORY_RESOURCE_TYPES.map(type => <option key={type} value={type}>
              {PREVIEW_INVENTORY_RESOURCE_TYPES.has(type) ? `${type} (preview)` : type}
            </option>)}
          </select>
        </label>}
        {preset.supportsCreatedRange && <label className="min-w-0 text-sm font-semibold">
          Created on or after
          <input type="date" className="portal-input mt-2 w-full" value={draft.createdAfter} disabled={loading}
            onChange={event => setDraft({ ...draft, createdAfter: event.target.value })} />
        </label>}
        {preset.supportsCreatedRange && <label className="min-w-0 text-sm font-semibold">
          Created on or before
          <input type="date" className="portal-input mt-2 w-full" value={draft.createdBefore} disabled={loading}
            onChange={event => setDraft({ ...draft, createdBefore: event.target.value })} />
        </label>}
        {preset.supportsDays && <label className="min-w-0 text-sm font-semibold">
          Window in days
          <input className="portal-input mt-2 w-full" type="number" min={1} max={365} step={1} required
            value={draft.days} disabled={loading} onChange={event => setDraft({ ...draft, days: event.target.value })} />
        </label>}
        <label className="min-w-0 text-sm font-semibold">
          Page size
          <select className="portal-input mt-2 w-full" value={draft.pageSize} disabled={loading}
            onChange={event => setDraft({
              ...draft, pageSize: inventoryReportFiltersSchema.shape.pageSize.parse(event.target.value),
            })}>
            {['100', '250', '500', '1000'].map(size => <option key={size} value={size}>Up to {size} rows</option>)}
          </select>
        </label>
        <div className="flex flex-wrap items-end gap-3">
          <button type="submit" className="portal-btn portal-btn-primary" disabled={loading}>Apply filters</button>
          <button type="button" className="portal-btn portal-btn-secondary" disabled={loading}
            onClick={() => setQuery({ filters: query.filters, cursors: [null] })}>Refresh</button>
        </div>
        <p className="text-sm sm:col-span-2">
          Filters apply before provider pagination. Refresh starts a new request at the first page using applied filters.
        </p>
        {dirty && <p className="text-sm sm:col-span-2">
          Filters changed. Apply filters to use them; paging and Refresh still use the previously applied filters.
        </p>}
        {validationError && <p role="alert" className="sm:col-span-2">{validationError}</p>}
      </form>
      {waitingForAsset && <p role="status" className="portal-strip rounded-xl border p-4 text-sm">
        Enter an asset ID or name and apply the filters to run this report.
      </p>}
      {loading && <p role="status">Loading inventory report...</p>}
      {error && <p role="alert" className="portal-strip rounded-xl border p-4">{error}</p>}
      {access && <AccessStateNotice state={access} onRetry={() => setQuery({ filters: query.filters, cursors: query.cursors })} />}
      {report && <>
        <div className="space-y-1 text-sm">
          <p className="break-all">Tenant: {report.tenantId}</p>
          <p>Retrieved: {formatAbsoluteDateTime(report.retrievedAt)}. Retrieval time is not the inventory update time.</p>
          <p role="status">{report.data.length} returned {report.data.length === 1 ? 'row' : 'rows'} on page {query.cursors.length}. {totalText}</p>
        </div>
        {report.notice !== preset.notice && <p className="portal-strip rounded-xl border p-4 text-sm">{report.notice}</p>}
        {report.resultTruncated && <p className="portal-strip rounded-xl border p-4 text-sm">
          Partial results: additional pages or provider truncation may limit these results.
          Counts and missing matches may be incomplete. Narrow the filters.
        </p>}
        {report.hasMore ? <p className="text-sm">More results are available. Next page loads only the next provider page.</p>
          : <p className="text-sm">No continuation was returned for this query. This does not establish complete tenant inventory.</p>}
        {report.data.length === 0 ? <p className="portal-card rounded-xl border p-4">
          No matching rows were returned on this page. Missing inventory metadata is not proof of absence.
        </p> : <DataTable
          caption={`${preset.name}: current provider page`}
          columns={tableColumns}
          rows={rows}
          getRowKey={({ key }) => key}
          scrollRegion={{ label: 'Inventory page results', maxHeight: 'none' }}
          search={{
            label: 'Search this page', placeholder: 'Contains…', searchValue: ({ row }) => rowText(row),
          }}
          columnPicker={{
            storageKey: `portal360.power-platform.inventory-preset.${preset.id}.columns`,
            initiallyVisible: initiallyVisibleColumns,
          }}
          exportFileName={`${preset.id}-page-${query.cursors.length}.csv`}
        />}
        <details className="portal-card rounded-xl border p-4">
          <summary className="cursor-pointer font-semibold">Executed KQL (read-only)</summary>
          <p className="mt-2 text-sm">Generated from the same query tree submitted to the inventory API. This is not an editable query runner.</p>
          <pre className="mt-3 whitespace-pre-wrap break-all text-xs">{report.kql}</pre>
          <button type="button" className="portal-btn portal-btn-secondary mt-3" onClick={async () => {
            try {
              await navigator.clipboard.writeText(report.kql)
              setCopyStatus('KQL copied.')
            } catch {
              setCopyStatus('Unable to copy KQL. Select and copy the query text manually.')
            }
          }}>Copy KQL</button>
          {copyStatus && <p role="status" className="mt-2 text-sm">{copyStatus}</p>}
        </details>
      </>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm">Page {query.cursors.length}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="portal-btn portal-btn-secondary"
            disabled={loading || query.cursors.length <= 1}
            onClick={() => setQuery({ filters: query.filters, cursors: query.cursors.slice(0, -1) })}>Previous page</button>
          <button type="button" className="portal-btn portal-btn-secondary"
            disabled={loading || !report?.hasMore || !report.skipToken}
            onClick={() => {
              if (report?.skipToken) setQuery({ filters: query.filters, cursors: [...query.cursors, report.skipToken] })
            }}>Next page</button>
        </div>
      </div>
    </section>
  )
}

export default function InventoryPresetReport(props: InventoryPresetReportProps) {
  return <ScopedInventoryPresetReport
    key={JSON.stringify([props.preset.id, props.requestedTenantId, props.initialPresetFilters])} {...props} />
}
