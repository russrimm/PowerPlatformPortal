import { csvTextCell } from '@/lib/exportUtils'

export interface DataTableCsvColumn<Row> {
  readonly header: string
  readonly value: (row: Row, index: number) => unknown
}

function neutralizeSpreadsheetFormula(value: unknown): unknown {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') return JSON.stringify(value)

  const text = String(value)
  return /^[=+\-@\t\r]/u.test(text) || /^\s+[=+\-@]/u.test(text)
    ? `'${text}`
    : text
}

export function dataTableCsvCell(value: unknown): string {
  return csvTextCell(neutralizeSpreadsheetFormula(value))
}

export function buildDataTableCsv<Row>(
  rows: readonly Row[],
  columns: readonly DataTableCsvColumn<Row>[],
): string {
  const lines = [
    columns.map((column) => dataTableCsvCell(column.header)).join(','),
    ...rows.map((row, rowIndex) =>
      columns.map((column) => dataTableCsvCell(column.value(row, rowIndex))).join(',')
    ),
  ]

  return lines.join('\r\n')
}
