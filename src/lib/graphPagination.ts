/**
 * Bounded pagination for Microsoft Graph collections.
 *
 * ## Why this exists
 *
 * Graph returns collections one page at a time and signals more data with
 * `@odata.nextLink`. A route that reads `response.value` and stops has shown the
 * admin the first page and told them nothing — so a tenant with 4,000 devices
 * looks like a tenant with 100. In an administration portal that is not a
 * cosmetic bug: it drives wrong decisions ("only 12 devices are non-compliant")
 * off a truncated sample.
 *
 * ## Why it is bounded
 *
 * The naive fix — `while (nextLink) { ... }` — trades a correctness bug for an
 * availability bug. On a tenant-wide collection that loop can mean tens of
 * thousands of records in a request path: a timeout, memory pressure, and a
 * burst of calls against an already-throttled tenant. So every collect here is
 * capped, and when the cap is reached the result says so via `complete: false`
 * rather than quietly returning a bigger truncated list. Callers surface that
 * to the UI, which keeps the "the admin knows what they are looking at"
 * property that the original bug broke.
 *
 * Throttling and transient-failure retries are NOT reimplemented here. The
 * fetch adapter delegates to `fetchGraphWithRetry`, and the Graph SDK adapter
 * in `graphClient.ts` delegates to that client's own `Retry-After` handling.
 *
 * @see https://learn.microsoft.com/graph/paging
 * @see https://learn.microsoft.com/graph/throttling
 */

import { fetchGraphWithRetry } from '@/lib/graphFetch'

/** Minimal shape of a Graph collection response page. */
export interface GraphPage<T> {
  value?: T[]
  '@odata.nextLink'?: string
}

/** Result of a bounded page-follow. */
export interface PagedCollection<T> {
  /** Every item retrieved, in Graph's order, across the pages that were read. */
  items: T[]
  /**
   * `true` when Graph reported no further pages — the collection is whole.
   *
   * `false` when more data exists upstream that we deliberately did not fetch
   * (page cap reached, or a later page failed). Callers MUST surface this;
   * returning a truncated list as if it were complete is the bug this module
   * exists to fix.
   */
  complete: boolean
  /** How many pages were actually read. */
  pagesFetched: number
}

/**
 * Default page cap. With Graph's typical 100-999 items per page this keeps a
 * worst case in the low thousands of records, which stays inside a route's
 * time and memory budget. Raise it per call site only with a reason.
 */
export const DEFAULT_MAX_PAGES = 10

export interface CollectOptions<T = unknown> {
  /** Maximum pages to read, including the first. Default {@link DEFAULT_MAX_PAGES}. */
  maxPages?: number
  /**
   * Stop once this many items have been collected, without requesting the next
   * page. The returned `items` are NOT truncated to this length — a page that
   * crosses the threshold is kept whole, so a caller that needs an exact count
   * still slices. `complete` is `false` when the walk stopped here and Graph
   * had more.
   *
   * Some collections are bounded by how many records the caller can use rather
   * than by page count. Expressing that here keeps the stop condition inside
   * the one audited walk instead of a hand-rolled loop per route.
   */
  maxItems?: number
  /**
   * Keep only items for which this returns `true`. Rejected items are dropped
   * before they are counted, so {@link maxItems} bounds the ACCEPTED rows, not
   * the raw page contents. Use it when the upstream cannot filter server-side
   * (for example an unsupported `$filter`) and the caller's budget is expressed
   * in matching rows.
   */
  include?: (item: T) => boolean
  /**
   * Called after every page that was read, including the first, with the items
   * accepted from that page. Lets a streaming route report progress per page
   * without hand-rolling its own `@odata.nextLink` loop. An error thrown here
   * always propagates; it is never downgraded to an incomplete result.
   */
  onPage?: (page: { items: T[]; pageNumber: number; hasMore: boolean }) => void | Promise<void>
  /**
   * Set `false` when {@link onPage} consumes the items, so a long walk does not
   * also hold every row in memory. `items` is then empty; `maxItems` still
   * counts accepted rows. Default `true`.
   */
  retainItems?: boolean
  /**
   * What a failure on a LATER page does. `'incomplete'` (default) logs it and
   * returns what was read with `complete: false`. `'throw'` rethrows it, for a
   * caller whose existing contract is to fail the request rather than report a
   * partial result.
   */
  laterPageFailure?: 'incomplete' | 'throw'
  /** Label used in the server-side log line when the cap is hit. */
  label?: string
}

