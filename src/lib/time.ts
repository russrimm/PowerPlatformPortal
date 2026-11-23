/**
 * Time utilities for relative time formatting and freshness indicators, plus
 * the canonical absolute date/time formatters shared across the app (see
 * `<DateTime>` in `src/app/components/DateTime.tsx`).
 */

type DateInput = string | Date | number | null | undefined

/**
 * Canonical "missing value" fallback for the formatters below and the
 * `<DateTime>` component. Matches the em dash convention already used across
 * most read-only data surfaces in the app (tables, detail cards, etc.),
 * rather than the plain hyphen used by the older `formatDate`/`formatDateOnly`
 * helpers in `src/lib/utils.ts`, which keep their existing default for
 * backward compatibility with their current callers.
 */
export const DATE_FALLBACK = '—'

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** True for bare "YYYY-MM-DD" values with no time component. */
export function isDateOnlyValue(value: DateInput): value is string {
  return typeof value === 'string' && DATE_ONLY_PATTERN.test(value)
}

/**
 * Matches an ISO-ish "YYYY-MM-DDTHH:mm[:ss[.sss]]" string with no trailing
 * `Z`/offset designator, e.g. "2026-09-27T17:44:00".
 */
const DATE_TIME_NO_ZONE_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/

/**
 * Parse a date-ish value into a `Date`. Returns `null` for missing or
 * invalid input instead of an "Invalid Date".
 *
 * Two string forms get deterministic handling rather than the JS `Date`
 * constructor's default (host-dependent and occasionally lenient) parsing:
 *
 * - A bare "YYYY-MM-DD" date is validated against its own calendar
 *   components so an impossible date such as "2026-02-30" is rejected
 *   instead of silently rolling over to March 2.
 * - A "YYYY-MM-DDTHH:mm:ss" timestamp with no `Z`/offset is otherwise
 *   parsed in the *host's* local time zone per spec, so the app server
 *   (fixed to UTC on Azure App Service) and a viewer's browser (any zone)
 *   would resolve it to different instants. Treat it as UTC instead, so
 *   parsing is deterministic regardless of where it runs.
 */
