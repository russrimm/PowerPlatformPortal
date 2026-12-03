'use client'

import { ExclamationTriangleIcon } from '@heroicons/react/24/outline'

interface PartialResultsBannerProps {
  /**
   * `false` when the API stopped following `@odata.nextLink` at its page cap,
   * so more records exist upstream than are shown. Pass the `complete` field
   * from the route response. `undefined` is treated as complete, so an older
   * cached response that predates the flag renders nothing rather than a
   * false warning.
   */
  readonly complete?: boolean
  /** How many records the page actually received, if known. */
  readonly shownCount?: number
  /** Plural noun for the records, e.g. "devices". Used in the message. */
  readonly noun: string
  /**
   * What the reader should do about it — narrowing a filter, using an export,
   * or going to the native admin center. Keep it specific and actionable.
   */
  readonly action?: string
  /**
   * Replaces the first sentence when the list stopped for a reason other than the
   * page limit, for example a later page failed. Keep it to one plain sentence.
   */
  readonly reason?: string
  readonly className?: string
}

/**
 * Warns that a list is a capped subset of what exists in the tenant.
 *
 * This is the visible half of the bounded page-follow in `graphPagination.ts`.
 * The API caps how far it will page so a very large tenant degrades to a
 * partial answer instead of a timeout — but a partial answer presented as a
 * whole one is exactly the bug that work set out to fix. An admin counting
 * non-compliant devices off a silently truncated table reaches a wrong
 * conclusion and has no way to tell.
 *
 * Uses `role="status"` because the list is fetched asynchronously: the banner
 * appears after the initial render, and assistive technology needs to hear
 * that the results are incomplete without the user hunting for it. The icon
 * and the wording both carry the meaning, so the warning does not depend on
 * color alone.
 */
export default function PartialResultsBanner({
  complete,
  shownCount,
  noun,
  action,
  reason,
  className = '',
}: PartialResultsBannerProps) {
  if (complete !== false) return null

  return (
    <div
      role="status"
      className={`portal-card rounded-lg p-4 border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 ${className}`}
    >
      <div className="flex items-start gap-2">
        <ExclamationTriangleIcon
          className="h-5 w-5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400"
          aria-hidden="true"
        />
        <p className="text-sm text-amber-900 dark:text-amber-200 wrap-anywhere">
          <span className="font-semibold">Partial results.</span>{' '}
          {reason ?? (typeof shownCount === 'number'
            ? `This tenant has more ${noun} than are shown here — the first ${shownCount.toLocaleString()} were retrieved before the request hit its page limit.`
            : `This tenant has more ${noun} than are shown here — the request hit its page limit before retrieving them all.`)}{' '}
          Totals and counts on this page describe only the {noun} listed.
          {action ? ` ${action}` : ''}
        </p>
      </div>
    </div>
  )
}
