import { DRILLDOWN_LIMITS } from './kql'
import { flowIdFromOperation } from './flows'
import type {
  ExceptionRow,
  FailingOperationRow,
  ProviderSummaryRow,
  SlowOperationRow,
  TelemetryProvider,
  TimelineRow,
} from './types'
import { asNumber, asText, sanitizeMessage, truncateLabel } from './validation'

type Row = Record<string, unknown>

const PROVIDERS = new Set<string>(['dataverse', 'cloudFlow', 'copilotStudio'])

function provider(value: unknown): TelemetryProvider | null {
  const name = asText(value)
  return name && PROVIDERS.has(name) ? (name as TelemetryProvider) : null
}

function count(value: unknown): number {
  const parsed = asNumber(value)
  return parsed === null ? 0 : Math.max(0, Math.round(parsed))
}

function ms(value: unknown): number | null {
  const parsed = asNumber(value)
  return parsed === null ? null : Math.round(parsed * 10) / 10
}

function pct(failed: number, total: number): number {
  return total > 0 ? Math.round((10000 * failed) / total) / 100 : 0
}

export function parseSummary(rows: readonly Row[]): ProviderSummaryRow[] {
  return rows.flatMap((row) => {
    const name = provider(row.provider)
    const operations = count(row.operations)
    if (!name || operations === 0) return []
    const failed = count(row.failed)
    return [{
      provider: name, operations, failed, errorRatePct: pct(failed, operations), throttled: count(row.throttled),
      p50Ms: ms(row.p50Ms), p95Ms: ms(row.p95Ms), p99Ms: ms(row.p99Ms),
      firstSeen: asText(row.firstSeen), lastSeen: asText(row.lastSeen),
    }]
  })
}

export function parseTimeline(rows: readonly Row[]): TimelineRow[] {
  return rows.flatMap((row) => {
    const name = provider(row.provider)
    const bin = asText(row.bin)
    return name && bin
      ? [{ provider: name, bin, operations: count(row.operations), failed: count(row.failed), throttled: count(row.throttled) }]
      : []
  })
}

export function parseFailingOperations(rows: readonly Row[]): FailingOperationRow[] {
  return rows.flatMap((row) => {
    const name = provider(row.provider)
    const operations = count(row.operations)
    if (!name || operations === 0) return []
    const failed = count(row.failed)
    const operation = truncateLabel(asText(row.operation) ?? '(unknown)', 200)
    return [{
      provider: name,
      operation,
      flowId: name === 'cloudFlow' ? flowIdFromOperation(operation) : null,
      operations, failed, failureRatePct: pct(failed, operations),
      topResultCode: asText(row.topResultCode),
      firstFailed: asText(row.firstFailed), lastFailed: asText(row.lastFailed),
    }]
  })
}

export function parseExceptions(rows: readonly Row[]): ExceptionRow[] {
  return rows.map((row) => ({
    problemId: truncateLabel(asText(row.problem) ?? '(unknown)', 120),
    type: truncateLabel(asText(row.exceptionType) ?? '(unknown)', 120),
    source: truncateLabel(asText(row.source) ?? '', 120),
    entityName: truncateLabel(asText(row.entityName) ?? '', 80),
    count: count(row.count_),
    firstSeen: asText(row.firstSeen),
    lastSeen: asText(row.lastSeen),
    sampleMessage: sanitizeMessage(row.sampleMessage),
  }))
}

/** Slowest API operations and plug-ins, each capped separately so one kind cannot crowd out the other. */
export function parseSlowOperations(rows: readonly Row[]): { rows: SlowOperationRow[]; truncated: boolean } {
  const limit = DRILLDOWN_LIMITS.slowOperationsPerKind
  const parsed = rows.flatMap((row): SlowOperationRow[] => {
    const kind = asText(row.opKind)
    if (kind !== 'api' && kind !== 'plugin') return []
    return [{
      kind, name: truncateLabel(asText(row.name) ?? '(unknown)', 200), calls: count(row.calls), failed: count(row.failed),
      p50Ms: ms(row.p50Ms), p95Ms: ms(row.p95Ms), p99Ms: ms(row.p99Ms), maxMs: ms(row.maxMs),
    }]
  })
  const byKind = (kind: SlowOperationRow['kind']) => parsed.filter((row) => row.kind === kind)
  const api = byKind('api')
  const plugins = byKind('plugin')
  return {
    rows: [...api.slice(0, limit), ...plugins.slice(0, limit)],
    truncated: api.length > limit || plugins.length > limit,
  }
}
