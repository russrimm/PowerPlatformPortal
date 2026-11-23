import type { DataTableSort } from '@/components/ui/data-table'
import { formatCalendarDate, isDateOnlyValue, parseDateValue } from '@/lib/time'

export interface InventoryTableRow {
  [key: string]: unknown
}

export interface InventoryTableColumn {
  key: string
  label: string
}

export interface InventoryTableResultRow<Row extends InventoryTableRow = InventoryTableRow> {
  row: Row
  sourceIndex: number
}

export interface InventoryTableView {
  query: string
  column: string
  sort: DataTableSort | null
}

export const INITIAL_INVENTORY_TABLE_VIEW: InventoryTableView = {
  query: '',
  column: '',
  sort: null,
}

function isDateColumn(key: string): boolean {
  return /createdat|createddate|createdon|publishedon|modifiedon|modifiedat|lastused|quarantinedat/i.test(key)
}

export function inventoryCellText(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '-'
  if (isDateColumn(key) && typeof value === 'string') {
    // Date-only values are shown as calendar dates so they never shift a day in the viewer's zone.
    if (isDateOnlyValue(value)) {
      const calendarDate = parseDateValue(value) ? formatCalendarDate(value) : null
      if (calendarDate) return calendarDate
    } else {
      const date = parseDateValue(value)
      if (date) {
        return date.toLocaleString('en-US', {
          year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
        })
      }
    }
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

function sortValue(key: string, value: unknown): string | number | null {
  if (value === null || value === undefined || value === '' || value === '-') return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return Number(value)
  if (isDateColumn(key) && typeof value === 'string') {
    return parseDateValue(value)?.getTime() ?? null
  }
  return inventoryCellText(key, value)
}

export function inventoryTableRows<Row extends InventoryTableRow>(
  rows: Row[],
  columns: InventoryTableColumn[],
  view: InventoryTableView,
  getValue: (row: Row, key: string) => unknown,
): InventoryTableResultRow<Row>[] {
  const query = view.query.trim().toLocaleLowerCase('en-US')
  const filtered = rows.map((row, sourceIndex) => ({ row, sourceIndex })).filter(({ row }) =>
    !query || columns.some(({ key }) => {
      if (view.column && view.column !== key) return false
      const value = getValue(row, key)
      // Search both the displayed label/date and its underlying identifier/value.
      return [inventoryCellText(key, value), String(row[key] ?? '')]
        .some(text => text.toLocaleLowerCase('en-US').includes(query))
    }))
  const sort = view.sort
  if (!sort || !columns.some(column => column.key === sort.key)) return filtered
  return filtered.sort((a, b) => {
    const left = sortValue(sort.key, getValue(a.row, sort.key))
    const right = sortValue(sort.key, getValue(b.row, sort.key))
    // Keep missing values last in either direction.
    if (left === null) return right === null ? 0 : 1
    if (right === null) return -1
    const comparison = typeof left === 'number' && typeof right === 'number'
      ? left - right
      : String(left).localeCompare(String(right), 'en-US', { numeric: true, sensitivity: 'base' })
    return sort.direction === 'asc' ? comparison : -comparison
  })
}
