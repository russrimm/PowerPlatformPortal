'use client'

import { ArrowPathIcon } from '@heroicons/react/24/outline'
import { useEffect, useState, type ReactNode } from 'react'
import { useHydrated } from '@/lib/hooks/useHydrated'
import { formatAbsoluteDateTime, formatHydrationSnapshotDateTime, formatRelativeTime } from '@/lib/time'

export interface DataFreshnessProps {
  /** Tenant, subscription, environment, or other scope the data belongs to. */
  scope?: ReactNode
  /** When the displayed data was retrieved. `null` renders "Not loaded yet". */
  updatedAt?: Date | string | number | null
  /** Explicit stale flag, e.g. when a refresh failed and older data is still shown. */
  stale?: boolean
  /** Performs a real refetch. The button is disabled while `refreshing`. */
  onRefresh?: () => void | Promise<unknown>
  refreshing?: boolean
  refreshLabel?: string
  /** Names what Refresh reloads for assistive technology when several share a page. */
  refreshTarget?: string
  className?: string
}

function toDate(value: Date | string | number): Date | null {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/**
 * Standard scope + freshness + refresh line for data pages.
 *
 * The relative time re-renders each minute so "Updated 2m ago" does not freeze
 * at its first value; the absolute timestamp is always available to assistive
 * technology and on hover.
 *
 * "2m ago" depends on the viewer's clock, and the absolute form on their time
 * zone and locale, none of which the server knows. Until hydration finishes the
 * text is therefore a fixed UTC rendering of `updatedAt` (the same one
 * `<DateTime>` uses), so the server HTML and the browser's first render are
 * identical; the relative text replaces it right after. `updatedAt` itself must
 * be the same value on both sides, so a server-rendered page should pass the
 * time the server captured instead of creating a new `Date` during render.
 */
export default function DataFreshness({
  scope,
  updatedAt,
  stale = false,
  onRefresh,
  refreshing = false,
  refreshLabel = 'Refresh',
  refreshTarget,
  className,
}: DataFreshnessProps) {
  const hydrated = useHydrated()
  const [, setTick] = useState(0)
  useEffect(() => {
    if (updatedAt === undefined || updatedAt === null) return
    const timer = window.setInterval(() => setTick(value => value + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [updatedAt])

  const date = updatedAt === undefined || updatedAt === null ? null : toDate(updatedAt)
  const hasFreshness = updatedAt !== undefined

  if (!scope && !hasFreshness && !onRefresh) return null

  return (
    <div className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs portal-standard-muted ${className ?? ''}`}>
      {scope ? (
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <span className="font-semibold">Scope:</span> {scope}
        </span>
      ) : null}
      {hasFreshness ? (
        <span className="inline-flex items-center gap-1.5" role="status" aria-live="polite">
          {date ? (
            <time dateTime={date.toISOString()} title={hydrated ? formatAbsoluteDateTime(date) : formatHydrationSnapshotDateTime(date)}>
              {hydrated ? (
                <>
                  Updated {formatRelativeTime(date).replace(/^Just now$/, 'just now')}
                  <span className="sr-only"> ({formatAbsoluteDateTime(date)})</span>
                </>
              ) : (
                <>Updated {formatHydrationSnapshotDateTime(date)}</>
              )}
            </time>
          ) : (
            <span>{refreshing ? 'Loading…' : 'Not loaded yet'}</span>
          )}
          {stale ? <span className="portal-standard-status portal-standard-status-warning py-0 text-xs">Stale</span> : null}
          {refreshing && date ? <span>· Refreshing…</span> : null}
        </span>
      ) : null}
      {onRefresh ? (
        <button
          type="button"
          onClick={() => { void onRefresh() }}
          disabled={refreshing}
          className="portal-btn portal-btn-ghost portal-btn-xs inline-flex items-center gap-1"
        >
          <ArrowPathIcon className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin motion-reduce:animate-none' : ''}`} aria-hidden="true" />
          {refreshing ? 'Refreshing…' : refreshLabel}
          {refreshTarget ? <span className="sr-only"> {refreshTarget}</span> : null}
        </button>
      ) : null}
    </div>
  )
}
