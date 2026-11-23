'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  DATE_FALLBACK,
  formatAbsoluteDateTime,
  formatCalendarDate,
  formatHydrationSnapshotDate,
  formatHydrationSnapshotDateTime,
  formatHydrationSnapshotTimeOfDay,
  formatRelativeTime,
  formatTimeOfDay,
  formatUtcCalendarDate,
  formatUtcDateTime,
  formatUtcTimeOfDay,
  parseDateValue,
  toIsoString,
} from '@/lib/time'

export type DateTimeMode = 'datetime' | 'date' | 'relative' | 'time'

export interface DateTimeProps {
  /** The value to render. `null`/`undefined`/invalid render `fallback`. */
  value: string | Date | number | null | undefined
  /**
   * `datetime` (default): absolute date + time, e.g. "Sep 27, 2026, 5:44 PM".
   * `date`: calendar date only, e.g. "Sep 27, 2026".
   * `time`: time of day only, e.g. "5:44 PM"; the full date + time is always
   * available via the `title` tooltip since the visible text has no date.
   * `relative`: "5m ago" style text; the absolute value is always available
   * via the `title` tooltip and to assistive technology.
   */
  mode?: DateTimeMode
  /** Label the value as UTC instead of converting it to the viewer's local zone. */
  utc?: boolean
  fallback?: string
  className?: string
}

/**
 * One `<time>` element for every timestamp in the app, so the same value
 * never renders as "9/27/2026" on one page and "Sep 27, 2026, 5:44 PM, or a
 * raw ISO string on another.
 *
 * `datetime`/`date`/`relative`/`time` formatting depends on the viewer's
 * browser time zone *and* locale, both of which can differ from the app
 * server that renders the first HTML (e.g. UTC/`en-US` on Azure App Service
 * vs. a browser in `Europe/Berlin`/`de-DE`). To keep the server-rendered
 * markup and the client's first paint byte-identical (see `DataFreshness`),
 * every mode's initial render uses a deterministic, locale-and-zone-fixed
 * snapshot (`formatHydrationSnapshot*`); once mounted, a `useSyncExternalStore`
 * subscription (no state update needed) swaps to the viewer's actual
 * locale/zone. `title` follows the same rule: it must never read the
 * viewer's local formatting before hydration, or the attribute itself would
 * mismatch between server and client.
 */
// Mirrors the `useMediaQuery` pattern in `@/lib/hooks`: a fixed server
// snapshot of `false` and a client snapshot of `true` gives one hydration
// re-render without a synchronous `setState` inside an effect body.
const subscribeNoop = () => () => {}
const getHydratedSnapshot = () => true
const getServerSnapshot = () => false

export default function DateTime({ value, mode = 'datetime', utc = false, fallback = DATE_FALLBACK, className }: DateTimeProps) {
  const hydrated = useSyncExternalStore(subscribeNoop, getHydratedSnapshot, getServerSnapshot)
  const [, setTick] = useState(0)

  const date = parseDateValue(value)
  const time = date?.getTime()

  // Relative text ("5m ago") depends on the current time, so re-render every
  // minute once mounted (matches `DataFreshness`) or it would freeze at
  // whatever it happened to say when the component first hydrated.
  useEffect(() => {
    if (!hydrated || mode !== 'relative' || time === undefined) return
    const timer = window.setInterval(() => setTick(count => count + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [hydrated, mode, time])

  if (!date) {
    return <span className={className}>{fallback}</span>
  }

  const iso = toIsoString(value) ?? undefined

  let text: string
  let title: string | undefined

  if (!hydrated) {
    // Deterministic snapshot: fixed locale + UTC, so the text (and title,
    // where present) are identical on the server and the client's first
    // paint no matter the host/browser locale or time zone. Date-only
    // sources are already time-zone independent (see `formatCalendarDate`),
    // but still need the fixed *locale* here, so they get no special case.
    // `relative` also uses the absolute snapshot here rather than
    // `formatRelativeTime`: that formatter reads "now" at render time, which
    // differs between the server's render and the client's hydration, so it
    // would itself cause a mismatch.
    if (mode === 'date') {
      text = formatHydrationSnapshotDate(value)
    } else if (mode === 'time') {
      text = formatHydrationSnapshotTimeOfDay(date)
    } else {
      text = formatHydrationSnapshotDateTime(date)
    }
    title = mode === 'relative' || mode === 'time' ? formatHydrationSnapshotDateTime(date) : undefined
  } else {
    // `utc` only controls whether the absolute forms (`datetime`/`date`/
    // `time`, and the `title` tooltip) are shown in UTC or the viewer's
    // local zone. `relative` text itself ("5m ago") is the same regardless
    // of `utc`; that prop instead selects which absolute value backs its
    // `title`.
    const absoluteTitle = utc ? formatUtcDateTime(date) : formatAbsoluteDateTime(date)
    if (mode === 'relative') {
      text = formatRelativeTime(date)
      title = absoluteTitle
    } else if (mode === 'date') {
      text = utc ? formatUtcCalendarDate(value) : formatCalendarDate(value)
    } else if (mode === 'time') {
      text = utc ? formatUtcTimeOfDay(date) : formatTimeOfDay(date)
      title = absoluteTitle
    } else {
      text = utc ? formatUtcDateTime(date) : formatAbsoluteDateTime(date)
    }
  }

  return (
    <time dateTime={iso} title={title} className={className}>
      {text}
    </time>
  )
}
