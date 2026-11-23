/**
 * Completeness metadata for AI chat tool results.
 *
 * Tool output goes straight back to the model, which repeats it to the
 * administrator. A first page that is labelled `total` therefore turns into a
 * confident, wrong statement about the tenant. These helpers keep every paged
 * tool result honest: a count is named `returned`, and `complete` / `truncated`
 * say whether the upstream collection was read to the end.
 *
 * The walks reuse the audited bounded helpers (`walkODataPages` for Dataverse,
 * `collectGraphPages` for Graph) so the page cap and continuation-link origin
 * checks live in one place.
 */

import { collectGraphPages, type PagedCollection } from '@/lib/graphPagination'
import { fetchGraphWithRetry } from '@/lib/graphFetch'
import { walkODataPages, type ODataWalkStopReason } from '@/lib/dataversePagination'

export const CHAT_DATAVERSE_MAX_ROWS = 100
export const CHAT_DATAVERSE_MAX_PAGES = 5
export const CHAT_GRAPH_MAX_PAGES = 5

const DATAVERSE_API_PATH_PREFIX = '/api/data/v9.2/'
const GRAPH_ORIGIN = 'https://graph.microsoft.com'

export interface ChatCompleteness {
  /** Number of items in this result. Never a tenant-wide total unless `complete` is true. */
  returned: number
  /** True only when the upstream reported no further pages. */
  complete: boolean
  /** True when more data may exist than was returned. */
  truncated: boolean
  /** Present when the result is partial; instructs the model how to describe it. */
  note?: string
}

export function partialResultNote(returned: number, subject: string): string {
  return `Partial result: ${returned} ${subject} returned, but more exist upstream. Do not present ${returned} as the total; say the list is partial and suggest narrowing the filter.`
}

/** Completeness for a single-page tool call, judged by whether the provider sent a continuation link. */
export function singlePageCompleteness(returned: number, continuation: unknown, subject: string): ChatCompleteness {
  const truncated = typeof continuation === 'string' ? continuation.length > 0 : Boolean(continuation)
  return truncated
    ? { returned, complete: false, truncated: true, note: partialResultNote(returned, subject) }
    : { returned, complete: true, truncated: false }
}

export interface ChatDataverseQueryResult extends ChatCompleteness {
  rows: unknown[]
  pagesFetched: number
  stopReason: ODataWalkStopReason
}

export interface DataverseQueryInput {
  /** Validated Dataverse Web API origin, e.g. `https://org.api.crm.dynamics.com`. */
  apiBase: string
  entitySet: string
  params: URLSearchParams
  token: string
  /** Row budget requested by the model. Clamped to {@link CHAT_DATAVERSE_MAX_ROWS}. */
  limit: number
}

/**
 * Read up to `limit` rows from a Dataverse table and report whether more rows
 * exist. Pages are requested through `odata.maxpagesize` so the server, not a
 * guess from the row count, says whether another page remains.
 */
export async function readDataverseRows(input: DataverseQueryInput): Promise<ChatDataverseQueryResult> {
  const limit = Math.min(CHAT_DATAVERSE_MAX_ROWS, Math.max(1, Math.trunc(Number.isFinite(input.limit) ? input.limit : 20)))
  const initialUrl = `${input.apiBase}${DATAVERSE_API_PATH_PREFIX}${input.entitySet}?${input.params.toString()}`
  const headers = {
    Authorization: `Bearer ${input.token}`,
    Accept: 'application/json',
    'OData-MaxVersion': '4.0',
    'OData-Version': '4.0',
    Prefer: `odata.maxpagesize=${limit}, odata.include-annotations="OData.Community.Display.V1.FormattedValue"`,
  }

  const walk = await walkODataPages<unknown>({
    initialUrl,
    pathPrefix: DATAVERSE_API_PATH_PREFIX,
    maxPages: CHAT_DATAVERSE_MAX_PAGES,
    maxItems: limit,
    onError: 'partial',
    label: 'chat dv_read_query',
    fetchPage: async (url) => {
      const res = await fetch(url, { headers })
      if (!res.ok) throw new Error(`Dataverse query ${res.status}: ${(await res.text()).slice(0, 200)}`)
      return res.json()
    },
  })

  // A first-page failure keeps its original error path; only a later page may degrade to a partial result.
  if (walk.stopReason === 'error' && walk.pagesFetched === 0) throw walk.error

  const complete = walk.complete
  return {
    rows: walk.items,
    returned: walk.itemCount,
    complete,
    truncated: !complete,
    pagesFetched: walk.pagesFetched,
    stopReason: walk.stopReason,
    ...(complete ? {} : { note: partialResultNote(walk.itemCount, 'row(s)') }),
  }
}

export interface SubscribedSku {
  skuPartNumber?: string
  consumedUnits?: number
  prepaidUnits?: { enabled?: number }
}

/** Follow only same-host Graph v1.0 continuation links; the bearer token is never sent elsewhere. */
function graphNextLinkUrl(nextLink: string): string {
  const url = new URL(nextLink)
  if (
    url.protocol !== 'https:' ||
    url.origin !== GRAPH_ORIGIN ||
    url.username ||
    url.password ||
    !url.pathname.startsWith('/v1.0/')
  ) {
    throw new Error('Graph continuation link outside the expected origin')
  }
  return url.toString()
}

/** Read subscribed SKUs with bounded paging so license totals are not computed from a first page alone. */
export async function fetchSubscribedSkus(graphToken: string): Promise<PagedCollection<SubscribedSku>> {
  const init: RequestInit = { headers: { Authorization: `Bearer ${graphToken}` } }
  return collectGraphPages<SubscribedSku>(
    async (nextLink) => {
      const url = nextLink ? graphNextLinkUrl(nextLink) : `${GRAPH_ORIGIN}/v1.0/subscribedSkus`
      const res = await fetchGraphWithRetry(url, init)
      if (!res.ok) throw new Error(`Graph subscribedSkus ${res.status}`)
      return res.json()
    },
    { maxPages: CHAT_GRAPH_MAX_PAGES, label: 'chat subscribedSkus' },
  )
}