export function parseDateValue(value: DateInput): Date | null {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }
  if (isDateOnlyValue(value)) {
    const [year, month, day] = value.split('-').map(Number)
    const parsed = new Date(Date.UTC(year, month - 1, day))
    const isRealCalendarDate =
      parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
    return isRealCalendarDate ? parsed : null
  }
  if (typeof value === 'string' && DATE_TIME_NO_ZONE_PATTERN.test(value)) {
    const parsed = new Date(`${value}Z`)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

/**
 * ISO 8601 string for a `<time dateTime>` attribute. Date-only strings are
 * passed through unchanged (they are already a valid `dateTime` value and
 * carry no time zone to normalize); returns `null` for missing/invalid input.
 */
export function toIsoString(value: DateInput): string | null {
  if (isDateOnlyValue(value)) return value
  const date = parseDateValue(value)
  return date ? date.toISOString() : null
}

const hasIntl = typeof Intl !== 'undefined'

const absoluteDateTimeFormatter = hasIntl
  ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  : null

const absoluteDateFormatter = hasIntl
  ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
  : null

const utcDateTimeFormatter = hasIntl
  ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
  : null

const utcDateFormatter = hasIntl
  ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
  : null

/**
 * Fixed locale used only for the pre-hydration snapshot formatters below.
 * The viewer's actual locale is unknown/irrelevant here; what matters is
 * that the same locale is used regardless of which machine renders the
 * markup (the app server, which may run under any host locale, vs. the
 * browser).
 */
const HYDRATION_SNAPSHOT_LOCALE = 'en-US'

const snapshotDateTimeFormatter = hasIntl
  ? new Intl.DateTimeFormat(HYDRATION_SNAPSHOT_LOCALE, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
  : null

const snapshotDateFormatter = hasIntl
  ? new Intl.DateTimeFormat(HYDRATION_SNAPSHOT_LOCALE, { dateStyle: 'medium', timeZone: 'UTC' })
  : null

const snapshotTimeFormatter = hasIntl
  ? new Intl.DateTimeFormat(HYDRATION_SNAPSHOT_LOCALE, { timeStyle: 'short', timeZone: 'UTC' })
  : null

/**
 * Absolute date + time in the viewer's local time zone, e.g.
 * "Sep 27, 2026, 5:44 PM". This is the canonical "full timestamp" format for
 * the app; prefer this (or the `<DateTime>` component) over ad hoc
 * `toLocaleString()` calls so every page renders timestamps the same way.
 */
export function formatAbsoluteDateTime(value: DateInput, fallback: string = DATE_FALLBACK): string {
  const date = parseDateValue(value)
  if (!date) return fallback
  return absoluteDateTimeFormatter ? absoluteDateTimeFormatter.format(date) : date.toLocaleString()
}

/**
 * Absolute calendar date only, e.g. "Sep 27, 2026". Bare date-only strings
 * (e.g. "2026-09-27") are always formatted in UTC so the calendar date never
 * shifts by a day for viewers behind or ahead of UTC — the `Date` constructor
 * treats such strings as UTC midnight, and formatting that instant in the
 * viewer's local zone can show the previous or next day.
 */
export function formatCalendarDate(value: DateInput, fallback: string = DATE_FALLBACK): string {
  const date = parseDateValue(value)
  if (!date) return fallback
  if (isDateOnlyValue(value)) {
    return utcDateFormatter ? utcDateFormatter.format(date) : date.toISOString().slice(0, 10)
  }
  return absoluteDateFormatter ? absoluteDateFormatter.format(date) : date.toLocaleDateString()
}

/**
 * Like `formatCalendarDate`, but with caller-chosen `Intl` options (for example
 * a short "Sep 27" chart label). A bare "YYYY-MM-DD" report date is formatted in
 * UTC so it never shifts to the previous day west of UTC; timestamps use the
 * viewer's local zone.
 */
export function formatCalendarDateWith(
  value: DateInput,
  options: Intl.DateTimeFormatOptions,
  fallback: string = DATE_FALLBACK,
  locale?: string,
): string {
  const date = parseDateValue(value)
  if (!date) return fallback
  try {
    return new Intl.DateTimeFormat(locale, isDateOnlyValue(value) ? { ...options, timeZone: 'UTC' } : options).format(date)
  } catch {
    return date.toISOString().slice(0, 10)
  }
}
/**
 * Absolute date + time explicitly labelled as UTC, for sources that only
 * report UTC-only timestamps and should not be silently reinterpreted in the
 * viewer's local zone.
 */
export function formatUtcDateTime(value: DateInput, fallback: string = DATE_FALLBACK): string {
  const date = parseDateValue(value)
  if (!date) return fallback
  const formatted = utcDateTimeFormatter ? utcDateTimeFormatter.format(date) : date.toUTCString()
  return `${formatted} UTC`
}

/**
 * Calendar date of a full timestamp as seen in UTC, e.g. "Sep 27, 2026". Used
 * as the deterministic, environment-independent render for `<DateTime mode="date">`
 * before it has mounted (see that component); date-only sources should use
 * `formatCalendarDate` instead, which is already time-zone independent.
 */
export function formatUtcCalendarDate(value: DateInput, fallback: string = DATE_FALLBACK): string {
  const date = parseDateValue(value)
  if (!date) return fallback
  return utcDateFormatter ? utcDateFormatter.format(date) : date.toISOString().slice(0, 10)
}

/**
 * Deterministic, environment-independent snapshot used only for the
 * pre-hydration render of `<DateTime>` (see that component). The app server
 * (e.g. Azure App Service) and the viewer's browser can differ in both time
 * zone *and* locale, so `formatUtcDateTime`/`formatUtcCalendarDate` above are
 * not safe for a first paint that must match on both sides: they fix the
 * time zone but still use the *environment's* default locale
 * (`Intl.DateTimeFormat(undefined, ...)`). These fix the locale too, so the
 * server-rendered HTML and the client's first paint are byte-identical
 * before hydration, regardless of host/browser locale or time zone. Not
 * intended for general use — prefer `formatAbsoluteDateTime`/
 * `formatUtcDateTime`/etc. once mounted.
 */
export function formatHydrationSnapshotDateTime(value: DateInput, fallback: string = DATE_FALLBACK): string {
  const date = parseDateValue(value)
  if (!date) return fallback
  const formatted = snapshotDateTimeFormatter ? snapshotDateTimeFormatter.format(date) : date.toISOString()
  return `${formatted} UTC`
}

/** Deterministic pre-hydration snapshot for calendar-date-only rendering (see `formatHydrationSnapshotDateTime`). */
export function formatHydrationSnapshotDate(value: DateInput, fallback: string = DATE_FALLBACK): string {
  const date = parseDateValue(value)
  if (!date) return fallback
  return snapshotDateFormatter ? snapshotDateFormatter.format(date) : date.toISOString().slice(0, 10)
}

/** Deterministic pre-hydration snapshot for time-of-day rendering (see `formatHydrationSnapshotDateTime`). */
export function formatHydrationSnapshotTimeOfDay(value: DateInput, fallback: string = DATE_FALLBACK): string {
  const date = parseDateValue(value)
  if (!date) return fallback
  const formatted = snapshotTimeFormatter ? snapshotTimeFormatter.format(date) : date.toISOString()
  return `${formatted} UTC`
}

const timeOfDayFormatter = hasIntl
  ? new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })
  : null

