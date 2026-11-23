'use client'
import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronRightIcon } from '@heroicons/react/20/solid'

import ColumnPicker from '@/app/components/ColumnPicker'
import { ColumnsButton } from '@/components/ui/columns-button'
import { RowSelectionCell, RowSelectionHeader } from '@/app/components/RowSelection'
import { buildDataTableCsv, type DataTableCsvColumn } from '@/lib/table/dataTableCsv'
import { triggerDownload } from '@/lib/exportUtils'

export type SortDirection = 'asc' | 'desc'
export type DataTableState = 'loading' | 'error' | 'denied' | 'empty' | 'ready'

export interface DataTableColumn<Row> {
  /** Stable key. Also the sort key reported to `onSortChange`. */
  key: string
  /** Visible column header text. Used as the accessible name for the sort button. */
  header: React.ReactNode
  /**
   * Plain-text label for column picker and CSV export. Defaults to `header`
   * when it is already text, then to `key`.
   */
  label?: string
  /** CSV header label. Defaults to `label`. */
  exportHeader?: string
  /**
   * Cell renderer. Receives the row and its index.
   * Return `null`/`undefined` to render an empty cell.
   */
  cell: (row: Row, rowIndex: number) => React.ReactNode
  /** Enables the sort control on this column's header. */
  sortable?: boolean
  /** Value used for built-in client-side sorting when `onSortChange` is omitted. */
  sortValue?: (row: Row) => string | number | Date | null | undefined
  /** Value used for CSV export. Defaults to `sortValue` where possible. */
  exportValue?: (row: Row, rowIndex: number) => unknown
  /** Excludes the column from CSV export. */
  exportable?: boolean
  /** Prevents this column from being hidden by the column picker. */
  disableHiding?: boolean
  /** Right-align and use tabular numerals. */
  numeric?: boolean
  /**
   * Marks this column as the row's header cell. Exactly one column should set
   * this; it renders `<th scope="row">` instead of `<td>` so screen readers can
   * announce which row a cell belongs to.
   */
  rowHeader?: boolean
  /** Optional column width, e.g. `'20%'` or `'12rem'`. */
  width?: string
  /** Extra classes for the `<td>`/`<th>` in this column. */
  className?: string
  /**
   * Hides the header text visually while keeping it available to assistive
   * technology. Use for action/icon columns that have no visible title.
   */
  headerVisuallyHidden?: boolean
  /**
   * Extra content rendered inside this column's `<th>` after its label or sort
   * button, for example a column-resize handle. It is not part of the sort
   * button, so interactive controls are allowed. Position it against the `<th>`
   * (`absolute`); the header is positioned automatically while this is set.
   */
  headerAddon?: React.ReactNode
}

export interface DataTableSort {
  key: string
  direction: SortDirection
}

export interface DataTablePagination {
  /** 1-based current page number. */
  page: number
  /** Rows per page. Only used to derive the page count from `totalItems`. */
  pageSize?: number
  /**
   * Total row count across all pages. Omit for cursor-style sources (Microsoft
   * Graph `@odata.nextLink`, ARM `nextLink`) that cannot report a total — supply
   * `hasNext`/`hasPrev` instead.
   */
  totalItems?: number
  /** Explicit next/previous availability. Takes precedence over `totalItems`. */
  hasNext?: boolean
  hasPrev?: boolean
  onPageChange: (page: number) => void
}

export interface DataTableSearch<Row> {
  /** Controlled value. Omit for DataTable-managed search state. */
  value?: string
  onChange?: (value: string) => void
  /** Visible label that states the search scope, e.g. "Search loaded mailboxes". */
  label: string
  /** Keep the label as the input's accessible name but hide it visually; pair with a descriptive `placeholder`. */
  labelVisuallyHidden?: boolean
  placeholder?: string
  clearLabel?: string
  /** Optional row text for client-side filtering. */
  searchValue?: (row: Row) => string
}

export interface DataTableColumnPicker {
  enabled?: boolean
  label?: string
  storageKey?: string
  initiallyVisible?: readonly string[]
}

export interface DataTableTruncation {
  /** `false` means more records exist upstream than are shown. */
  complete?: boolean
  /** How many records the page actually received. Defaults to the filtered row count. */
  shownCount?: number
  /** Plural noun for records, e.g. "mailboxes". */
  noun: string
  /** Optional guidance to narrow filters or visit a native portal. */
  action?: string
}

