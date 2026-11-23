import 'server-only'

import { walkODataPages, type ODataPage } from '@/lib/dataversePagination'
import { DEFAULT_UPSTREAM_TIMEOUT_MS, fetchWithTimeout } from '@/lib/fetchWithTimeout'

import type { DataverseRow } from './solution-metadata'

/**
 * Bounded, delegated-token Dataverse Web API reads.
 *
 * The caller supplies a token acquired for the signed-in user. Every request has a
 * deadline, and continuation links are only followed when they address the same
 * collection on the same origin, so a hostile `@odata.nextLink` can never receive
 * the bearer token.
 */

const NOT_AN_ORG_MEMBER = '0x80072560'
const ORG_DISABLED = '0x8004a104'

export class DataverseReadError extends Error {
  readonly name = 'DataverseReadError'
  readonly status: number
  readonly code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

interface DataverseEnvelope {
  value?: DataverseRow[]
  '@odata.nextLink'?: string
  error?: { code?: string; message?: string }
}

export interface DataverseReadOptions {
  timeoutMs?: number
  /** Ask Dataverse for display labels next to option-set values. Default true. */
  formattedValues?: boolean
  /** Page size hint. Dataverse caps it at 5000. */
  maxPageSize?: number
}

export function dataverseHeaders(token: string, options: DataverseReadOptions = {}): Record<string, string> {
  const prefer: string[] = []
  if (options.formattedValues !== false) prefer.push('odata.include-annotations="OData.Community.Display.V1.FormattedValue"')
  if (options.maxPageSize) prefer.push(`odata.maxpagesize=${Math.min(Math.max(1, Math.floor(options.maxPageSize)), 5000)}`)
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'OData-MaxVersion': '4.0',
    'OData-Version': '4.0',
    ...(prefer.length ? { Prefer: prefer.join(',') } : {}),
  }
}

/** Build `<org>/api/data/v9.2/<resource>?<query>` with every query value percent-encoded. */
export function buildDataverseUrl(
  instanceUrl: string,
  resource: string,
  query: Record<string, string | undefined> = {},
): string {
  const parts = Object.entries(query)
    .filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
  return `${instanceUrl.replace(/\/+$/, '')}/api/data/v9.2/${resource}${parts.length ? `?${parts.join('&')}` : ''}`
}

async function readEnvelope<T>(response: Response): Promise<T> {
  const text = await response.text()
  let json: DataverseEnvelope
  try {
    json = text ? (JSON.parse(text) as DataverseEnvelope) : {}
  } catch {
    json = {}
  }
  if (!response.ok) {
    const code = json.error?.code
    let status = response.status
    if (code === NOT_AN_ORG_MEMBER) status = 403
    else if (code === ORG_DISABLED) status = 503
    throw new DataverseReadError(json.error?.message || `Dataverse returned HTTP ${response.status}`, status, code)
  }
  return json as T
}

/** GET one Dataverse resource (a row, a function result, or one page of rows). */
export async function dataverseGet<T = DataverseEnvelope>(
  url: string,
  token: string,
  options: DataverseReadOptions = {},
): Promise<T> {
  const response = await fetchWithTimeout(
    url,
    { headers: dataverseHeaders(token, options) },
    { timeoutMs: options.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS },
  )
  return readEnvelope<T>(response)
}

export interface PagedRows<T> {
  rows: T[]
  /** True when the page cap stopped the walk before Dataverse ran out of rows. */
  truncated: boolean
}

/**
 * GET a collection and follow `@odata.nextLink` up to `maxPages`. The result says
 * whether it is complete; callers must surface `truncated` rather than present
 * a first page as the whole inventory.
 */
export async function dataverseGetAllPages<T extends DataverseRow = DataverseRow>(
  firstUrl: string,
  token: string,
  options: DataverseReadOptions & { maxPages?: number } = {},
): Promise<PagedRows<T>> {
  const walk = await walkODataPages<T>({
    initialUrl: firstUrl,
    // A continuation link must stay on this org and on the collection being read.
    pathPrefix: new URL(firstUrl).pathname,
    maxPages: options.maxPages ?? 20,
    label: 'dataverse-read',
    fetchPage: (url) => dataverseGet<ODataPage<T>>(url, token, options),
  })
  if (walk.stopReason === 'invalid_next_link') {
    throw new DataverseReadError('Dataverse returned an unexpected continuation link', 502)
  }
  return { rows: walk.items, truncated: walk.truncated }
}
