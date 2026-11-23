'use client'

import { useApiData } from '@/lib/apiClient'
import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
} from '@heroicons/react/24/outline'
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { ColumnsButton } from '@/components/ui/columns-button'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { TableSkeleton } from '@/app/components/Skeleton'
import ElasticRowDetailsModal, { type ElasticRow } from './ElasticRowDetailsModal'

export interface ElasticTable {
  logicalName: string
  schemaName: string | null
  entitySetName: string
  displayName: string
  displayCollectionName: string | null
  description: string | null
  primaryIdAttribute: string | null
  primaryNameAttribute: string | null
  isManaged: boolean
  isCustomEntity: boolean
}

interface ElasticRowsResponse {
  value?: ElasticRow[]
  hint?: string
}

type FetchError = Error & { details?: string; status?: number }

interface ElasticTableBrowserProps {
  instanceUrl: string
  table: ElasticTable
  /** Environment id when one is selected, used to build the Desktop Flow Run Logs deep link. */
  environmentId: string
}

/** Dataverse returns display strings as sibling `<column>@OData...` annotation keys. */
const FORMATTED_VALUE_SUFFIX = '@OData.Community.Display.V1.FormattedValue'

/** Columns that identify a log row are most useful on the left of a wide table. */
const COLUMN_PRIORITY = [
  'partitionid',
  'createdon',
  'modifiedon',
  'starttime',
  'endtime',
  'timestamp',
  'name',
  'type',
  'status',
  'level',
  'message',
  'ttlinseconds',
]

const DEFAULT_VISIBLE_COLUMN_COUNT = 10
const ROW_LIMITS = [25, 50, 100, 250, 500]

function readableError(error: FetchError | undefined, fallback: string): string {
  if (!error) return fallback
  return error.details || error.message || fallback
}

export function getFormattedValue(row: ElasticRow, column: string): string | null {
  const annotation = row[`${column}${FORMATTED_VALUE_SUFFIX}`]
  return typeof annotation === 'string' && annotation !== '' ? annotation : null
}