export interface DataTableSelection<Row> {
  /** Currently selected row keys, matching `getRowKey`. */
  selectedKeys: readonly string[]
  onSelectionChange: (keys: string[]) => void
  /** Accessible label for a row's checkbox, e.g. `Select ${device.displayName}`. */
  rowLabel: (row: Row) => string
}

export interface DataTableExpansion<Row> {
  /** Content of the full-width detail row shown beneath an expanded row. */
  renderExpandedRow: (row: Row, rowIndex: number) => React.ReactNode
  /** Row label for accessible names: the toggle is named `Expand row for ${rowLabel(row)}`. */
  rowLabel: (row: Row) => string
  /** Rows for which this returns false get an empty cell instead of a toggle. Default: every row expands. */
  getRowCanExpand?: (row: Row) => boolean
  /**
   * Initial state for uncontrolled expansion: `true` opens every expandable row,
   * an array opens those row keys. Rows that load later follow the same default
   * until the user toggles them.
   */
  defaultExpanded?: boolean | readonly string[]
  /** Controlled expanded row keys (matching `getRowKey`). Requires `onExpandedChange`; omit both for uncontrolled expansion. */
  expandedKeys?: readonly string[]
  onExpandedChange?: (keys: string[]) => void
}

export interface DataTableProps<Row> {
  /**
   * Accessible name for the table, rendered as a `<caption>`. Required — a table
   * without a name is the single most common screen-reader complaint.
   */
  caption: string
  /** Hide the caption visually but keep it for assistive technology. Default: true. */
  captionVisuallyHidden?: boolean
  columns: DataTableColumn<Row>[]
  rows: Row[]
  /**
   * Total rows the caller holds when `rows` is only the current page of a larger
   * loaded set. Used for the "Showing X of Y loaded" text.
   */
  loadedCount?: number
  /** Stable React key per row. */
  getRowKey: (row: Row, index: number) => string
  /** Controlled sort state. Omit to let the table sort client-side with `sortValue`. */
  sort?: DataTableSort | null
  defaultSort?: DataTableSort | null
  /** Called when a sortable header is activated. Omit to use built-in client-side sort. */
  onSortChange?: (sort: DataTableSort) => void
  loading?: boolean
  /** Human-readable error message. Rendered instead of rows. */
  error?: string | null
  /** Distinct collection state. Old `loading`/`error` props still work when this is omitted. */
  state?: DataTableState
  deniedMessage?: React.ReactNode
  emptyMessage?: React.ReactNode
  filteredEmptyMessage?: React.ReactNode
  errorMessage?: React.ReactNode
  onRetry?: () => void
  retryLabel?: string
  pagination?: DataTablePagination
  /** Slot rendered before built-in search/export/column controls. */
  toolbar?: React.ReactNode
  /** Primary page actions (for example "New policy") rendered in the right-hand control group after Export and Columns. */
  actions?: React.ReactNode
  /** Labelled search control. Use `searchValue` for DataTable-managed filtering. */
  search?: DataTableSearch<Row>
  /** Backward-compatible shorthand for `search.searchValue`. */
  searchValue?: (row: Row) => string
  /** Opt in to the shared column picker. */
  columnPicker?: boolean | DataTableColumnPicker
  /** Exports visible columns and filtered rows. */
  exportFileName?: string
  /** Keeps the shared sticky header. Set to false to override the CSS with `position: static`. */
  stickyHeader?: boolean
  /** Warns when an upstream page cap means more records exist than are shown. */
  truncation?: DataTableTruncation
  /** Extra classes on the outer container. */
  className?: string
  /** Number of skeleton rows to show while loading. Default: 5. */
  skeletonRows?: number
  /** Opt-in bounded, keyboard-focusable scroll region. */
  scrollRegion?: {
    label: string
    maxHeight: string
    ref?: React.Ref<HTMLDivElement>
    onScroll?: React.UIEventHandler<HTMLDivElement>
  }
  /**
   * Opt-in pointer convenience: clicking anywhere in a ready row invokes this,
   * mirroring the primary cell control. It is ignored when the click starts on
   * an interactive descendant (button/link/form control) or ends a text
   * selection, so it never double-fires alongside that control. The row gains
   * no `tabIndex`/role — the primary cell control remains the only
   * keyboard-operable way to open a row.
   */
  onRowClick?: (row: Row, rowIndex: number) => void
  /**
   * Opt-in checkbox selection column. Selection is keyed by `getRowKey` and is
   * automatically pruned to the currently visible (post-search) row keys
   * whenever the row set changes, so a hidden row can never be acted on by a
   * stale selection.
   */
  selection?: DataTableSelection<Row>
  /**
   * Opt-in expandable rows. Adds a leading toggle column and renders
   * `renderExpandedRow` in a full-width row beneath the expanded row. Expansion
   * is keyed by `getRowKey`, so it survives sorting, filtering, and paging.
   */
  expandable?: DataTableExpansion<Row>
}

