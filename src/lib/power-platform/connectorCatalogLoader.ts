/**
 * Loads the full Power Platform connector catalog for the signed-in user.
 *
 * The list endpoint is `GET api.powerapps.com/providers/Microsoft.PowerApps/scopes/admin/apis`, with
 * `.../apis?$filter=environment eq '~Default'` as the fallback for tenants where the admin scope answers
 * 404. Neither is documented on Microsoft Learn (the documented Connector Catalog API is per environment
 * and lists only `value`), so this walk does not assume a page size or a total. It follows a `nextLink` (or
 * `@odata.nextLink`) when the service sends one, and says plainly when it stopped before the service
 * said the list was finished. Whether the admin endpoint ever returns a continuation link could not be
 * verified without a live tenant.
 *
 * The walk reuses `walkODataPages`, which only follows continuation links that stay on the same origin and
 * under the same path prefix, so the delegated token is never sent to another host.
 */

import { gunzipSync, gzipSync } from 'node:zlib'

import {
  fetchODataJson,
  walkODataPages,
  type ODataPage,
  type ODataWalkResult,
} from '@/lib/dataversePagination'
import { logger } from '@/lib/logger'
import {
  shapeAndDedupe,
  type CatalogConnector,
  type CatalogPartialReason,
  type CatalogSource,
  type RawCatalogConnector,
} from '@/lib/power-platform/connectorCatalog'

export const POWERAPPS_BASE = 'https://api.powerapps.com'
const API_VERSION = '2016-11-01'
const PATH_PREFIX = '/providers/Microsoft.PowerApps/'

export interface CatalogLimits {
  /** Hard bound on pages read, including the first. */
  maxPages: number
  /** Hard bound on connectors read. The catalog is 1,600+ today, so this leaves room to grow. */
  maxItems: number
  /** Stop requesting more pages once this much time has passed since the walk began. */
  timeBudgetMs: number
  /** Per-attempt timeout for one page request. */
  pageTimeoutMs: number
  /** Retries after the first attempt for a 429 or 5xx page. */
  pageRetries: number
}

export const CATALOG_LIMITS: CatalogLimits = {
  maxPages: 60,
  maxItems: 5_000,
  timeBudgetMs: 50_000,
  pageTimeoutMs: 20_000,
  pageRetries: 1,
}

/** A non-success answer from the Power Apps catalog. The body is logged, never sent to the browser. */
export class CatalogUpstreamError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'CatalogUpstreamError'
    this.status = status
  }
}

export function catalogUrl(source: CatalogSource): string {
  const params = new URLSearchParams({
    'api-version': API_VERSION,
    showApisWithToS: 'true',
    hideDlpExemptApis: 'false',
  })
  if (source === 'default-environment') params.set('$filter', "environment eq '~Default'")
  const path = source === 'default-environment' ? 'providers/Microsoft.PowerApps/apis' : 'providers/Microsoft.PowerApps/scopes/admin/apis'
  return `${POWERAPPS_BASE}/${path}?${params}`
}

export interface CatalogSnapshot {
  connectors: CatalogConnector[]
  /** True only when the service reported no further pages. */
  complete: boolean
  partialReason?: CatalogPartialReason
  pagesFetched: number
  /** Rows received before duplicates were dropped. */
  received: number
  duplicatesRemoved: number
  source: CatalogSource
}

export interface LoadCatalogOptions {
  token: string
  limits?: Partial<CatalogLimits>
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

const REASON_BY_STOP: Partial<Record<ODataWalkResult<unknown>['stopReason'], CatalogPartialReason>> = {
  page_cap: 'page_cap',
  item_cap: 'item_cap',
  stopped: 'time_cap',
  invalid_next_link: 'link_rejected',
  error: 'page_failed',
}

async function walkSource(source: CatalogSource, options: LoadCatalogOptions, limits: CatalogLimits) {
  const now = options.now ?? Date.now
  const deadline = now() + limits.timeBudgetMs
  const headers = { Authorization: `Bearer ${options.token}`, Accept: 'application/json' }
  return walkODataPages<RawCatalogConnector>({
    initialUrl: catalogUrl(source),
    pathPrefix: PATH_PREFIX,
    maxPages: limits.maxPages,
    maxItems: limits.maxItems,
    onError: 'partial',
    label: 'connector-catalog',
    fetchPage: pageUrl =>
      fetchODataJson<ODataPage<RawCatalogConnector>>(pageUrl, {
        headers,
        timeoutMs: limits.pageTimeoutMs,
        retries: limits.pageRetries,
        fetchImpl: options.fetchImpl,
        sleep: options.sleep,
        errorFactory: (status, body) => {
          logger.warn(`[connector-catalog] ${source} page returned ${status}: ${body.slice(0, 200)}`)
          return new CatalogUpstreamError(status, `The Power Apps connector catalog answered ${status}.`)
        },
      }),
    onPage: () => (now() >= deadline ? 'stop' : undefined),
  })
}

function failureOf(walk: ODataWalkResult<RawCatalogConnector>): unknown {
  return walk.error ?? new Error('The connector catalog could not be read.')
}

/**
 * Walks the admin catalog and falls back to the default-environment list when the admin list fails on
 * its first page or is empty. A later-page failure or any cap returns what was read with
 * `complete: false` and a `partialReason`; a first-page failure on both lists throws.
 */
export async function loadConnectorCatalog(options: LoadCatalogOptions): Promise<CatalogSnapshot> {
  const limits = { ...CATALOG_LIMITS, ...options.limits }

  const primary = await walkSource('admin', options, limits)
  let chosen = { source: 'admin' as CatalogSource, walk: primary }

  if (primary.itemCount === 0) {
    const fallback = await walkSource('default-environment', options, limits)
    if (fallback.itemCount === 0 && fallback.stopReason === 'error') {
      // A 404 on the admin scope only means it is not enabled here, so the fallback's error is the useful one.
      const primaryError = primary.stopReason === 'error' ? primary.error : undefined
      const primaryIsNotFound = primaryError instanceof CatalogUpstreamError && primaryError.status === 404
      throw primaryError && !primaryIsNotFound ? primaryError : failureOf(fallback)
    }
    chosen = { source: 'default-environment', walk: fallback }
  }

  const { walk, source } = chosen
  const { connectors, duplicates } = shapeAndDedupe(walk.items)
  const partialReason = walk.complete ? undefined : REASON_BY_STOP[walk.stopReason]
  if (partialReason) {
    logger.warn(`[connector-catalog] Returning a partial catalog (${partialReason}) with ${connectors.length} connectors after ${walk.pagesFetched} page(s).`)
  }
  return {
    connectors,
    complete: walk.complete,
    ...(partialReason ? { partialReason } : {}),
    pagesFetched: walk.pagesFetched,
    received: walk.itemCount,
    duplicatesRemoved: duplicates,
    source,
  }
}

// The response cache refuses entries over 1 MB. A 1,600-connector catalog with descriptions and icon URLs
// is close to that size as JSON, so it is stored gzipped (about a sixth of the size).
export function encodeCatalogSnapshot(snapshot: CatalogSnapshot): string {
  return gzipSync(JSON.stringify(snapshot)).toString('base64')
}

export function decodeCatalogSnapshot(stored: unknown): CatalogSnapshot | null {
  if (typeof stored !== 'string' || !stored) return null
  try {
    const parsed = JSON.parse(gunzipSync(Buffer.from(stored, 'base64')).toString('utf8')) as Partial<CatalogSnapshot>
    if (!Array.isArray(parsed.connectors) || typeof parsed.complete !== 'boolean') return null
    return parsed as CatalogSnapshot
  } catch {
    return null
  }
}
