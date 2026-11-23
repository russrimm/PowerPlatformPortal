/**
 * Bounded OData paging for Dataverse and other non-Graph OData-style APIs
 * (Power Platform connectivity, Copilot Studio tables, flow log tables).
 *
 * Each route used to hand-roll its own `@odata.nextLink` loop. Those loops
 * forwarded the delegated bearer token to whatever host the continuation link
 * named, differed on caps, and silently returned a subset. This module is the
 * single audited place for the walk:
 *
 * - every continuation link must stay on the validated org origin (and an
 *   optional path prefix) before it is fetched, so the token is never sent to
 *   another host;
 * - the walk is bounded by pages and, optionally, items;
 * - the result reports why the walk ended instead of hiding a partial result.
 *
 * Graph collections belong in `@/lib/graphPagination`; this helper is for
 * Dataverse-style OData only. It deliberately has no `server-only` or
 * `graphClient` import so route unit tests can mock the token helpers.
 */

import { parseRetryAfterMs } from '@/lib/apiRetryPolicy'
import { logger } from '@/lib/logger'

export interface ODataPage<T> {
  value?: T[]
  '@odata.nextLink'?: unknown
  /** Power Platform connectivity API spelling. */
  nextLink?: unknown
}

export type ODataWalkStopReason =
  | 'exhausted'
  | 'page_cap'
  | 'item_cap'
  | 'stopped'
  | 'invalid_next_link'
  | 'error'

export interface ODataWalkResult<T> {
  /** Empty when the walk streamed with `collect: false`. */
  items: T[]
  itemCount: number
  pagesFetched: number
  /** True only when the server reported no further pages. */
  complete: boolean
  /** True when more data existed but the walk stopped before reading it. */
  truncated: boolean
  stopReason: ODataWalkStopReason
  /** Set when `onError: 'partial'` swallowed a page failure. */
  error?: unknown
}

export interface ODataNextLinkScope {
  /** Origin the delegated token is allowed to reach, e.g. `https://org.crm.dynamics.com`. */
  allowedOrigin: string
  /** Required path prefix for continuation links, e.g. `/api/data/v9.2/`. */
  pathPrefix?: string
}

/**
 * Resolve a continuation link against the URL it came from and return it only
 * when it is HTTPS, on the allowed origin, free of credentials and inside the
 * optional path prefix. Returns `null` for anything else.
 */
export function resolveSameOriginNextLink(
  nextLink: unknown,
  previousUrl: string,
  scope: ODataNextLinkScope,
): string | null {
  if (typeof nextLink !== 'string' || !nextLink) return null
  let allowed: URL
  let next: URL
  try {
    allowed = new URL(scope.allowedOrigin)
    next = new URL(nextLink, previousUrl)
  } catch {
    return null
  }
  if (
    next.protocol !== 'https:' ||
    next.origin !== allowed.origin ||
    next.username ||
    next.password ||
    (scope.pathPrefix && !next.pathname.startsWith(scope.pathPrefix))
  ) {
    return null
  }
  return next.toString()
}

export interface WalkODataOptions<T> {
  initialUrl: string
  /** Defaults to the origin of `initialUrl`. */
  allowedOrigin?: string
  pathPrefix?: string
  /** Fetch and parse one page. The walk only calls it for validated URLs. */
  fetchPage: (url: string) => Promise<ODataPage<T>>
  /** Hard page bound. Default 50. */
  maxPages?: number
  /** Stop once this many items were read and more pages remain. */
  maxItems?: number
  /** Keep items in the result. Pass `false` to stream through `onPage`. Default true. */
  collect?: boolean
  /** Inspect each page; return `'stop'` to end the walk early. */
  onPage?: (
    items: T[],
    page: {
      number: number
      url: string
      /** The server reported another page. */
      hasMore: boolean
      /** The validated continuation URL, or null when absent or rejected. */
      nextUrl: string | null
    },
  ) => 'stop' | void | Promise<'stop' | void>
  /** `throw` (default) rethrows the original page error; `partial` returns what was read. */
  onError?: 'throw' | 'partial'
  /** Short name used in warnings. */
  label: string
}

const DEFAULT_MAX_PAGES = 50

