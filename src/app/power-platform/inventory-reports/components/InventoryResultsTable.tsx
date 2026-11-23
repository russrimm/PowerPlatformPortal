'use client'

import { useId, useMemo } from 'react'
import { DataTable } from '@/components/ui/data-table'
import {
  inventoryCellText, inventoryTableRows,
  type InventoryTableColumn, type InventoryTableRow, type InventoryTableResultRow, type InventoryTableView,
} from '../inventoryTableView'

interface InventoryResultsTableProps {
  rows: InventoryTableRow[]
  columns: InventoryTableColumn[]
  view: InventoryTableView
  onViewChange: (view: InventoryTableView) => void
  getValue: (row: InventoryTableRow, key: string) => unknown
  loading: boolean
  caption: string
  emptyMessage: string
}

export default function InventoryResultsTable({
  rows, columns, view, onViewChange, getValue, loading,
  caption, emptyMessage,
}: InventoryResultsTableProps) {
  const scopeId = useId()
  const visibleRows = useMemo(
    () => inventoryTableRows(rows, columns, view, getValue),
    [rows, columns, view, getValue],
  )

  return (
    <div className="min-h-0 overflow-auto overscroll-contain">
      <div className="mb-3 grid gap-3 sm:grid-cols-[minmax(10rem,1fr)_minmax(12rem,2fr)_auto] sm:items-end">
        <label className="min-w-0 text-sm font-semibold">
          Filter column
          <select className="portal-input mt-1 min-h-11 w-full px-3 py-2"
            value={view.column} disabled={loading} aria-describedby={scopeId}
            onChange={event => onViewChange({ ...view, column: event.target.value })}>
            <option value="">All columns</option>
            {view.column && !columns.some(column => column.key === view.column) && (
              <option value={view.column}>{view.column} (not on this page)</option>
            )}
            {columns.map(column => <option key={column.key} value={column.key}>{column.label}</option>)}
          </select>
        </label>
        <label className="min-w-0 text-sm font-semibold">
          Filter text
          <input type="search" className="portal-input mt-1 min-h-11 w-full px-3 py-2"
            placeholder="Contains..." value={view.query} disabled={loading} aria-describedby={scopeId}
            onChange={event => onViewChange({ ...view, query: event.target.value })} />
        </label>
        <button type="button" className="portal-btn portal-btn-secondary min-h-11"
          disabled={loading || (!view.query && !view.column)}
          onClick={() => onViewChange({ ...view, query: '', column: '' })}>
          Clear filters
        </button>
      </div>
      <p id={scopeId} className="portal-standard-muted mb-3 text-sm">
        Sorting and filtering apply to the current page only. Showing {visibleRows.length} of {rows.length} loaded results.
      </p>
      <DataTable<InventoryTableResultRow> caption={caption}
        columns={columns.map(({ key, label }) => ({
          key, header: label, sortable: true, className: 'align-top',
          rowHeader: key === 'displayName',
          cell: ({ row }) => (
            <span title={typeof row[key] === 'string' ? row[key] : undefined}>
              {inventoryCellText(key, getValue(row, key))}
            </span>
          ),
        }))}
        rows={visibleRows}
        getRowKey={({ sourceIndex }) => String(sourceIndex)}
        sort={view.sort}
        onSortChange={sort => onViewChange({ ...view, sort })}
        loading={loading}
        emptyMessage={emptyMessage}
      />
    </div>
  )
}
