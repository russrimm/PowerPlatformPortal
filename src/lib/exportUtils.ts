/**
 * Client-side export utilities for downloading data as JSON or CSV.
 * Triggers a browser file save with no server round-trip.
 */

/** Download any value as a pretty-printed JSON file. */
export function exportToJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  triggerDownload(blob, ensureExt(filename, '.json'))
}

/**
 * Download an array of objects as a CSV file.
 * Column headers are derived from the keys of the first row.
 * Nested objects are JSON-stringified per cell.
 */
export function exportToCsv(filename: string, rows: Record<string, unknown>[]): void {
  if (rows.length === 0) {
    exportToJson(filename.replace(/\.csv$/i, '.json'), [])
    return
  }

  const headers = Object.keys(rows[0])
  const csvLines: string[] = [headers.map(csvTextCell).join(',')]

  for (const row of rows) {
    const cells = headers.map((h) => {
      const val = row[h]
      if (val === null || val === undefined) return ''
      if (typeof val === 'object') return csvTextCell(JSON.stringify(val))
      if (typeof val === 'number' || typeof val === 'boolean') return csvEscape(String(val))
      return csvTextCell(String(val))
    })
    csvLines.push(cells.join(','))
  }

  const blob = new Blob([csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' })
  triggerDownload(blob, ensureExt(filename, '.csv'))
}

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`
  return value
}

/** Keep untrusted text inert when a CSV is opened in a spreadsheet. */
export function csvTextCell(value: unknown): string {
  const text = String(value ?? '')
  const inert = /^\s*[=+\-@]/u.test(text) ? `'${text}` : text
  const escaped = csvEscape(inert)
  return escaped.startsWith('"') ? escaped : `"${escaped}"`
}

/** Like csvTextCell, but leaves numbers and booleans untouched so negative values stay numeric. */
export function csvSafeCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' || typeof value === 'boolean') return csvEscape(String(value))
  return csvTextCell(value)
}

function ensureExt(filename: string, ext: string): string {
  return filename.endsWith(ext) ? filename : `${filename}${ext}`
}

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

/** Generate a datestamped filename, e.g. "ado-groups-2026-04-04" */
export function stampedFilename(prefix: string): string {
  const d = new Date()
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return `${prefix}-${date}`
}