function toCellText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function truncate(value: string, max = 160): string {
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/**
 * Browses rows of one elastic table.
 *
 * The parent renders this with a key of instanceUrl + table, so switching table
 * remounts it and every query option below resets without a synchronizing effect.
 */
export default function ElasticTableBrowser({
  instanceUrl,
  table,
  environmentId,
}: ElasticTableBrowserProps) {
  const [rowLimit, setRowLimit] = useState(100)
  const [orderByColumn, setOrderByColumn] = useState('')
  const [orderByDirection, setOrderByDirection] = useState<'asc' | 'desc'>('desc')
  const [filterDraft, setFilterDraft] = useState('')
  const [appliedFilter, setAppliedFilter] = useState('')
  const [partitionDraft, setPartitionDraft] = useState('')
  const [appliedPartition, setAppliedPartition] = useState('')
  // null means "the user has not chosen columns yet", which lets the default
  // (first N columns) follow the discovered schema without an effect.
  const [hiddenColumns, setHiddenColumns] = useState<Set<string> | null>(null)
  const [showColumnPicker, setShowColumnPicker] = useState(false)
  const [selectedRow, setSelectedRow] = useState<ElasticRow | null>(null)

  const rowsEndpoint = useMemo(() => {
    const params = new URLSearchParams()
    params.set('instanceUrl', instanceUrl)
    params.set('entitySetName', table.entitySetName)
    params.set('$top', String(rowLimit))
    if (orderByColumn) params.set('$orderby', `${orderByColumn} ${orderByDirection}`)
    if (appliedFilter.trim()) params.set('$filter', appliedFilter.trim())
    if (appliedPartition.trim()) params.set('partitionId', appliedPartition.trim())
    return `/api/power-platform/dataverse/elastic-table?${params.toString()}`
  }, [
    instanceUrl,
    table.entitySetName,
    rowLimit,
    orderByColumn,
    orderByDirection,
    appliedFilter,
    appliedPartition,
  ])

  const {
    data: rowsData,
    error: rowsError,
    isLoading: rowsLoading,
    isValidating: rowsValidating,
    mutate: refreshRows,
  } = useApiData<ElasticRowsResponse>(rowsEndpoint, {
    revalidateOnFocus: false,
    dedupingInterval: 15000,
  })

  const rows = useMemo(() => rowsData?.value || [], [rowsData])

  const columns = useMemo(() => {
    const keys = new Set<string>()
    for (const row of rows) {
      for (const key of Object.keys(row)) {
        // Skip OData annotations and control properties — they are surfaced as
        // formatted values on their owning column rather than as columns of their own.
        if (!key.includes('@')) keys.add(key)
      }
    }

    const primaryId = table.primaryIdAttribute
    const order = primaryId ? [primaryId, ...COLUMN_PRIORITY] : COLUMN_PRIORITY

    return Array.from(keys).sort((a, b) => {
      const aRank = order.indexOf(a)
      const bRank = order.indexOf(b)
      if (aRank !== -1 && bRank !== -1) return aRank - bRank
      if (aRank !== -1) return -1
      if (bRank !== -1) return 1
      return a.localeCompare(b)
    })
  }, [rows, table.primaryIdAttribute])

  // A log table can carry dozens of columns, so start narrow and let the user widen.
  const visibleColumns = useMemo(() => {
    if (hiddenColumns === null) return columns.slice(0, DEFAULT_VISIBLE_COLUMN_COUNT)
    return columns.filter((column) => !hiddenColumns.has(column))
  }, [columns, hiddenColumns])

  const effectiveHidden = useMemo(
    () => hiddenColumns ?? new Set(columns.slice(DEFAULT_VISIBLE_COLUMN_COUNT)),
    [hiddenColumns, columns]
  )

  // Column visibility stays page-owned: the column set is discovered from the
  // returned rows and the default view follows that schema.
  const tableColumns = useMemo<DataTableColumn<ElasticRow>[]>(
    () => [
      ...visibleColumns.map((column) => ({
        key: column,
        header: <span className="font-mono">{column}</span>,
        label: column,
        className: 'max-w-md align-top',
        exportValue: (row: ElasticRow) => getFormattedValue(row, column) ?? toCellText(row[column]),
        cell: (row: ElasticRow) => {
          const text = getFormattedValue(row, column) ?? toCellText(row[column])
          return (
            <span className="block truncate" title={text}>
              {truncate(text)}
            </span>
          )
        },
      })),
      {
        key: '__details',
        header: 'Details',
        className: 'text-right align-top',
        exportable: false,
        cell: (row: ElasticRow) => (
          <button
            type="button"
            onClick={() => setSelectedRow(row)}
            className="rounded-md px-2 py-1 text-xs font-medium text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg) focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)"
          >
            View
          </button>
        ),
      },
    ],
    [visibleColumns]
  )

  const rowSearchText = (row: ElasticRow) =>
    columns
      .map((column) => `${toCellText(row[column])}\n${getFormattedValue(row, column) ?? ''}`)
      .join('\n')
  const rowKey = (row: ElasticRow, index: number) => {
    const primaryId = table.primaryIdAttribute
    const id = primaryId ? row[primaryId] : undefined
    return typeof id === 'string' && id ? id : `row-${index}`
  }

  const applyQueryOptions = () => {
    setAppliedFilter(filterDraft)
    setAppliedPartition(partitionDraft)
  }

  const queryOptionsDirty =
    filterDraft.trim() !== appliedFilter.trim() || partitionDraft.trim() !== appliedPartition.trim()

  return (
    <>
      {/* Query options */}
      <div className="mb-6 rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) p-4">
        <h2 className="mb-3 text-sm font-semibold text-(--portal-standard-text)">
          Query options
        </h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <div>
            <label
              htmlFor="row-limit"
              className="mb-1 block text-xs font-medium text-(--portal-standard-text)"
            >
              Rows to fetch
            </label>
            <select
              id="row-limit"
              value={rowLimit}
              onChange={(e) => setRowLimit(Number(e.target.value))}
              className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            >
              {ROW_LIMITS.map((limit) => (
                <option key={limit} value={limit}>
                  {limit}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="order-by"
              className="mb-1 block text-xs font-medium text-(--portal-standard-text)"
            >
              Sort by
            </label>
            <div className="flex gap-2">
              <select
                id="order-by"
                value={orderByColumn}
                onChange={(e) => setOrderByColumn(e.target.value)}
                className="min-w-0 flex-1 rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
              >
                <option value="">Default order</option>
                {columns.map((column) => (
                  <option key={column} value={column}>
                    {column}
                  </option>
                ))}
              </select>
              <select
                aria-label="Sort direction"
                value={orderByDirection}
                onChange={(e) => setOrderByDirection(e.target.value as 'asc' | 'desc')}
                disabled={!orderByColumn}
                className="rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-2 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) disabled:opacity-50"
              >
                <option value="desc">Desc</option>
                <option value="asc">Asc</option>
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="odata-filter"
              className="mb-1 block text-xs font-medium text-(--portal-standard-text)"
            >
              OData $filter
            </label>
            <input
              id="odata-filter"
              type="text"
              value={filterDraft}
              onChange={(e) => setFilterDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') applyQueryOptions()
              }}
              placeholder="createdon gt 2026-01-01T00:00:00Z"
              className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 font-mono text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            />
          </div>

          <div>
            <label
              htmlFor="partition-id"
              className="mb-1 block text-xs font-medium text-(--portal-standard-text)"
            >
              Partition ID
            </label>
            <input
              id="partition-id"
              type="text"
              value={partitionDraft}
              onChange={(e) => setPartitionDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') applyQueryOptions()
              }}
              placeholder="Optional — scopes the read to one partition"
              className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 font-mono text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={applyQueryOptions}
            disabled={!queryOptionsDirty}
            className="rounded-md bg-(--portal-standard-action) px-3 py-1.5 text-sm font-medium text-white hover:bg-(--portal-standard-action-hover) focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus) disabled:opacity-50"
          >
            Apply
          </button>
          <button
            type="button"
            onClick={() => void refreshRows()}
            className="inline-flex items-center gap-2 rounded-md border border-(--portal-standard-border) px-3 py-1.5 text-sm font-medium text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)"
          >
            <ArrowPathIcon
              className={`h-4 w-4 ${rowsValidating ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Refresh
          </button>
          {table.logicalName === 'flowlog' && (
            <Link
              href={
                environmentId
                  ? `/power-platform/flow-logs?environmentId=${encodeURIComponent(environmentId)}`
                  : `/power-platform/flow-logs?instanceUrl=${encodeURIComponent(instanceUrl)}`
              }
              className="inline-flex items-center gap-2 rounded-md border border-(--portal-standard-border) px-3 py-1.5 text-sm font-medium text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg) focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)"
            >
              <ArrowTopRightOnSquareIcon className="h-4 w-4" aria-hidden="true" />
              Open desktop flow run logs
            </Link>
          )}
          <span className="font-mono text-xs text-(--portal-standard-muted)">
            {table.entitySetName}
          </span>
        </div>
      </div>

      {/* Results */}
      {rowsLoading ? (
        <TableSkeleton rows={12} cols={6} />
      ) : rowsError ? (
        <div
          role="alert"
          className="rounded-lg border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-4 sm:p-6"
        >
          <h2 className="text-sm font-semibold text-(--portal-standard-danger-text)">
            Could not read {table.displayName}
          </h2>
          <p className="mt-1 text-sm text-(--portal-standard-danger-text)">
            {readableError(rowsError as FetchError, 'The query failed.')}
          </p>
          <p className="mt-2 text-xs text-(--portal-standard-danger-text)">
            Elastic tables reject some query shapes. Try clearing the sort, the $filter, or both.
            Child elastic tables can only be read through their parent record.
          </p>
        </div>
      ) : (
        <div className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel)">
          {showColumnPicker && columns.length > 0 && (
            <fieldset id="column-picker" className="border-b border-(--portal-standard-border) p-4">
              <legend className="mb-2 text-xs font-medium text-(--portal-standard-text)">
                Visible columns
              </legend>
              <div className="mb-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => setHiddenColumns(new Set())}
                  className="rounded-md border border-(--portal-standard-border) px-2 py-1 text-xs text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
                >
                  Show all
                </button>
                <button
                  type="button"
                  onClick={() => setHiddenColumns(new Set(columns.slice(1)))}
                  className="rounded-md border border-(--portal-standard-border) px-2 py-1 text-xs text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
                >
                  Show first only
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2 md:grid-cols-3 lg:grid-cols-4">
                {columns.map((column) => (
                  <label
                    key={column}
                    className="flex items-center gap-2 font-mono text-xs text-(--portal-standard-text)"
                  >
                    <input
                      type="checkbox"
                      checked={!effectiveHidden.has(column)}
                      onChange={(e) => {
                        const checked = e.target.checked
                        const next = new Set(effectiveHidden)
                        if (checked) next.delete(column)
                        else next.add(column)
                        setHiddenColumns(next)
                      }}
                      className="h-4 w-4 rounded border-(--portal-standard-border)"
                    />
                    <span className="truncate">{column}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <DataTable<ElasticRow>
            className="p-4"
            caption={`Rows from the ${table.displayName} elastic table`}
            columns={tableColumns}
            rows={rows}
            getRowKey={rowKey}
            search={{
              label: 'Search loaded rows',
              labelVisuallyHidden: true,
              placeholder: 'Search loaded rows',
              searchValue: rowSearchText,
            }}
            toolbar={
              <ColumnsButton
                onClick={() => setShowColumnPicker((prev) => !prev)}
                aria-expanded={showColumnPicker}
                aria-controls="column-picker"
                disabled={columns.length === 0}
                visibleCount={visibleColumns.length}
                totalCount={columns.length}
              />
            }
            emptyMessage={`No rows returned. ${table.displayName} is empty, or the current filter matched nothing.`}
            filteredEmptyMessage="No loaded rows match your search."
          />

          {rows.length >= rowLimit && (
            <p className="border-t border-(--portal-standard-border) p-4 text-center text-sm text-(--portal-standard-muted)">
              Showing the first {rowLimit.toLocaleString()} rows. Raise the row limit or narrow the
              $filter to see more.
            </p>
          )}
        </div>
      )}

      <ElasticRowDetailsModal
        open={!!selectedRow}
        onClose={() => setSelectedRow(null)}
        row={selectedRow}
        tableDisplayName={`${table.displayName} (${table.logicalName})`}
        columns={columns}
        getFormattedValue={getFormattedValue}
      />
    </>
  )
}