const utcTimeOfDayFormatter = hasIntl
  ? new Intl.DateTimeFormat(undefined, { timeStyle: 'short', timeZone: 'UTC' })
  : null

/**
 * Time of day only, in the viewer's local zone, e.g. "5:44 PM". For sources
 * that report a Unix epoch in *seconds* rather than milliseconds, convert
 * before calling (`value * 1000`).
 */
export function formatTimeOfDay(value: DateInput, fallback: string = DATE_FALLBACK): string {
  const date = parseDateValue(value)
  if (!date) return fallback
  return timeOfDayFormatter ? timeOfDayFormatter.format(date) : date.toLocaleTimeString()
}

/**
 * Time of day as seen in UTC, e.g. "10:44 PM". Used as the deterministic
 * pre-hydration render for `<DateTime mode="time">` (see that component).
 */
export function formatUtcTimeOfDay(value: DateInput, fallback: string = DATE_FALLBACK): string {
  const date = parseDateValue(value)
  if (!date) return fallback
  const formatted = utcTimeOfDayFormatter ? utcTimeOfDayFormatter.format(date) : date.toUTCString()
  return `${formatted} UTC`
}

/**
 * Format a date as relative time (e.g., "12m ago", "2h ago", "3d ago")
 */
export function formatRelativeTime(date: string | Date | undefined | null): string {
  if (!date) return 'Unknown'
  
  const now = new Date()
  const then = new Date(date)
  const diffMs = now.getTime() - then.getTime()
  
  // If the date is in the future or invalid, return the date
  if (diffMs < 0 || isNaN(diffMs)) {
    return then.toLocaleDateString()
  }
  
  const diffMinutes = Math.floor(diffMs / (1000 * 60))
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60))
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  
  if (diffMinutes < 1) {
    return 'Just now'
  } else if (diffMinutes < 60) {
    return `${diffMinutes}m ago`
  } else if (diffHours < 24) {
    return `${diffHours}h ago`
  } else if (diffDays < 30) {
    return `${diffDays}d ago`
  } else {
    return then.toLocaleDateString()
  }
}

/**
 * Get the color class for freshness tone based on how old the timestamp is
 * @returns Tailwind text color class
 */
export function freshnessTone(date: string | Date | undefined | null): string {
  if (!date) return 'text-neutral-400'
  
  const now = new Date()
  const then = new Date(date)
  const diffMs = now.getTime() - then.getTime()
  
  if (diffMs < 0 || isNaN(diffMs)) return 'text-neutral-400'
  
  const diffHours = diffMs / (1000 * 60 * 60)
  
  if (diffHours <= 2) {
    return 'text-neutral-400'
  } else if (diffHours <= 24) {
    return 'text-amber-400/80'
  } else {
    return 'text-red-400/80'
  }
}
