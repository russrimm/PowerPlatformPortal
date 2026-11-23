import { boundDebugReport } from './bound'
import { buildComponentMap, type DebugComponentRow } from './components'
import { parseActivities } from './parse'
import { buildRecommendations } from './recommendations'
import { computeTimeline } from './timeline'
import type { DebugReport, DebugReportSource } from './types'

export { DebugReportTooLargeError } from './bound'
export { buildComponentMap, type DebugComponentRow } from './components'
export { activityReportsError, parseDurationMs, parseTimestamp } from './parse'
export { flattenSteps, SLOW_STEP_THRESHOLD_MS } from './timeline'
export type * from './types'

export interface BuildDebugReportOptions {
  source: DebugReportSource
  transcriptId?: string
  components?: DebugComponentRow[]
  batchCount?: number
  warnings?: string[]
}

export function buildDebugReport(activities: unknown[], options: BuildDebugReportOptions): DebugReport {
  const parsed = parseActivities(activities, buildComponentMap(options.components ?? []))
  const timeline = computeTimeline(parsed.turns)
  const warnings = [...(options.warnings ?? [])]
  if (!parsed.hasPlanEvents) {
    warnings.push(
      'This transcript has no generative orchestration plan events, so step timing, arguments, and reasoning are not available. The execution path shows topics from dialog tracing where recorded.',
    )
  }
  if (activities.length === 0) {
    warnings.push('The transcript contains no activities.')
  }

  return boundDebugReport({
    source: options.source,
    ...(options.transcriptId ? { transcriptId: options.transcriptId } : {}),
    batchCount: options.batchCount ?? 1,
    activityCount: activities.length,
    conversation: parsed.conversation,
    sessions: parsed.sessions,
    turns: parsed.turns,
    timeline,
    recommendations: buildRecommendations(parsed.turns, parsed.sessions, parsed.conversation),
    limited: !parsed.hasPlanEvents,
    unrecognizedEvents: parsed.unrecognizedEvents,
    truncated: false,
    warnings,
  })
}
