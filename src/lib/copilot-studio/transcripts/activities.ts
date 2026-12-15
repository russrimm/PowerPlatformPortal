/**
 * Shared, pure readers for the Bot Framework activities stored in
 * `conversationtranscript.content`.
 *
 * Verified against a live Copilot Studio transcript (schema 0.2.2) and
 * https://learn.microsoft.com/microsoft-copilot-studio/analytics-transcripts-powerapps:
 *
 * - The activity kind is the top-level `valueType` (`SessionInfo`,
 *   `ConversationInfo`, `IntentRecognition`, ...). `value.type` is something else:
 *   for `SessionInfo` it is the engaged/unengaged session type.
 * - `from.role` is the number 0 (agent) or 1 (user); older runtimes use strings.
 * - `timestamp` is epoch seconds. `timestampMs` carries the same instant in
 *   milliseconds and is preferred when present.
 *
 * No React, server, or network imports.
 */

export type JsonObject = Record<string, unknown>

export type ActivityRole = 'user' | 'bot' | 'other'

export function asObject(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

/**
 * Returns the activity array from a `content` value. Three shapes exist: a bare
 * array, `{ activities: [...] }`, and a double-encoded `{ text: "<json>" }`.
 * Malformed or unrecognized content yields an empty array, never an exception.
 */
export function extractTranscriptActivities(content: string | null | undefined): unknown[] {
  if (!content) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return []
  }
  if (Array.isArray(parsed)) return parsed
  const obj = asObject(parsed)
  if (!obj) return []
  if (Array.isArray(obj.activities)) return obj.activities
  if (typeof obj.text === 'string') {
    try {
      const inner = asObject(JSON.parse(obj.text))
      if (inner && Array.isArray(inner.activities)) return inner.activities
    } catch {
      return []
    }
  }
  return []
}

/**
 * The activity kind: top-level `valueType` first, then the event `name`, and only
 * as a last resort `value.type` (kept for fixtures and runtimes that predate
 * `valueType`). Case is preserved; compare case-insensitively.
 */
export function activityValueType(activity: unknown): string | undefined {
  const obj = asObject(activity)
  if (!obj) return undefined
  return nonEmptyString(obj.valueType) ?? nonEmptyString(obj.name) ?? nonEmptyString(asObject(obj.value)?.type)
}

export function activityRole(activity: unknown): ActivityRole {
  const role = asObject(asObject(activity)?.from)?.role
  if (role === 1 || role === '1' || (typeof role === 'string' && role.toLowerCase() === 'user')) return 'user'
  if (
    role === 0 ||
    role === '0' ||
    (typeof role === 'string' && ['bot', 'agent', 'channel'].includes(role.toLowerCase()))
  ) {
    return 'bot'
  }
  return 'other'
}

/** Converts epoch seconds, epoch milliseconds, a numeric string, or an ISO string to milliseconds. */
export function toEpochMs(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null
    return raw >= 1e12 ? raw : raw * 1000
  }
  if (typeof raw !== 'string' || !raw.trim()) return null
  const trimmed = raw.trim()
  if (/^\d+(\.\d+)?$/.test(trimmed)) return toEpochMs(Number(trimmed))
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

/** Millisecond instant of an activity, preferring the millisecond-precision `timestampMs`. */
export function activityTimeMs(activity: unknown): number | null {
  const obj = asObject(activity)
  if (!obj) return null
  return toEpochMs(obj.timestampMs) ?? toEpochMs(obj.timestamp)
}

/** `Metadata.BatchId` of a transcript row (oversize conversations are split across rows). Defaults to 1. */
export function transcriptBatchId(metadata: string | null | undefined): number {
  if (!metadata) return 1
  try {
    const raw = asObject(JSON.parse(metadata))?.BatchId
    const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseInt(raw, 10) : Number.NaN
    return Number.isFinite(value) && value > 0 ? value : 1
  } catch {
    return 1
  }
}
