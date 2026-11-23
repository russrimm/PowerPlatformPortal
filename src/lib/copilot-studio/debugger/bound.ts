// Bounds the size of a debug report. Step arguments, observations, and
// messages can be arbitrarily large, so long strings are shortened until the
// serialized report fits the response budget.

import type { DebugReport } from './types'

const MAX_REPORT_BYTES = 900_000
const INITIAL_MAX_STRING_LENGTH = 16_000
const TRUNCATION_SUFFIX = '… [truncated]'

export class DebugReportTooLargeError extends Error {
  readonly status = 413
  constructor() {
    super('Debug report exceeds the response size limit')
  }
}

function truncateStrings(value: unknown, maximumLength: number, state: { truncated: boolean }): unknown {
  if (typeof value === 'string') {
    if (value.length <= maximumLength) return value
    state.truncated = true
    return `${value.slice(0, maximumLength)}${TRUNCATION_SUFFIX}`
  }
  if (Array.isArray(value)) return value.map((item) => truncateStrings(item, maximumLength, state))
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, truncateStrings(item, maximumLength, state)]),
    )
  }
  return value
}

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength
}

export function boundDebugReport(report: DebugReport): DebugReport {
  if (byteLength(report) <= MAX_REPORT_BYTES) return report

  let maximumLength = INITIAL_MAX_STRING_LENGTH
  while (maximumLength >= 64) {
    const state = { truncated: false }
    const bounded = truncateStrings(report, maximumLength, state) as DebugReport
    bounded.truncated = report.truncated || state.truncated
    if (byteLength(bounded) <= MAX_REPORT_BYTES) return bounded
    maximumLength = Math.floor(maximumLength / 2)
  }
  throw new DebugReportTooLargeError()
}
