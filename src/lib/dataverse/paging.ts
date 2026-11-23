import 'server-only'

import { collectGraphPages } from '@/lib/graphPagination'

import { DataverseApiError, dvFetch } from './securityRoles'

const API_PATH = '/api/data/v9.2'

/** Formatted labels plus the target table of polymorphic lookups. */
export const DATAVERSE_ANNOTATIONS =
  'odata.include-annotations="OData.Community.Display.V1.FormattedValue,Microsoft.Dynamics.CRM.lookuplogicalname"'

export interface DataversePageResult<T> {
  items: T[]
  /** True when the page cap stopped the walk before the server ran out of rows. */
  truncated: boolean
}

/**
 * Convert an `@odata.nextLink` into a path relative to the Web API root, or
 * throw when it points anywhere other than the validated org. The delegated
 * token must never be forwarded to a host the caller did not select.
 */
export function toRelativeNextLink(instanceUrl: string, nextLink: unknown): string | null {
  if (nextLink === undefined || nextLink === null) return null
  if (typeof nextLink !== 'string') {
    throw new DataverseApiError('Dataverse returned an invalid continuation link', 502, null)
  }
  let next: URL
  let expected: URL
  try {
    next = new URL(nextLink)
    expected = new URL(instanceUrl)
  } catch {
    throw new DataverseApiError('Dataverse returned an invalid continuation link', 502, null)
  }
  if (
    next.protocol !== 'https:' ||
    next.origin !== expected.origin ||
    next.username ||
    next.password ||
    !next.pathname.startsWith(`${API_PATH}/`)
  ) {
    throw new DataverseApiError('Dataverse returned an unexpected continuation link', 502, null)
  }
  return `${next.pathname.slice(API_PATH.length)}${next.search}`
}

/**
 * Read a Dataverse collection through the shared bounded page walk, following
 * only same-origin continuation links. Reports truncation instead of silently
 * returning a subset.
 */
export async function readDataversePages<T>(
  instanceUrl: string,
  token: string,
  path: string,
  { maxPages = 10, pageSize = 500 }: { maxPages?: number; pageSize?: number } = {},
): Promise<DataversePageResult<T>> {
  const result = await collectGraphPages<T>(
    async (nextLink) => {
      const target = nextLink === undefined ? path : toRelativeNextLink(instanceUrl, nextLink)
      if (!target) return null
      const page = await dvFetch<{ value?: unknown; '@odata.nextLink'?: unknown }>(
        instanceUrl,
        token,
        target,
        { headers: { Prefer: `odata.maxpagesize=${pageSize},${DATAVERSE_ANNOTATIONS}` } },
      )
      if (page && page.value !== undefined && !Array.isArray(page.value)) {
        throw new DataverseApiError('Dataverse returned an unexpected collection shape', 502, null)
      }
      const next = page?.['@odata.nextLink']
      if (next !== undefined && typeof next !== 'string') {
        throw new DataverseApiError('Dataverse returned an invalid continuation link', 502, null)
      }
      return { value: (page?.value as T[] | undefined) ?? [], '@odata.nextLink': next }
    },
    { maxPages, label: 'dataverse-paging' },
  )
  return { items: result.items, truncated: !result.complete }
}

/** Read a string annotation such as a formatted value from a Dataverse row. */
export function annotation(row: Record<string, unknown>, property: string, name: string): string | null {
  const value = row[`${property}@${name}`]
  return typeof value === 'string' && value ? value : null
}

export const FORMATTED = 'OData.Community.Display.V1.FormattedValue'
export const LOOKUP_TABLE = 'Microsoft.Dynamics.CRM.lookuplogicalname'

export function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

export function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
