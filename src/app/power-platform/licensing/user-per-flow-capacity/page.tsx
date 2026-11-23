'use client'

import { useState, useCallback, useId, useRef } from 'react'
import { ArrowPathIcon, ArrowRightIcon, FunnelIcon, UserGroupIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'
import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { formatAbsoluteDateTime } from '@/lib/time'

interface UserPerFlowRecord {
  consumptionDate: string
  consumptionUnits: number
  environmentId: string
  flowContext: string
  flowLicenseCategorization: string
  resourceId: string
  tenantId: string
  userId: string
}

interface UserPerFlowResponse {
  currentPage: number
  records: UserPerFlowRecord[]
}

// Default start date: 30 days ago
function defaultStartDate(): string {
  const d = new Date()
  d.setDate(d.getDate() - 30)
  return d.toISOString().split('T')[0]
}

function defaultEndDate(): string {
  return new Date().toISOString().split('T')[0]
}

function formatDate(iso: string): string {
  return formatAbsoluteDateTime(iso)
}

interface AppliedQuery {
  startDate: string
  endDate: string
  environmentId: string
  userId: string
  flowContext: string
  flowLicenseCategorization: string
}

const PAGE_SIZE = 50

function buildQueryUrl(query: AppliedQuery, page: number): string {
  const params = new URLSearchParams({ startDate: query.startDate, pageNumber: String(page), pageSize: String(PAGE_SIZE) })
  if (query.endDate) params.set('endDate', query.endDate)
  if (query.environmentId) params.set('environmentId', query.environmentId)
  if (query.userId) params.set('userId', query.userId)
  if (query.flowContext) params.set('flowContext', query.flowContext)
  if (query.flowLicenseCategorization) params.set('flowLicenseCategorization', query.flowLicenseCategorization)
  return `/api/power-platform/licensing/user-per-flow-capacity?${params.toString()}`
}

const inputClass = 'portal-input w-full rounded-md px-3 py-2 text-sm'

interface CapacityRow extends UserPerFlowRecord {
  rowId: string
}

const CAPACITY_COLUMNS: DataTableColumn<CapacityRow>[] = [
  {
    key: 'userId',
    header: 'User ID',
    cell: (rec) => (
      <div className="max-w-[180px] truncate font-mono text-xs" title={rec.userId}>
        {rec.userId || '—'}
      </div>
    ),
    exportValue: (rec) => rec.userId,
    sortable: true,
    sortValue: (rec) => rec.userId ?? '',
    rowHeader: true,
    disableHiding: true,
  },
  {
    key: 'consumptionDate',
    header: 'Consumption date',
    cell: (rec) => <span className="whitespace-nowrap">{formatDate(rec.consumptionDate)}</span>,
    exportValue: (rec) => rec.consumptionDate,
    sortable: true,
    sortValue: (rec) => {
      const time = Date.parse(rec.consumptionDate)
      return Number.isNaN(time) ? null : time
    },
  },
  {
    key: 'consumptionUnits',
    header: 'Consumption units',
    cell: (rec) => rec.consumptionUnits?.toLocaleString() ?? '—',
    exportValue: (rec) => rec.consumptionUnits ?? '',
    numeric: true,
    sortable: true,
    sortValue: (rec) => rec.consumptionUnits ?? null,
  },
  {
    key: 'environmentId',
    header: 'Environment ID',
    cell: (rec) => (
      <div className="max-w-[180px] truncate font-mono text-xs" title={rec.environmentId}>
        {rec.environmentId || '—'}
      </div>
    ),
    exportValue: (rec) => rec.environmentId,
    sortable: true,
    sortValue: (rec) => rec.environmentId ?? '',
  },
  {
    key: 'flowContext',
    header: 'Flow context',
    cell: (rec) => rec.flowContext || '—',
    exportValue: (rec) => rec.flowContext,
    sortable: true,
    sortValue: (rec) => rec.flowContext ?? '',
  },
  {
    key: 'flowLicenseCategorization',
    header: 'License categorization',
    cell: (rec) =>
      rec.flowLicenseCategorization ? (
        <span className="portal-standard-status portal-standard-status-info">
          {rec.flowLicenseCategorization}
        </span>
      ) : (
        <span className="text-(--portal-standard-muted)">—</span>
      ),
    exportValue: (rec) => rec.flowLicenseCategorization,
    sortable: true,
    sortValue: (rec) => rec.flowLicenseCategorization ?? '',
  },
  {
    key: 'resourceId',
    header: 'Resource ID',
    cell: (rec) => (
      <div className="max-w-[160px] truncate font-mono text-xs" title={rec.resourceId}>
        {rec.resourceId || '—'}
      </div>
    ),
    exportValue: (rec) => rec.resourceId,
    sortable: true,
    sortValue: (rec) => rec.resourceId ?? '',
  },
]

export default function UserPerFlowCapacityPage() {
  const [startDate, setStartDate] = useState(defaultStartDate)
  const [endDate, setEndDate] = useState(defaultEndDate)
  const [environmentId, setEnvironmentId] = useState('')
  const [userId, setUserId] = useState('')
  const [flowContext, setFlowContext] = useState('')
  const [flowLicenseCategorization, setFlowLicenseCategorization] = useState('')
  const [pageNumber, setPageNumber] = useState(1)
  const pageSize = PAGE_SIZE

  const [data, setData] = useState<UserPerFlowResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hasQueried, setHasQueried] = useState(false)
  // Paging and Refresh always reuse the query that produced the displayed results, not the edited form.
  const [appliedQuery, setAppliedQuery] = useState<AppliedQuery | null>(null)
  const requestRef = useRef(0)
  const idPrefix = useId()

  const fetchData = useCallback(
    async (query: AppliedQuery, page: number) => {
      const requestId = ++requestRef.current
      setLoading(true)
      setError(null)
      try {
        const res = await fetch(buildQueryUrl(query, page))
        const json = await res.json().catch(() => null) as (UserPerFlowResponse & { error?: string }) | null
        if (requestId !== requestRef.current) return
        if (!res.ok || !json) {
          setError(json?.error || `The request failed with status ${res.status}.`)
          setData(null)
        } else {
          setData(json)
          setPageNumber(page)
        }
      } catch (err) {
        if (requestId !== requestRef.current) return
        setError(err instanceof Error ? err.message : 'Failed to fetch data')
        setData(null)
      } finally {
        if (requestId === requestRef.current) {
          setLoading(false)
          setHasQueried(true)
        }
      }
    },
    []
  )

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    if (!startDate) {
      setError('Start date is required.')
      return
    }
    if (endDate && endDate < startDate) {
      setError('End date must be on or after the start date.')
      return
    }
    const query: AppliedQuery = {
      startDate,
      endDate,
      environmentId: environmentId.trim(),
      userId: userId.trim(),
      flowContext: flowContext.trim(),
      flowLicenseCategorization: flowLicenseCategorization.trim(),
    }
    setAppliedQuery(query)
    void fetchData(query, 1)
  }

  const records = data?.records ?? []
  const rows: CapacityRow[] = records.map((rec, index) => ({ ...rec, rowId: `${pageNumber}-${index}` }))

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      {/* Header */}
      <PageHeader
        eyebrow="Power Platform"
        title="User per flow capacity source"
        description="View per-user consumption of Power Automate per-flow capacity licenses"
        icon={UserGroupIcon}
        accent="teal"
      />

      {/* Quick Links */}
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href="/power-platform/licensing/tenant-capacity"
          className="portal-btn portal-btn-secondary inline-flex items-center gap-2"
        >
          Tenant Capacity Details
          <ArrowRightIcon aria-hidden="true" className="h-3.5 w-3.5" />
        </Link>
        <Link
          href="/power-platform/licensing/billing-policies"
          className="portal-btn portal-btn-secondary inline-flex items-center gap-2"
        >
          Billing plans
          <ArrowRightIcon aria-hidden="true" className="h-3.5 w-3.5" />
        </Link>
      </div>

      {/* Filter Form */}
      <div className="portal-card rounded-2xl border border-(--portal-standard-border) p-4 sm:p-6">
        <div className="flex items-center gap-2 mb-4">
          <FunnelIcon aria-hidden="true" className="h-5 w-5 text-(--portal-standard-muted)" />
          <h2 className="text-base font-semibold text-(--portal-standard-text)">Query parameters</h2>
        </div>
        <form onSubmit={handleSearch} className="space-y-4">
          {/* Date range */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor={`${idPrefix}-start`} className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Start date <span aria-hidden="true" className="text-(--portal-standard-danger-text)">*</span>
              </label>
              <input
                id={`${idPrefix}-start`}
                type="date"
                value={startDate}
                onChange={e => setStartDate(e.target.value)}
                required
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor={`${idPrefix}-end`} className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                End date
              </label>
              <input
                id={`${idPrefix}-end`}
                type="date"
                value={endDate}
                onChange={e => setEndDate(e.target.value)}
                className={inputClass}
              />
            </div>
          </div>

          {/* Optional filters */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label htmlFor={`${idPrefix}-env`} className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Environment ID
              </label>
              <input
                id={`${idPrefix}-env`}
                type="text"
                value={environmentId}
                onChange={e => setEnvironmentId(e.target.value)}
                placeholder="GUID (optional)"
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor={`${idPrefix}-user`} className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                User ID
              </label>
              <input
                id={`${idPrefix}-user`}
                type="text"
                value={userId}
                onChange={e => setUserId(e.target.value)}
                placeholder="User identifier (optional)"
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor={`${idPrefix}-context`} className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Flow context
              </label>
              <input
                id={`${idPrefix}-context`}
                type="text"
                value={flowContext}
                onChange={e => setFlowContext(e.target.value)}
                placeholder="Flow context (optional)"
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor={`${idPrefix}-category`} className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                License categorization
              </label>
              <input
                id={`${idPrefix}-category`}
                type="text"
                value={flowLicenseCategorization}
                onChange={e => setFlowLicenseCategorization(e.target.value)}
                placeholder="License category (optional)"
                className={inputClass}
              />
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={loading || !startDate}
              className="portal-btn portal-btn-primary"
            >
              {loading ? (
                <ArrowPathIcon aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />
              ) : (
                <FunnelIcon aria-hidden="true" className="h-4 w-4" />
              )}
              {loading ? 'Loading…' : 'Query'}
            </button>
            {hasQueried && data && appliedQuery && (
              <button
                type="button"
                onClick={() => void fetchData(appliedQuery, pageNumber)}
                disabled={loading}
                className="portal-btn portal-btn-secondary"
              >
                <ArrowPathIcon aria-hidden="true" className="h-4 w-4" />
                Refresh
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Error */}
      {error && (
        <div role="alert" className="portal-card rounded-2xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-text)/5 p-4 sm:p-6">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="text-(--portal-standard-danger-text) text-xl">⚠️</span>
            <div className="flex-1">
              <h3 className="font-semibold text-(--portal-standard-danger-text) mb-1">Could not load capacity records</h3>
              <p className="text-sm text-(--portal-standard-text) whitespace-pre-wrap">{error}</p>
            </div>
          </div>
        </div>
      )}

      {/* Results */}
      {hasQueried && !error && (
        <div className="portal-card rounded-2xl border border-(--portal-standard-border)">
          {/* Table header bar */}
          <div className="px-4 sm:px-6 py-4 border-b border-(--portal-standard-border)">
            <h2 className="text-base font-semibold text-(--portal-standard-text)">
              Capacity source records
            </h2>
            {data && (
              <p role="status" className="text-sm text-(--portal-standard-muted) mt-0.5">
                Page {pageNumber} · {records.length} record{records.length !== 1 ? 's' : ''} on this page
                {records.length >= pageSize ? '. More records may be available on the next page.' : '.'}
              </p>
            )}
          </div>

          <div className="p-4 sm:p-6">
            <DataTable<CapacityRow>
              caption="Per-flow capacity results"
              columns={CAPACITY_COLUMNS}
              rows={rows}
              getRowKey={(rec) => rec.rowId}
              state={loading ? 'loading' : rows.length === 0 ? 'empty' : 'ready'}
              emptyMessage="No records found for the selected date range and filters."
              filteredEmptyMessage="No records on this page match that search."
              search={{
                label: 'Search records on this page',
                placeholder: 'Search by user, environment, flow context, or resource',
                searchValue: (rec) =>
                  [rec.userId, rec.environmentId, rec.flowContext, rec.flowLicenseCategorization, rec.resourceId].join(' '),
              }}
              columnPicker={{ storageKey: 'portal360.power-platform.user-per-flow-capacity.columns' }}
              exportFileName="power-platform-user-per-flow-capacity.csv"
              pagination={
                data && appliedQuery
                  ? {
                      page: pageNumber,
                      pageSize,
                      hasPrev: pageNumber > 1,
                      hasNext: records.length >= pageSize,
                      onPageChange: (page) => { void fetchData(appliedQuery, page) },
                    }
                  : undefined
              }
            />
          </div>
        </div>
      )}

      {/* Info panel when not yet queried */}
      {!hasQueried && !loading && (
        <div className="portal-card rounded-2xl border border-(--portal-standard-info-text)/30 bg-(--portal-standard-info-bg) p-4 sm:p-6">
          <div className="flex items-start gap-3">
            <UserGroupIcon aria-hidden="true" className="h-6 w-6 text-(--portal-standard-info-text) flex-shrink-0 mt-0.5" />
            <div>
              <h3 className="font-semibold text-(--portal-standard-text) mb-1">About this report</h3>
              <p className="text-sm text-(--portal-standard-muted)">
                This report shows per-user consumption of Power Automate per-flow capacity licenses. Use the
                query form above to specify a date range (required) and optional filters such as environment,
                user, flow context, or license categorization. Results are paginated — use the Prev/Next
                controls to navigate.
              </p>
              <p className="text-sm text-(--portal-standard-muted) mt-2">
                <strong>Required role:</strong> Power Platform Administrator or System Administrator.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