export async function walkODataPages<T>(options: WalkODataOptions<T>): Promise<ODataWalkResult<T>> {
  const {
    initialUrl,
    fetchPage,
    onPage,
    pathPrefix,
    label,
    maxItems,
    collect = true,
    onError = 'throw',
  } = options
  const maxPages = Math.max(1, options.maxPages ?? DEFAULT_MAX_PAGES)
  const scope: ODataNextLinkScope = {
    allowedOrigin: options.allowedOrigin ?? new URL(initialUrl).origin,
    pathPrefix,
  }

  const items: T[] = []
  let itemCount = 0
  let pagesFetched = 0
  let url: string | null = initialUrl

  const finish = (stopReason: ODataWalkStopReason, error?: unknown): ODataWalkResult<T> => ({
    items,
    itemCount,
    pagesFetched,
    complete: stopReason === 'exhausted',
    truncated: stopReason !== 'exhausted' && stopReason !== 'error',
    stopReason,
    ...(error === undefined ? {} : { error }),
  })

  while (url) {
    const pageUrl: string = url
    let page: ODataPage<T>
    try {
      page = await fetchPage(pageUrl)
    } catch (err) {
      if (onError === 'throw') throw err
      return finish('error', err)
    }
    pagesFetched += 1

    const received = Array.isArray(page?.value) ? page.value : []
    // Never deliver or count more than the remaining budget, so an oversized
    // page cannot exceed maxItems or be reported as a complete result.
    const remaining = maxItems === undefined ? Infinity : Math.max(0, maxItems - itemCount)
    const overflowed = received.length > remaining
    const rows = overflowed ? received.slice(0, remaining) : received
    itemCount += rows.length
    if (collect) items.push(...rows)

    const rawNext = page?.['@odata.nextLink'] ?? page?.nextLink
    const hasNext = rawNext !== undefined && rawNext !== null && rawNext !== ''

    const resolved = hasNext ? resolveSameOriginNextLink(rawNext, pageUrl, scope) : null

    const decision = onPage
      ? await onPage(rows, { number: pagesFetched, url: pageUrl, hasMore: hasNext, nextUrl: resolved })
      : undefined

    if (overflowed) return finish('item_cap')
    if (!hasNext) return finish('exhausted')
    if (decision === 'stop') return finish('stopped')
    if (maxItems !== undefined && itemCount >= maxItems) return finish('item_cap')
    if (pagesFetched >= maxPages) return finish('page_cap')

    if (!resolved) {
      logger.warn(`[${label}] Ignored a continuation link outside the validated origin; result is partial`)
      return finish('invalid_next_link')
    }
    url = resolved
  }
  return finish('exhausted')
}

export class ODataHttpError extends Error {
  readonly status: number
  readonly body: string
  constructor(status: number, body: string, message?: string) {
    super(message ?? `HTTP ${status}: ${body.slice(0, 200)}`)
    this.name = 'ODataHttpError'
    this.status = status
    this.body = body
  }
}

export interface FetchODataJsonOptions {
  headers: HeadersInit
  /** Per-attempt timeout. Default 30 000 ms. */
  timeoutMs?: number
  /** Retries after the first attempt for 429 and 5xx. Default 2. */
  retries?: number
  /** Upper bound for any single backoff delay. Default 10 000 ms. */
  maxRetryDelayMs?: number
  /** Build the error thrown for a non-retryable (or exhausted) failure. */
  errorFactory?: (status: number, body: string) => Error
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * GET one OData page with bounded retry. 429 and 5xx are retried honoring
 * `Retry-After`; other 4xx fail immediately because retrying a denial or a bad
 * request cannot succeed. A 204 resolves to `{}`.
 */
export async function fetchODataJson<T = unknown>(
  url: string,
  options: FetchODataJsonOptions,
): Promise<T> {
  const {
    headers,
    timeoutMs = 30_000,
    retries = 2,
    maxRetryDelayMs = 10_000,
    errorFactory = (status, body) => new ODataHttpError(status, body),
    sleep = defaultSleep,
  } = options

  for (let attempt = 0; ; attempt += 1) {
    const doFetch = options.fetchImpl ?? fetch
    const res = await doFetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
    if (res.ok) {
      if (res.status === 204) return {} as T
      return (await res.json()) as T
    }
    const retryable = res.status === 429 || res.status >= 500
    if (retryable && attempt < retries) {
      const wait = parseRetryAfterMs(res.headers.get('retry-after')) ?? 500 * 2 ** attempt
      await res.text().catch(() => undefined)
      await sleep(Math.min(wait, maxRetryDelayMs))
      continue
    }
    const body = await res.text().catch(() => '')
    throw errorFactory(res.status, body)
  }
}
