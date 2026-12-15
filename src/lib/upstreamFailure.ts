import { logger } from '@/lib/logger'

/**
 * Server-side record of a failed upstream HTTP call whose body must never reach the browser.
 *
 * Graph, ARM, Dataverse, Power Platform and Fabric error bodies carry request IDs, tenant and
 * resource identifiers, endpoint URLs, and principal names. A route answers the client with its
 * own static message and calls this to leave operators a correlation trail: the upstream status,
 * the documented error code (only when it is a plain identifier), and the upstream request ID
 * from the response headers. The body text itself is parsed for the code and then dropped.
 */
const SAFE_CODE_RE = /^[A-Za-z0-9._:-]{1,100}$/
const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9-]{8,64}$/
const REQUEST_ID_HEADERS = ['x-ms-request-id', 'request-id', 'x-ms-correlation-request-id', 'x-ms-activity-id']

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** Documented error code from an upstream error body, or `undefined` when absent or not a plain identifier. */
export function upstreamErrorCode(body: unknown): string | undefined {
  const record = asRecord(body)
  if (!record) return undefined
  const nested = asRecord(record.error)
  const candidates = [nested?.code, record.errorCode, record.code, typeof record.error === 'string' ? record.error : undefined]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && SAFE_CODE_RE.test(candidate)) return candidate
  }
  return undefined
}

function parseBody(body: string | object | undefined): unknown {
  if (typeof body !== 'string') return body
  if (!body) return undefined
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

function upstreamRequestId(headers: Headers | undefined): string | undefined {
  if (!headers) return undefined
  for (const name of REQUEST_ID_HEADERS) {
    const value = headers.get(name)
    if (value && SAFE_REQUEST_ID_RE.test(value)) return value
  }
  return undefined
}

/**
 * Log an upstream failure without its body. `body` (raw text or an already parsed object) is only
 * read for the error code and is never logged or returned.
 */
export function logUpstreamFailure(
  logPrefix: string,
  upstream: { status: number; headers?: Headers },
  body?: string | object,
): void {
  const upstreamCode = upstreamErrorCode(parseBody(body))
  const requestId = upstreamRequestId(upstream.headers)
  logger.warn(`[${logPrefix}] upstream request failed`, {
    upstreamStatus: upstream.status,
    ...(upstreamCode ? { upstreamCode } : {}),
    ...(requestId ? { upstreamRequestId: requestId } : {}),
  })
}
