import { GUID_RE } from '@/lib/validators'

/**
 * Everything that reaches a KQL string or an ARM path passes through here, so
 * a validated value is the only kind the query builders ever see.
 */

const APP_INSIGHTS_RESOURCE_ID_RE =
  /^\/subscriptions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/resourcegroups\/[a-z0-9_().-]{1,90}\/providers\/microsoft\.insights\/components\/[a-z0-9_.-]{1,260}$/i

const HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/

export function isGuid(value: unknown): value is string {
  return typeof value === 'string' && GUID_RE.test(value)
}

/** A Power Platform environment name: a GUID, or `Default-<tenant GUID>` for the default environment. */
export function isEnvironmentId(value: unknown): value is string {
  return typeof value === 'string' && GUID_RE.test(value.replace(/^default-/i, ''))
}

/** Lower-case environment ID without the `Default-` prefix, for comparing across APIs. */
export function normalizeEnvironmentId(value: string): string {
  return value.trim().toLowerCase().replace(/^default-/, '')
}

/**
 * Telemetry exports are not documented to say whether the default environment is
 * keyed with or without its `Default-` prefix, so both forms are matched.
 */
export function environmentKeys(environmentId: string): string[] {
  return [...new Set([environmentId.trim().toLowerCase(), normalizeEnvironmentId(environmentId)])]
}

/** An Application Insights component's ARM resource ID, nothing broader. */
export function isAppInsightsResourceId(value: unknown): value is string {
  return typeof value === 'string' && APP_INSIGHTS_RESOURCE_ID_RE.test(value)
}

/** Lower-cased DNS host from a bare host or an instance URL, or null when it is not a plain host. */
export function normalizeHost(value: unknown): string | null {
  if (typeof value !== 'string') return null
  let host = value.trim().toLowerCase()
  if (!host) return null
  host = host.replace(/^https?:\/\//, '').replace(/[/?#].*$/, '')
  return host.length <= 253 && HOST_RE.test(host) ? host : null
}

/** Last path segment of a resource ID, used as the display name. */
export function resourceNameFromId(resourceId: string): string {
  return resourceId.slice(resourceId.lastIndexOf('/') + 1)
}

/** A trimmed non-empty string, or null. */
export function asText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** A finite number from a JSON cell that may arrive as a number or a numeric string, or null. */
export function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const GUID_IN_TEXT_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

/**
 * Labels (operation, plug-in, and problem names) keep GUIDs, because a flow ID is
 * the only handle an admin has, but are flattened, truncated, and e-mail masked.
 */
export function truncateLabel(value: unknown, maxLength = 160): string {
  if (typeof value !== 'string') return ''
  const flattened = value.replace(EMAIL_RE, '[email]').replace(/\s+/g, ' ').trim()
  return flattened.length > maxLength ? `${flattened.slice(0, maxLength - 1)}…` : flattened
}

/**
 * Exception messages are the only free text this feature shows. They are
 * truncated and have e-mail addresses and GUIDs masked, but can still carry
 * tenant data (record names, column values), so the view is for admins.
 */
export function sanitizeMessage(value: unknown, maxLength = 160): string {
  if (typeof value !== 'string') return ''
  const flattened = value
    .replace(EMAIL_RE, '[email]')
    .replace(GUID_IN_TEXT_RE, '[id]')
    .replace(/\s+/g, ' ')
    .trim()
  return flattened.length > maxLength ? `${flattened.slice(0, maxLength - 1)}…` : flattened
}
