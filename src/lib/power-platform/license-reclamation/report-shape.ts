import type { ReclamationReport } from './types'

/**
 * A 200 that is not a report is a failure, never an empty list, so the page checks the shape
 * before it draws anything.
 */
export function isReclamationReport(value: unknown): value is ReclamationReport {
  if (value === null || typeof value !== 'object') return false
  const report = value as Partial<ReclamationReport>
  return (
    Array.isArray(report.rows) &&
    typeof report.days === 'number' &&
    typeof report.generatedAt === 'string' &&
    report.summary !== null &&
    typeof report.summary === 'object' &&
    Array.isArray(report.summary.skus) &&
    report.window !== null &&
    typeof report.window === 'object' &&
    report.sources !== null &&
    typeof report.sources === 'object' &&
    typeof report.complete === 'boolean'
  )
}
