/**
 * Bounded cursor paging for browser code that walks a Portal 360 route.
 *
 * It holds no upstream URL and sends no token: each `fetchPage` call targets a
 * same-origin BFF route, which authenticates and validates the cursor itself.
 * Server code that follows an upstream `@odata.nextLink` must use
 * `@/lib/dataversePagination` or `@/lib/graphPagination` instead.
 */

export interface CursorPage<T, C> {
  items: T[]
  /** Cursor for the next page, or null when this was the last page. */
  next: C | null
}

export type CursorWalkStopReason = 'exhausted' | 'page_cap' | 'item_cap' | 'failed'

export interface CursorWalkResult<T> {
  items: T[]
  /** True when the walk stopped while more data was still available. */
  truncated: boolean
  stopReason: CursorWalkStopReason
}

export interface WalkCursorPagesOptions<T, C> {
  maxPages: number
  /** Stop once this many items are collected; the result is cut to this length. */
  maxItems?: number
  /** Return null to stop because the page could not be read. */
  fetchPage: (cursor: C | null, pageNumber: number) => Promise<CursorPage<T, C> | null>
}

export async function walkCursorPages<T, C>({
  maxPages,
  maxItems,
  fetchPage,
}: WalkCursorPagesOptions<T, C>): Promise<CursorWalkResult<T>> {
  const items: T[] = []
  let cursor: C | null = null

  for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
    const page = await fetchPage(cursor, pageNumber)
    if (!page) return { items, truncated: cursor !== null, stopReason: 'failed' }

    items.push(...page.items)
    cursor = page.next

    if (maxItems !== undefined && items.length >= maxItems) {
      const cut = items.length > maxItems
      if (cut || cursor !== null) {
        return {
          items: cut ? items.slice(0, maxItems) : items,
          truncated: true,
          stopReason: 'item_cap',
        }
      }
    }
    if (cursor === null) return { items, truncated: false, stopReason: 'exhausted' }
  }

  return { items, truncated: true, stopReason: 'page_cap' }
}
