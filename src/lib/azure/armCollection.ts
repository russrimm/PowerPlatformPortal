import 'server-only'

import { armFetch } from '@/lib/armFetch'
import { armUpstreamError } from '@/lib/armUpstreamError'
import { collectGraphPages, type PagedCollection } from '@/lib/graphPagination'

export const ARM_ORIGIN = 'https://management.azure.com'

interface ArmPage<T> {
  value?: T[]
  nextLink?: string
}

export interface ArmCollectionOptions {
  /** Maximum pages to read, including the first. */
  maxPages?: number
  /** Stop requesting pages once this many items were read; see `CollectOptions.maxItems`. */
  maxItems?: number
  /** Abort a single page request after this many milliseconds. */
  pageTimeoutMs?: number
  /** Operation name recorded in the server-side error message. */
  operation: string
}

/**
 * ARM continuation links carry the caller's bearer token on the next request,
 * so a link that leaves the ARM origin must never be followed.
 */
export function isArmContinuationUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.hostname.toLowerCase() === 'management.azure.com' &&
      (url.port === '' || url.port === '443') &&
      url.username === '' &&
      url.password === ''
    )
  } catch {
    return false
  }
}

/**
 * Bounded page-follow for an ARM list operation called with a delegated token.
 *
 * A failed first page throws a client-safe `ArmUpstreamError`; a failed or
 * off-origin later page ends the walk with `complete: false`, so callers can
 * label a partial list instead of presenting it as the whole collection.
 */
export async function collectArmPages<T>(
  initialUrl: string,
  accessToken: string,
  options: ArmCollectionOptions
): Promise<PagedCollection<T>> {
  if (!isArmContinuationUrl(initialUrl)) {
    throw new Error(`Refusing to call a non-ARM URL for ${options.operation}`)
  }

  return collectGraphPages<T>(
    async (nextLink) => {
      if (nextLink && !isArmContinuationUrl(nextLink)) {
        throw new Error(`ARM ${options.operation} returned a continuation link outside management.azure.com`)
      }
      const response = await armFetch(nextLink ?? initialUrl, {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: 'no-store',
        ...(options.pageTimeoutMs ? { signal: AbortSignal.timeout(options.pageTimeoutMs) } : {}),
      })
      if (!response.ok) throw await armUpstreamError(response, options.operation)
      const page = (await response.json()) as ArmPage<T>
      return { value: page.value, '@odata.nextLink': page.nextLink || undefined }
    },
    { maxPages: options.maxPages, maxItems: options.maxItems, label: `arm ${options.operation}` }
  )
}
