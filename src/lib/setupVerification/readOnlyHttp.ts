/**
 * The only way Setup verification talks to Microsoft services.
 *
 * Every request is checked against a fixed allowlist of host, method, path and
 * query before it is sent: GET for reads, plus exactly one documented read-only
 * POST (a Resource Query with a top-1 clause). Anything else throws before a
 * byte leaves the process, so a probe cannot call a mutating endpoint even by
 * mistake. Redirects are never followed, so a bearer token cannot be forwarded
 * to another host, and a response body is read only up to a small bound.
 */

import { isValidDataverseUrl } from '@/lib/validators'

export interface ReadOnlyRequest {
  method: 'GET' | 'POST'
  url: string
  token: string
  /** Only for the allowlisted Resource Query. */
  body?: unknown
  /** Read and parse the JSON body. Otherwise only the status is used and the body is discarded. */
  readBody?: boolean
  /** Upper bound for a body that is read. */
  maxBytes?: number
}

export interface ReadOnlyResponse {
  status: number
  /** Parsed body, or null when it was not requested, too large or not JSON. */
  json: unknown
  truncated: boolean
  /** True when a requested body could not be parsed as JSON. */
  invalid: boolean
}

export type ReadOnlyHttp = (request: ReadOnlyRequest, signal: AbortSignal) => Promise<ReadOnlyResponse>

export class ReadOnlyViolation extends Error {
  constructor() {
    super('The request is not an allowed read-only call.')
    this.name = 'ReadOnlyViolation'
  }
}

export const DEFAULT_MAX_BYTES = 1024 * 1024

interface Rule {
  method: 'GET' | 'POST'
  host: string | ((url: URL) => boolean)
  path: RegExp
  search: RegExp
}

const ENVIRONMENT_ID = '[A-Za-z0-9-]{1,64}'
const isDataverseHost = (url: URL) => isValidDataverseUrl(url.origin)

const RULES: readonly Rule[] = [
  { method: 'GET', host: 'graph.microsoft.com', path: /^\/v1\.0\/me$/, search: /^\?\$select=id$/ },
  {
    method: 'GET', host: 'api.bap.microsoft.com',
    path: /^\/providers\/Microsoft\.BusinessAppPlatform\/scopes\/admin\/environments$/,
    search: /^\?api-version=[0-9a-z-]+(?:&\$expand=properties\.linkedEnvironmentMetadata)?$/,
  },
  {
    method: 'POST', host: 'api.powerplatform.com',
    path: /^\/resourcequery\/resources\/query$/, search: /^\?api-version=[0-9a-z-]+$/,
  },
  {
    method: 'GET', host: 'api.flow.microsoft.com',
    path: new RegExp(`^/providers/Microsoft\\.ProcessSimple/environments/${ENVIRONMENT_ID}/flows$`),
    search: /^\?api-version=[0-9a-z-]+&\$top=1$/,
  },
  { method: 'GET', host: 'management.azure.com', path: /^\/subscriptions$/, search: /^\?api-version=[0-9-]+$/ },
  { method: 'GET', host: isDataverseHost, path: /^\/api\/data\/v9\.2\/WhoAmI$/, search: /^$/ },
]

const MAX_BODY_CHARS = 2048
const ALLOWED_QUERY_CLAUSES = new Set(['project', 'take'])

/** A Resource Query body that can only project and take a handful of rows. */
export function isReadOnlyQueryBody(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false
  const query = body as { TableName?: unknown; Clauses?: unknown; Options?: unknown }
  if (query.TableName !== 'PowerPlatformResources' || !Array.isArray(query.Clauses)) return false
  if (query.Clauses.length === 0 || query.Clauses.length > 3) return false
  if (JSON.stringify(body).length > MAX_BODY_CHARS) return false
  return query.Clauses.every(clause => {
    if (!clause || typeof clause !== 'object') return false
    const entry = clause as { $type?: unknown; TakeCount?: unknown }
    if (typeof entry.$type !== 'string' || !ALLOWED_QUERY_CLAUSES.has(entry.$type)) return false
    return entry.$type !== 'take' || (typeof entry.TakeCount === 'number' && entry.TakeCount >= 1 && entry.TakeCount <= 5)
  })
}

/** Throws {@link ReadOnlyViolation} unless the request is on the allowlist. Returns the parsed URL. */
export function assertReadOnlyRequest(request: Pick<ReadOnlyRequest, 'method' | 'url' | 'body'>): URL {
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    throw new ReadOnlyViolation()
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) throw new ReadOnlyViolation()

  const rule = RULES.find(candidate =>
    candidate.method === request.method &&
    (typeof candidate.host === 'string' ? url.hostname === candidate.host : candidate.host(url)) &&
    candidate.path.test(url.pathname) &&
    candidate.search.test(url.search),
  )
  if (!rule) throw new ReadOnlyViolation()
  if (request.method === 'POST' ? !isReadOnlyQueryBody(request.body) : request.body !== undefined) throw new ReadOnlyViolation()
  return url
}

async function readBounded(response: Response, maxBytes: number): Promise<{ text: string | null; truncated: boolean }> {
  const reader = response.body?.getReader()
  if (!reader) return { text: '', truncated: false }
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      return { text: null, truncated: true }
    }
    chunks.push(value)
  }
  return { text: Buffer.concat(chunks).toString('utf8'), truncated: false }
}

/** The real client. `fetchImpl` is injectable so tests can observe every request. */
export function createReadOnlyHttp(fetchImpl: typeof fetch = fetch): ReadOnlyHttp {
  return async (request, signal) => {
    const url = assertReadOnlyRequest(request)
    const response = await fetchImpl(url, {
      method: request.method,
      signal,
      cache: 'no-store',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${request.token}`,
        Accept: 'application/json',
        ...(request.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
    })
    const wantsBody = request.readBody === true && response.ok
    if (!wantsBody) {
      await response.body?.cancel()
      return { status: response.status, json: null, truncated: false, invalid: false }
    }
    const { text, truncated } = await readBounded(response, request.maxBytes ?? DEFAULT_MAX_BYTES)
    if (text === null) return { status: response.status, json: null, truncated, invalid: false }
    try {
      return { status: response.status, json: JSON.parse(text) as unknown, truncated: false, invalid: false }
    } catch {
      return { status: response.status, json: null, truncated: false, invalid: true }
    }
  }
}