/**
 * Generic bounded page-follow.
 *
 * `fetchPage` is called with `undefined` for the first page and thereafter with
 * the raw `@odata.nextLink` value.
 *
 * Error contract, chosen so this can be dropped into existing routes without
 * changing their failure behaviour:
 *  - A failure on the FIRST page propagates, so the route's existing
 *    `toClientError` path reports it exactly as before.
 *  - A failure on a LATER page is logged and ends the walk with
 *    `complete: false`. Discarding thousands of already-retrieved rows because
 *    page 7 failed would be a worse answer than a labelled partial one.
 */
export async function collectGraphPages<T>(
  fetchPage: (nextLink?: string) => Promise<GraphPage<T> | null | undefined>,
  options: CollectOptions<T> = {}
): Promise<PagedCollection<T>> {
  const maxPages = Math.max(1, options.maxPages ?? DEFAULT_MAX_PAGES)
  const maxItems = options.maxItems
  const label = options.label ?? 'graph'

  const retainItems = options.retainItems ?? true
  const items: T[] = []
  let acceptedCount = 0
  let pagesFetched = 0

  const ingest = async (page: GraphPage<T> | null | undefined): Promise<string | undefined> => {
    const raw = Array.isArray(page?.value) ? page!.value! : []
    const accepted = options.include ? raw.filter(options.include) : raw
    acceptedCount += accepted.length
    if (retainItems) items.push(...accepted)
    const next = page?.['@odata.nextLink']
    pagesFetched++
    await options.onPage?.({ items: accepted, pageNumber: pagesFetched, hasMore: !!next })
    return next
  }

  const reachedItemCap = () => maxItems !== undefined && acceptedCount >= maxItems
  const warnItemCap = () =>
    console.warn(
      `[${label}] item cap of ${maxItems} reached with ${acceptedCount} item(s) after ${pagesFetched} page(s); more data exists upstream and the result is reported as incomplete`
    )

  let nextLink = await ingest(await fetchPage())

  if (nextLink && reachedItemCap()) {
    warnItemCap()
    return { items, complete: false, pagesFetched }
  }

  while (nextLink && pagesFetched < maxPages) {
    let page: GraphPage<T> | null | undefined
    try {
      page = await fetchPage(nextLink)
    } catch (err) {
      if (options.laterPageFailure === 'throw') throw err
      console.error(
        `[${label}] pagination stopped after ${pagesFetched} page(s); result is incomplete:`,
        err
      )
      return { items, complete: false, pagesFetched }
    }
    nextLink = await ingest(page)

    if (nextLink && reachedItemCap()) {
      warnItemCap()
      return { items, complete: false, pagesFetched }
    }
  }

  if (nextLink) {
    console.warn(
      `[${label}] page cap of ${maxPages} reached with ${acceptedCount} item(s); more data exists upstream and the result is reported as incomplete`
    )
    return { items, complete: false, pagesFetched }
  }

  return { items, complete: true, pagesFetched }
}

/**
 * Resolve an `@odata.nextLink` against the request that produced it.
 *
 * Graph returns an absolute URL, but a handful of endpoints (and every test
 * double) return a relative one, so resolve rather than assume.
 */
export function resolveNextLink(nextLink: string, previousUrl: string): string {
  try {
    return new URL(nextLink, previousUrl).toString()
  } catch {
    return nextLink
  }
}

/**
 * Bounded page-follow for routes that call Graph with raw `fetch` and a bearer
 * token, rather than through the Graph SDK client.
 *
 * Throttling and transient retries come from `fetchGraphWithRetry`; this adds
 * only the page walk on top.
 *
 * A non-OK FIRST page throws (preserving the caller's existing error path); a
 * non-OK later page ends the walk with `complete: false`.
 */
export async function fetchAllGraphPages<T>(
  initialUrl: string,
  init: RequestInit = {},
  options: CollectOptions<T> = {}
): Promise<PagedCollection<T>> {
  let currentUrl = initialUrl

  return collectGraphPages<T>(async (nextLink) => {
    const url = nextLink ? resolveNextLink(nextLink, currentUrl) : initialUrl
    currentUrl = url

    const response = await fetchGraphWithRetry(url, init)
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      const err = new Error(`Graph API error ${response.status}: ${body}`) as Error & {
        status?: number
        statusCode?: number
      }
      err.status = response.status
      err.statusCode = response.status
      // Only the first page may fail the whole request; collectGraphPages
      // downgrades a later failure to an incomplete result.
      throw err
    }
    return (await response.json()) as GraphPage<T>
  }, options)
}