function nextDirection(current: DataTableSort | null | undefined, key: string): SortDirection {
  if (current?.key === key && current.direction === 'asc') return 'desc'
  return 'asc'
}

function textLabel(value: React.ReactNode, fallback: string): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  return fallback
}

function ariaSortFor<Row>(
  column: DataTableColumn<Row>,
  sort: DataTableSort | null | undefined,
  canSort: boolean,
): 'ascending' | 'descending' | 'none' | undefined {
  if (!canSort || !column.sortable) return undefined
  if (sort?.key !== column.key) return 'none'
  return sort.direction === 'asc' ? 'ascending' : 'descending'
}

const ROW_CLICK_IGNORE_SELECTOR = 'button, a, input, select, textarea, [role="button"]'

function isInteractiveRowClickTarget(target: EventTarget | null): boolean {
  return target instanceof Element ? Boolean(target.closest(ROW_CLICK_IGNORE_SELECTOR)) : false
}

function hasActiveTextSelection(): boolean {
  if (typeof window === 'undefined') return false
  const selection = window.getSelection?.()
  return Boolean(selection && selection.toString().length > 0)
}

function mirrorScrollLeft(from: HTMLElement, to: HTMLElement | null) {
  if (to && to.scrollLeft !== from.scrollLeft) to.scrollLeft = from.scrollLeft
}

function compareValues(left: string | number | Date | null | undefined, right: string | number | Date | null | undefined): number {
  if (left === null || left === undefined) return right === null || right === undefined ? 0 : 1
  if (right === null || right === undefined) return -1
  const l = left instanceof Date ? left.getTime() : left
  const r = right instanceof Date ? right.getTime() : right
  if (typeof l === 'number' && typeof r === 'number') return l - r
  return String(l).localeCompare(String(r), undefined, { numeric: true, sensitivity: 'base' })
}

function stateText(state: DataTableState, caption: string, message: React.ReactNode, count: number): string {
  if (state === 'loading') return `Loading ${caption}…`
  if (state === 'error') return `Error loading ${caption}: ${textLabel(message, 'Unable to load data.')}`
  if (state === 'denied') return `Access denied for ${caption}: ${textLabel(message, 'You do not have access to this data.')}`
  if (state === 'empty') return textLabel(message, `No ${caption} found.`)
  return `${count} row${count === 1 ? '' : 's'} shown.`
}

function normalizePicker(columnPicker: DataTableProps<unknown>['columnPicker']): DataTableColumnPicker | null {
  if (!columnPicker) return null
  if (typeof columnPicker === 'boolean') return columnPicker ? { enabled: true } : null
  return columnPicker.enabled === false ? null : columnPicker
}

function safeVisibleKeys<Row>(
  columns: readonly DataTableColumn<Row>[],
  keys: readonly string[],
): string[] {
  const allowed = new Set(columns.map((column) => column.key))
  const visible = keys.filter((key) => allowed.has(key))
  return visible.length ? visible : columns.map((column) => column.key)
}

function readStoredVisibleKeys<Row>(
  storageKey: string | undefined,
  columns: readonly DataTableColumn<Row>[],
  fallback: readonly string[],
): string[] {
  if (!storageKey || typeof window === 'undefined') return [...fallback]
  try {
    const stored = window.localStorage.getItem(storageKey)
    if (!stored) return [...fallback]
    const parsed = JSON.parse(stored)
    if (Array.isArray(parsed) && parsed.every((value) => typeof value === 'string')) {
      return safeVisibleKeys(columns, parsed)
    }
  } catch {
    // Local column preferences are optional; fall back to the default view.
  }
  return [...fallback]
}

