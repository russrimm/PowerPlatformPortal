import type { FailingOperationRow, FlowNameStatus } from './types'
import { isGuid } from './validation'

/**
 * Client-safe helpers for showing a cloud flow by name. Telemetry keys a flow by
 * its ID (`customDimensions.resourceId`, the flow's workflow GUID); the name comes
 * from a separate, best-effort lookup that never blocks the telemetry itself.
 */

/** Lower-case flow ID when a telemetry operation key is a GUID, else null (for example a display-name fallback). */
export function flowIdFromOperation(operation: string): string | null {
  const trimmed = operation.trim()
  return isGuid(trimmed) ? trimmed.toLowerCase() : null
}

/** First eight characters of an ID, enough to recognize a flow without a 36-character GUID. */
export function shortId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id
}

/** Flow IDs to look up, most failures first (the table's default order), without duplicates, up to `limit`. */
export function flowIdsToResolve(rows: readonly FailingOperationRow[], limit: number): { ids: string[]; overLimit: Set<string> } {
  const ids: string[] = []
  const overLimit = new Set<string>()
  for (const row of rows) {
    if (row.provider !== 'cloudFlow' || !row.flowId || ids.includes(row.flowId) || overLimit.has(row.flowId)) continue
    if (ids.length < limit) ids.push(row.flowId)
    else overLimit.add(row.flowId)
  }
  return { ids, overLimit }
}

/** Short, fixed reason shown next to a flow whose name could not be read. */
export const FLOW_NAME_REASON: Record<Exclude<FlowNameStatus, 'ok'>, string> = {
  no_access: 'Not available to you (no access, or it was deleted)',
  not_found: 'Not found (it may have been deleted)',
  consent_required: 'Needs administrator consent',
  timeout: 'Lookup timed out',
  throttled: 'Lookup throttled, try again shortly',
  rejected: 'Power Automate rejected the sign-in',
  unavailable: 'Lookup failed',
}

export const FLOW_NAME_LIMIT_REASON = 'Not looked up (limit reached)'
