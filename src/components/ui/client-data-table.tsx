'use client'

import * as React from 'react'
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { DataTable, type DataTableColumn, type DataTableProps, type DataTableSort } from './data-table'
import { buildDataTableCsv } from '@/lib/table/dataTableCsv'
import { triggerDownload } from '@/lib/exportUtils'

type SortValue = string | number | Date | null | undefined

function compareSortValues(left: SortValue, right: SortValue): number {
  const empty = (value: SortValue) => value === null || value === undefined || value === ''
  if (empty(left) && empty(right)) return 0
  if (empty(left)) return 1
  if (empty(right)) return -1
  if (typeof left === 'number' && typeof right === 'number') return left - right
  if (left instanceof Date && right instanceof Date) return left.getTime() - right.getTime()
  return String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: 'base' })
}

/** Filters, sorts, and pages every loaded row. Empty sort values always sort last. */
export function processClientRows<Row>({
  rows,
  columns,
  query,
  searchValue,
  sort,
  page,
  pageSize,
}: {
  rows: readonly Row[]
  columns: readonly DataTableColumn<Row>[]
  query: string
  searchValue?: (row: Row) => string
  sort: DataTableSort | null
  page: number
  pageSize: number
}) {
  const needle = query.trim().toLowerCase()
  const matched = needle && searchValue ? rows.filter((row) => searchValue(row).toLowerCase().includes(needle)) : [...rows]
  const sortColumn = sort ? columns.find((column) => column.key === sort.key) : undefined
  const sortValue = sortColumn?.sortValue
  const sorted = sort && sortValue
    ? matched
        .map((row, index) => ({ row, index }))
        .sort((left, right) => {
          const result = compareSortValues(sortValue(left.row), sortValue(right.row))
          const directed = sort.direction === 'asc' ? result : -result
          // Empty values stay last in both directions.
          const leftEmpty = compareSortValues(sortValue(left.row), null) === 0
          const rightEmpty = compareSortValues(sortValue(right.row), null) === 0
          if (leftEmpty !== rightEmpty) return leftEmpty ? 1 : -1
          return directed || left.index - right.index
        })
        .map((entry) => entry.row)
    : matched
  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize))
  const currentPage = Math.min(Math.max(1, page), totalPages)
  const offset = (currentPage - 1) * pageSize
  return { matched: sorted, pageRows: sorted.slice(offset, offset + pageSize), currentPage, totalPages, offset }
}

export interface ClientDataTableProps<Row> extends Pick<
  DataTableProps<Row>,
  'caption' | 'columns' | 'getRowKey' | 'state' | 'errorMessage' | 'onRetry' | 'emptyMessage' | 'filteredEmptyMessage' |
  'onRowClick' | 'toolbar' | 'actions' | 'truncation' | 'className' | 'scrollRegion' | 'expandable'
> {
  rows: Row[]
  searchLabel: string
  searchPlaceholder?: string
  searchValue?: (row: Row) => string
  defaultSort?: DataTableSort | null
  pageSize?: number
  /** Enables the column picker and persists visible columns under this key. */
  columnPickerKey?: string
  /** File name for the CSV export of every filtered row, not just the visible page. */
  exportFileName?: string
}

/**
 * DataTable with search, sort, and paging over every loaded row, plus a CSV export of all
 * filtered rows. DataTable alone filters and sorts only the rows it is given, so a
 * paged table needs this wrapper to keep those controls correct across pages.
 */
export function ClientDataTable<Row>({
  rows,
  columns,
  searchLabel,
  searchPlaceholder,
  searchValue,
  defaultSort = null,
  pageSize = 100,
  columnPickerKey,
  exportFileName,
  actions,
  ...tableProps
}: ClientDataTableProps<Row>) {
  const [query, setQuery] = React.useState('')
  const [sort, setSort] = React.useState<DataTableSort | null>(defaultSort)
  const [page, setPage] = React.useState(1)

  const { matched, pageRows, currentPage, offset } = React.useMemo(
    () => processClientRows({ rows, columns, query, searchValue, sort, page, pageSize }),
    [rows, columns, query, searchValue, sort, page, pageSize],
  )

  const exportAll = () => {
    const exportColumns = columns
      .filter((column) => column.exportable !== false)
      .map((column) => ({
        header: column.exportHeader ?? column.label ?? (typeof column.header === 'string' ? column.header : column.key),
        value: (row: Row, index: number) => {
          if (column.exportValue) return column.exportValue(row, index)
          if (column.sortValue) return column.sortValue(row)
          const rendered = column.cell(row, index)
          return typeof rendered === 'string' || typeof rendered === 'number' ? rendered : ''
        },
      }))
    triggerDownload(
      new Blob([buildDataTableCsv(matched, exportColumns)], { type: 'text/csv;charset=utf-8;' }),
      `${exportFileName}-${new Date().toISOString().split('T')[0]}.csv`,
    )
  }

  return (
    <DataTable<Row>
      {...tableProps}
      columns={columns}
      rows={pageRows}
      loadedCount={rows.length}
      sort={sort}
      onSortChange={(next) => { setSort(next); setPage(1) }}
      search={{
        value: query,
        onChange: (value) => { setQuery(value); setPage(1) },
        label: searchLabel,
        labelVisuallyHidden: true,
        placeholder: searchPlaceholder,
      }}
      columnPicker={columnPickerKey ? { storageKey: columnPickerKey } : undefined}
      actions={(
        <>
          {exportFileName && (
            <button type="button" onClick={exportAll} disabled={matched.length === 0} className="portal-btn portal-btn-secondary portal-btn-sm">
              <ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
              Export CSV
            </button>
          )}
          {actions}
        </>
      )}
      pagination={matched.length > pageSize ? {
        page: currentPage,
        pageSize,
        totalItems: matched.length,
        onPageChange: setPage,
      } : undefined}
      getRowKey={(row, index) => tableProps.getRowKey(row, offset + index)}
    />
  )
}

export default ClientDataTable