export function DataTable<Row>({
  caption,
  captionVisuallyHidden = true,
  columns,
  rows,
  loadedCount,
  getRowKey,
  sort,
  defaultSort = null,
  onSortChange,
  loading = false,
  error = null,
  state,
  deniedMessage = 'You do not have access to this data.',
  emptyMessage = 'No results found.',
  filteredEmptyMessage = 'No rows match your search.',
  errorMessage,
  onRetry,
  retryLabel = 'Try again',
  pagination,
  toolbar,
  actions,
  search,
  searchValue,
  columnPicker,
  exportFileName,
  stickyHeader = true,
  truncation,
  className = '',
  skeletonRows = 5,
  scrollRegion,
  onRowClick,
  selection,
  expandable,
}: DataTableProps<Row>) {
  const statusId = useId()
  const panelIdBase = useId()
  const [expansionOverrides, setExpansionOverrides] = useState<Record<string, boolean>>({})
  const searchId = useId()
  const pickerId = useId()
  const [internalSort, setInternalSort] = useState<DataTableSort | null>(defaultSort)
  const [internalSearch, setInternalSearch] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const hScrollRef = useRef<HTMLDivElement>(null)
  const [hScrollWidth, setHScrollWidth] = useState(0)
  const hasScrollRegion = Boolean(scrollRegion)

  // A wide table's own horizontal scrollbar sits under its last row, which is
  // out of view on a long page. Mirror it in a bar that sticks to the bottom of
  // the scrolling area while any part of the table is on screen.
  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap || hasScrollRegion) return
    const measure = () => setHScrollWidth(wrap.scrollWidth > wrap.clientWidth + 1 ? wrap.scrollWidth : 0)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(wrap)
    if (wrap.firstElementChild) observer.observe(wrap.firstElementChild)
    return () => observer.disconnect()
  }, [hasScrollRegion])
  const picker = normalizePicker(columnPicker as DataTableProps<unknown>['columnPicker'])
  const allColumnKeys = useMemo(() => columns.map((column) => column.key), [columns])
  const initialVisibleKeys = useMemo(
    () => safeVisibleKeys(columns, picker?.initiallyVisible ?? allColumnKeys),
    [allColumnKeys, columns, picker?.initiallyVisible],
  )
  const [visibleKeys, setVisibleKeys] = useState<string[]>(() =>
    readStoredVisibleKeys(picker?.storageKey, columns, initialVisibleKeys)
  )

  const selectedKeys = picker ? safeVisibleKeys(columns, visibleKeys) : allColumnKeys
  const selectedKeySet = useMemo(() => new Set(selectedKeys), [selectedKeys])
  const visibleColumns = useMemo(
    () => columns.filter((column) => selectedKeySet.has(column.key) || column.disableHiding),
    [columns, selectedKeySet],
  )
  const effectiveSort = sort !== undefined ? sort : internalSort
  const query = search?.value ?? internalSearch
  const rowSearchValue = search?.searchValue ?? searchValue
  const normalizedQuery = query.trim().toLowerCase()
  const visibleState: DataTableState = state ?? (loading ? 'loading' : error ? 'error' : rows.length ? 'ready' : 'empty')
  const filteredRows = useMemo(() => {
    if (!normalizedQuery || !rowSearchValue) return rows
    return rows.filter((row) => rowSearchValue(row).toLowerCase().includes(normalizedQuery))
  }, [normalizedQuery, rowSearchValue, rows])
  const sortedRows = useMemo(() => {
    if (!effectiveSort || onSortChange) return filteredRows
    const column = columns.find((entry) => entry.key === effectiveSort.key)
    if (!column?.sortValue) return filteredRows
    return [...filteredRows]
      .map((row, index) => ({ row, index }))
      .sort((left, right) => {
        const result = compareValues(column.sortValue?.(left.row), column.sortValue?.(right.row))
        return (effectiveSort.direction === 'asc' ? result : -result) || left.index - right.index
      })
      .map((entry) => entry.row)
  }, [columns, effectiveSort, filteredRows, onSortChange])

  const totalPages = useMemo(() => {
    if (!pagination) return null
    const { totalItems, pageSize } = pagination
    if (typeof totalItems !== 'number' || !pageSize || pageSize <= 0) return null
    return Math.max(1, Math.ceil(totalItems / pageSize))
  }, [pagination])

  const canGoPrev = pagination
    ? (pagination.hasPrev ?? pagination.page > 1)
    : false
  const canGoNext = pagination
    ? (pagination.hasNext ?? (totalPages !== null && pagination.page < totalPages))
    : false

  const colSpan = (visibleColumns.length + (selection ? 1 : 0) + (expandable ? 1 : 0)) || 1

  const expandableRowCan = (row: Row) => (expandable?.getRowCanExpand ? expandable.getRowCanExpand(row) : true)
  const isRowExpanded = (row: Row, key: string): boolean => {
    if (!expandable || !expandableRowCan(row)) return false
    if (expandable.expandedKeys) return expandable.expandedKeys.includes(key)
    const override = expansionOverrides[key]
    if (override !== undefined) return override
    const initial = expandable.defaultExpanded
    return initial === true || (Array.isArray(initial) && initial.includes(key))
  }
  const toggleRowExpanded = (row: Row, key: string) => {
    if (!expandable) return
    const next = !isRowExpanded(row, key)
    if (expandable.expandedKeys) {
      const current = expandable.expandedKeys
      expandable.onExpandedChange?.(next ? Array.from(new Set([...current, key])) : current.filter((entry) => entry !== key))
      return
    }
    setExpansionOverrides((previous) => ({ ...previous, [key]: next }))
  }

  const visibleRowKeys = useMemo(
    () => sortedRows.map((row, rowIndex) => getRowKey(row, rowIndex)),
    [sortedRows, getRowKey],
  )
  const selectedRowKeySet = useMemo(
    () => new Set(selection?.selectedKeys ?? []),
    [selection?.selectedKeys],
  )
  const selectedVisibleCount = selection
    ? visibleRowKeys.filter((key) => selectedRowKeySet.has(key)).length
    : 0

  // Prune selection to the currently visible row keys whenever the visible row
  // set changes (new data, page, or filter), so a row that scrolls out of view
  // can never be silently acted on by a stale selection. `selectionRef` holds
  // the latest `selection` so the effect can react to `visibleRowKeys` alone —
  // re-running on every `selection` identity change would fight the caller's
  // own state updates.
  const selectionRef = useRef(selection)
  useEffect(() => {
    selectionRef.current = selection
  })
  useEffect(() => {
    const current = selectionRef.current
    if (!current) return
    const currentKeys = new Set(visibleRowKeys)
    const pruned = current.selectedKeys.filter((key) => currentKeys.has(key))
    if (pruned.length !== current.selectedKeys.length) {
      current.onSelectionChange(pruned)
    }
  }, [visibleRowKeys])

  const toggleRowSelected = (key: string, selected: boolean) => {
    if (!selection) return
    const next = selected
      ? Array.from(new Set([...selection.selectedKeys, key]))
      : selection.selectedKeys.filter((selectedKey) => selectedKey !== key)
    selection.onSelectionChange(next)
  }
  const toggleAllVisibleSelected = (selected: boolean) => {
    if (!selection) return
    const visible = new Set(visibleRowKeys)
    const next = selected
      ? Array.from(new Set([...selection.selectedKeys, ...visible]))
      : selection.selectedKeys.filter((key) => !visible.has(key))
    selection.onSelectionChange(next)
  }

  const currentMessage =
    visibleState === 'error' ? (errorMessage ?? error ?? 'Unable to load data.')
      : visibleState === 'denied' ? deniedMessage
        : normalizedQuery && rows.length > 0 && sortedRows.length === 0 ? filteredEmptyMessage
          : emptyMessage
  const loadedTotal = loadedCount ?? rows.length
  const statusMessage = visibleState === 'ready' && rows.length > 0 && sortedRows.length !== loadedTotal
    ? `Showing ${sortedRows.length} of ${loadedTotal} loaded ${caption}.`
    : stateText(visibleState, caption, currentMessage, sortedRows.length)

  const setSearch = (value: string) => {
    search?.onChange?.(value)
    if (search?.value === undefined) setInternalSearch(value)
  }
  const clearSearch = () => setSearch('')
  const hasSearch = Boolean(search)
  const hasToolbar = Boolean(toolbar || actions || hasSearch || picker || exportFileName)
  const pickerColumns = columns.map((column) => ({
    key: column.key,
    label: column.label ?? textLabel(column.header, column.key),
    disabled: column.disableHiding,
  }))
  const updateVisibleColumns = (keys: string[]) => {
    const required = columns.filter((column) => column.disableHiding).map((column) => column.key)
    const next = safeVisibleKeys(columns, Array.from(new Set([...required, ...keys])))
    setVisibleKeys(next)
    if (picker?.storageKey && typeof window !== 'undefined') {
      try { window.localStorage.setItem(picker.storageKey, JSON.stringify(next)) } catch { /* ignore optional storage */ }
    }
  }
  const handleSort = (column: DataTableColumn<Row>) => {
    const next = { key: column.key, direction: nextDirection(effectiveSort, column.key) }
    if (onSortChange) onSortChange(next)
    else if (column.sortValue) setInternalSort(next)
  }
  const handleRowClick = (event: React.MouseEvent<HTMLTableRowElement>, row: Row, rowIndex: number) => {
    if (!onRowClick) return
    if (isInteractiveRowClickTarget(event.target)) return
    if (hasActiveTextSelection()) return
    onRowClick(row, rowIndex)
  }
  const exportRows = () => {
    const exportColumns: DataTableCsvColumn<Row>[] = visibleColumns
      .filter((column) => column.exportable !== false)
      .map((column) => ({
        header: column.exportHeader ?? column.label ?? textLabel(column.header, column.key),
        value: (row, index) => {
          if (column.exportValue) return column.exportValue(row, index)
          if (column.sortValue) return column.sortValue(row)
          const rendered = column.cell(row, index)
          return typeof rendered === 'string' || typeof rendered === 'number' ? rendered : ''
        },
      }))
    const csv = buildDataTableCsv(sortedRows, exportColumns)
    triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), exportFileName ?? `${caption}.csv`)
  }

  return (
    <div className={className}>
      <p id={statusId} className="sr-only" role="status" aria-live="polite">
        {statusMessage}
      </p>
      {selection && (
        <p className="sr-only" role="status" aria-live="polite">
          {selectedVisibleCount} of {visibleRowKeys.length} selected.
        </p>
      )}

      {hasToolbar && (
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div className="flex min-w-0 flex-[1_1_16rem] flex-wrap items-end gap-3">
            {toolbar}
            {search && (
              <div className="flex min-w-[min(14rem,100%)] max-w-sm flex-1 flex-col gap-1">
                <label htmlFor={searchId} className={search.labelVisuallyHidden ? 'sr-only' : 'text-sm font-medium'}>
                  {search.label}
                </label>
                <div className="flex gap-2">
                  <input
                    id={searchId}
                    type="search"
                    className="portal-input min-h-10 flex-1"
                    value={query}
                    placeholder={search.placeholder}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                  {query && (
                    <button type="button" className="portal-btn portal-btn-ghost portal-btn-sm" onClick={clearSearch}>
                      {search.clearLabel ?? 'Clear search'}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="text-sm portal-standard-muted">
              Showing {sortedRows.length.toLocaleString()} of {loadedTotal.toLocaleString()} loaded
            </span>
            {exportFileName && (
              <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" onClick={exportRows} disabled={visibleState === 'loading'}>
                Export CSV
              </button>
            )}
            {picker && (
              <div className="relative">
                <ColumnsButton
                  aria-expanded={pickerOpen}
                  aria-controls={pickerId}
                  onClick={() => setPickerOpen((open) => !open)}
                />
                {pickerOpen && (
                  <div id={pickerId} className="absolute right-0 z-20 mt-2">
                    <ColumnPicker
                      allColumns={pickerColumns}
                      selectedColumns={selectedKeys}
                      onSelectedColumnsChange={updateVisibleColumns}
                      onClose={() => setPickerOpen(false)}
                    />
                  </div>
                )}
              </div>
            )}
            {actions}
          </div>
        </div>
      )}

      {truncation?.complete === false && (
        <div role="status" className="portal-card mb-3 rounded-lg p-4">
          <p className="text-sm">
            <span className="portal-standard-status portal-standard-status-warning mr-1">Partial results.</span>{' '}
            Showing the first {(truncation.shownCount ?? rows.length).toLocaleString()} {truncation.noun}; more exist upstream.
            {' '}Totals and exports on this page include only the loaded {truncation.noun}.
            {truncation.action ? ` ${truncation.action}` : ''}
          </p>
        </div>
      )}

      <div
        className={hScrollWidth ? 'portal-table-wrap portal-table-wrap-synced' : 'portal-table-wrap'}
        aria-busy={visibleState === 'loading' || undefined}
        ref={scrollRegion ? scrollRegion.ref : wrapRef}
        role={scrollRegion ? 'region' : undefined}
        aria-label={scrollRegion?.label}
        tabIndex={scrollRegion ? 0 : undefined}
        style={scrollRegion ? { maxHeight: scrollRegion.maxHeight, overflow: 'auto' } : undefined}
        onScroll={scrollRegion ? scrollRegion.onScroll : (event) => mirrorScrollLeft(event.currentTarget, hScrollRef.current)}
      >
        <table className="portal-table" aria-describedby={statusId}>
          <caption className={captionVisuallyHidden ? 'sr-only' : undefined}>{caption}</caption>

          <thead>
            <tr>
              {expandable && (
                <th scope="col" className="w-10" style={stickyHeader ? undefined : { position: 'static' }}>
                  <span className="sr-only">Expand row</span>
                </th>
              )}
              {selection && (
                <th
                  scope="col"
                  className="w-10"
                  style={stickyHeader ? undefined : { position: 'static' }}
                >
                  <RowSelectionHeader
                    selectedCount={selectedVisibleCount}
                    pageCount={visibleRowKeys.length}
                    onChange={toggleAllVisibleSelected}
                  />
                </th>
              )}
              {visibleColumns.map((column) => {
                const canSort = Boolean(column.sortable && (onSortChange || column.sortValue))
                const ariaSort = ariaSortFor(column, effectiveSort, canSort)
                const headerContent = column.headerVisuallyHidden ? (
                  <span className="sr-only">{column.header}</span>
                ) : (
                  column.header
                )
                const headerClass =
                  [column.numeric ? 'portal-table-numeric' : '', column.className ?? '']
                    .filter(Boolean)
                    .join(' ') || undefined

                return (
                  <th
                    key={column.key}
                    scope="col"
                    aria-sort={ariaSort}
                    style={{
                      ...(column.width ? { width: column.width } : {}),
                      ...(stickyHeader ? {} : { position: column.headerAddon ? 'relative' as const : 'static' as const }),
                    }}
                    className={headerClass}
                  >
                    {canSort ? (
                      <button
                        type="button"
                        className="portal-table-sort"
                        onClick={() => handleSort(column)}
                      >
                        {headerContent}
                        <span aria-hidden="true" className="portal-table-sort-indicator">
                          {ariaSort === 'ascending' ? '▲' : ariaSort === 'descending' ? '▼' : '↕'}
                        </span>
                      </button>
                    ) : (
                      headerContent
                    )}
                    {column.headerAddon}
                  </th>
                )
              })}
            </tr>
          </thead>

          <tbody>
            {visibleState === 'loading' &&
              Array.from({ length: skeletonRows }).map((_, rowIndex) => (
                <tr key={`skeleton-${rowIndex}`}>
                  {expandable && <td />}
                  {selection && <td />}
                  {visibleColumns.map((column) => (
                    <td key={column.key} className={column.className}>
                      <span className="block h-4 w-full max-w-[12rem] animate-pulse rounded bg-current opacity-10" />
                    </td>
                  ))}
                </tr>
              ))}

            {(visibleState === 'error' || visibleState === 'denied') && (
              <tr>
                <td colSpan={colSpan} className="py-8 text-center">
                  <div className="mx-auto flex max-w-xl flex-col items-center gap-3">
                    <span>{currentMessage}</span>
                    {visibleState === 'error' && onRetry && (
                      <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" onClick={onRetry}>
                        {retryLabel}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            )}

            {visibleState !== 'loading' && visibleState !== 'error' && visibleState !== 'denied' && sortedRows.length === 0 && (
              <tr>
                <td colSpan={colSpan} className="py-8 text-center">
                  <div className="mx-auto flex max-w-xl flex-col items-center gap-3">
                    <span>{currentMessage}</span>
                    {normalizedQuery && (
                      <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" onClick={clearSearch}>
                        Clear search
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            )}

            {visibleState === 'ready' &&
              sortedRows.map((row, rowIndex) => {
                const rowKey = getRowKey(row, rowIndex)
                const canExpand = Boolean(expandable) && expandableRowCan(row)
                const expanded = canExpand && isRowExpanded(row, rowKey)
                const panelId = `${panelIdBase}-panel-${rowIndex}`
                return (
                  <React.Fragment key={rowKey}>
                  <tr
                    className={onRowClick ? 'cursor-pointer' : undefined}
                    onClick={onRowClick ? (event) => handleRowClick(event, row, rowIndex) : undefined}
                  >
                    {expandable && (
                      <td>
                        {canExpand && (
                          <button
                            type="button"
                            className="portal-btn portal-btn-ghost portal-btn-sm"
                            aria-expanded={expanded}
                            aria-controls={expanded ? panelId : undefined}
                            aria-label={`Expand row for ${expandable.rowLabel(row)}`}
                            onClick={() => toggleRowExpanded(row, rowKey)}
                          >
                            <ChevronRightIcon
                              aria-hidden="true"
                              className={`h-4 w-4 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-90' : ''}`}
                            />
                          </button>
                        )}
                      </td>
                    )}
                    {selection && (
                      <td>
                        <RowSelectionCell
                          checked={selectedRowKeySet.has(rowKey)}
                          label={selection.rowLabel(row)}
                          onChange={(selected) => toggleRowSelected(rowKey, selected)}
                        />
                      </td>
                    )}
                    {visibleColumns.map((column) => {
                      const content = column.cell(row, rowIndex)
                      const cellClass =
                        [column.numeric ? 'portal-table-numeric' : '', column.className ?? '']
                          .filter(Boolean)
                          .join(' ') || undefined

                      return column.rowHeader ? (
                        <th key={column.key} scope="row" className={cellClass}>
                          {content}
                        </th>
                      ) : (
                        <td key={column.key} className={cellClass}>
                          {content}
                        </td>
                      )
                    })}
                  </tr>
                  {expanded && expandable && (
                    <tr id={panelId}>
                      <td colSpan={colSpan} className="portal-table-expanded-cell">
                        <div role="group" aria-label={`Details for ${expandable.rowLabel(row)}`}>
                          {expandable.renderExpandedRow(row, rowIndex)}
                        </div>
                      </td>
                    </tr>
                  )}
                  </React.Fragment>
                )
              })}
          </tbody>
        </table>

        {pagination && (
          <nav className="portal-table-pagination" aria-label={`${caption} pagination`}>
            <span>
              Page {pagination.page}
              {totalPages !== null ? ` of ${totalPages}` : ''}
              {typeof pagination.totalItems === 'number' ? ` · ${pagination.totalItems} total` : ''}
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                className="portal-btn portal-btn-secondary portal-btn-sm"
                onClick={() => pagination.onPageChange(pagination.page - 1)}
                disabled={!canGoPrev || visibleState === 'loading'}
              >
                Previous
              </button>
              <button
                type="button"
                className="portal-btn portal-btn-secondary portal-btn-sm"
                onClick={() => pagination.onPageChange(pagination.page + 1)}
                disabled={!canGoNext || visibleState === 'loading'}
              >
                Next
              </button>
            </span>
          </nav>
        )}
      </div>
      {hScrollWidth > 0 && (
        <div
          ref={hScrollRef}
          className="portal-table-hscroll"
          aria-hidden="true"
          tabIndex={-1}
          onScroll={(event) => mirrorScrollLeft(event.currentTarget, wrapRef.current)}
        >
          <div style={{ width: hScrollWidth, height: 1 }} />
        </div>
      )}
    </div>
  )
}

/**
 * Convenience hook for tables that sort in the browser. Server-paginated tables
 * should keep sort state in the URL and pass `sort`/`onSortChange` directly.
 */
export function useDataTableSort(initial: DataTableSort | null = null) {
  const [sort, setSort] = useState<DataTableSort | null>(initial)
  return { sort, onSortChange: setSort }
}

export default DataTable
