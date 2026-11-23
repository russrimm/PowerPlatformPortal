import type { StoredAuditLogRecord } from '@/lib/dto/audit-log'

/**
 * Admin activity: the portal's own record of sensitive actions (writes, policy
 * changes, approvals). Safe for client and server; it only reshapes records the
 * audit store already holds and never widens what they disclose.
 */

export const ADMIN_ACTIVITY_CATEGORY = 'sensitive-action'

export const ADMIN_ACTIVITY_RANGES = ['24h', '7d', '30d', '90d', 'custom', 'incident'] as const
export type AdminActivityRange = (typeof ADMIN_ACTIVITY_RANGES)[number]

export const ADMIN_ACTIVITY_RESULTS = ['success', 'failure', 'requested', 'accepted', 'unknown'] as const
export type AdminActivityResult = (typeof ADMIN_ACTIVITY_RESULTS)[number]

export const MAX_CUSTOM_RANGE_DAYS = 365
export const MAX_INCIDENT_LOOKBACK_HOURS = 168

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const PRESET_RANGE_MS: Record<'24h' | '7d' | '30d' | '90d', number> = {
  '24h': DAY_MS,
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
  '90d': 90 * DAY_MS,
}

export interface AdminActivityEntry {
  id: string
  occurredAt: string
  operation: string
  service: string | null
  actor: string | null
  result: string
  targetType: string | null
  targetId: string | null
  method: string | null
  path: string | null
  ip: string | null
  userAgent: string | null
  freezeOverride: boolean
  freezeWindowIds: string[]
  /** Remaining scalar details the action recorded, bounded in count and length. */
  details: Record<string, string | number | boolean>
}

export interface AdminActivitySummary {
  total: number
  failures: number
  freezeOverrides: number
  actors: number
  operations: number
}

export interface ActivityWindowInput {
  range: AdminActivityRange
  now?: Date
  start?: string
  end?: string
  incidentTime?: string
  lookbackHours?: number
}

export type ActivityWindowResult =
  | { ok: true; start: string; end: string }
  | { ok: false; error: string }

const MAX_DETAIL_KEYS = 40
const MAX_DETAIL_TEXT = 500
const EXTRACTED_KEYS = new Set([
  'targetType', 'targetId', 'resourceType', 'resourceId', 'method', 'path', 'ip', 'userAgent',
  'changeFreezeOverride', 'changeFreezeWindowIds', 'changeFreezeWindowCount',
])

function text(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

function validIso(value: unknown): string | null {
  const raw = text(value)
  if (!raw) return null
  const time = Date.parse(raw)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

function freezeWindowIds(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.join(',') : text(value)
  return raw ? raw.split(',').map(id => id.trim()).filter(Boolean) : []
}

export function toAdminActivityEntry(record: StoredAuditLogRecord): AdminActivityEntry | null {
  const raw = (record.raw && typeof record.raw === 'object' ? record.raw : {}) as Record<string, unknown>
  const occurredAt = validIso(record.activityDateTime) ?? validIso(record.createdAt)
  if (!occurredAt || !record.id) return null

  const details: AdminActivityEntry['details'] = {}
  for (const [key, value] of Object.entries(raw)) {
    if (EXTRACTED_KEYS.has(key) || Object.keys(details).length >= MAX_DETAIL_KEYS) continue
    if (typeof value === 'string') details[key] = value.slice(0, MAX_DETAIL_TEXT)
    else if (typeof value === 'number' || typeof value === 'boolean') details[key] = value
  }

  return {
    id: record.id,
    occurredAt,
    operation: text(record.operation) ?? 'Unknown action',
    service: text(record.service),
    actor: text(record.userPrincipalName) ?? text(record.userId),
    result: text(record.resultStatus) ?? 'unknown',
    targetType: text(raw.targetType) ?? text(raw.resourceType),
    targetId: text(raw.targetId) ?? text(raw.resourceId),
    method: text(raw.method),
    path: text(raw.path),
    ip: text(raw.ip),
    userAgent: text(raw.userAgent)?.slice(0, MAX_DETAIL_TEXT) ?? null,
    freezeOverride: raw.changeFreezeOverride === true || raw.changeFreezeOverride === 'true',
    freezeWindowIds: freezeWindowIds(raw.changeFreezeWindowIds),
    details,
  }
}

export function toAdminActivityEntries(records: readonly StoredAuditLogRecord[]): AdminActivityEntry[] {
  return records.flatMap(record => {
    const entry = toAdminActivityEntry(record)
    return entry ? [entry] : []
  })
}

export function summarizeAdminActivity(entries: readonly AdminActivityEntry[]): AdminActivitySummary {
  return {
    total: entries.length,
    failures: entries.filter(entry => entry.result === 'failure').length,
    freezeOverrides: entries.filter(entry => entry.freezeOverride).length,
    actors: new Set(entries.flatMap(entry => entry.actor ? [entry.actor.toLowerCase()] : [])).size,
    operations: new Set(entries.map(entry => entry.operation)).size,
  }
}

export function resolveActivityWindow(input: ActivityWindowInput): ActivityWindowResult {
  const now = input.now ?? new Date()
  if (input.range === 'custom') {
    const start = validIso(input.start)
    const end = validIso(input.end)
    if (!start || !end) return { ok: false, error: 'Choose a valid start and end time.' }
    if (Date.parse(start) >= Date.parse(end)) return { ok: false, error: 'The start time must be before the end time.' }
    if (Date.parse(end) - Date.parse(start) > MAX_CUSTOM_RANGE_DAYS * DAY_MS) {
      return { ok: false, error: `Choose a range of ${MAX_CUSTOM_RANGE_DAYS} days or less.` }
    }
    return { ok: true, start, end }
  }

  if (input.range === 'incident') {
    const incident = validIso(input.incidentTime)
    if (!incident) return { ok: false, error: 'Choose when the incident started.' }
    const lookback = input.lookbackHours ?? 24
    if (!Number.isInteger(lookback) || lookback < 1 || lookback > MAX_INCIDENT_LOOKBACK_HOURS) {
      return { ok: false, error: `Look back between 1 and ${MAX_INCIDENT_LOOKBACK_HOURS} hours.` }
    }
    const end = Date.parse(incident)
    return { ok: true, start: new Date(end - lookback * HOUR_MS).toISOString(), end: new Date(end).toISOString() }
  }

  const span = PRESET_RANGE_MS[input.range]
  return { ok: true, start: new Date(now.getTime() - span).toISOString(), end: now.toISOString() }
}

export type FreezeWindowState = 'active' | 'upcoming' | 'past'

export function freezeWindowState(window: { start: string; end: string }, now: Date = new Date()): FreezeWindowState {
  const time = now.getTime()
  if (Date.parse(window.end) < time) return 'past'
  if (Date.parse(window.start) > time) return 'upcoming'
  return 'active'
}
