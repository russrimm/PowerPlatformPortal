/**
 * Shared HTTP fetch with 429/5xx retry & backoff for Microsoft Graph and
 * other Microsoft REST APIs that use the standard `Retry-After` header.
 *
 * Use this instead of raw `fetch()` from any route handler that talks
 * directly to Graph so the app cooperates with Graph throttling rather than
 * bubbling the 429 straight to the client.
 *
 * References:
 *  - Microsoft Graph throttling: https://learn.microsoft.com/graph/throttling
 *  - Retry-After (RFC 7231): https://datatracker.ietf.org/doc/html/rfc7231#section-7.1.3
 */

import { recordCall } from '@/lib/diagnosticsStore'

export interface FetchWithRetryOptions {
  /** Maximum total attempts including the first. Default 5. */
  maxAttempts?: number
  /** Per-attempt timeout in ms. Default 30_000. */
  timeoutMs?: number
  /** Retry requests that exceed timeoutMs. Default false. */
  retryOnTimeout?: boolean
  /** Retry wait budget in ms. Longer Retry-After values return the response instead of retrying early. Default 60_000. */
  maxDelayMs?: number
  /**
   * Base delay (ms) used for exponential backoff when the server did not
   * supply a `Retry-After` header. Default 500.
   */
  baseDelayMs?: number
  /**
   * Additional status codes that should trigger a retry beyond the built-in
   * set (408, 429, 502, 503, 504).
   */
  additionalRetryStatuses?: number[]
  /** Short label recorded in retry log lines. Default 'graph'. */
  label?: string
  /**
   * Opt in to buffering a bounded response while timeout/cancellation are
   * still attached to the underlying fetch. Useful for small JSON APIs.
   */
  maxResponseBytes?: number
  /**
   * Record each attempt (full URL included) in the process-wide diagnostics
   * store. Set false when the URL carries caller- or tenant-specific values,
   * because that store is readable by any authenticated session. Default true.
   */
  recordDiagnostics?: boolean
}

const DEFAULT_RETRY_STATUSES = new Set([408, 429, 502, 503, 504])

export function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Parse a Retry-After header value that can be either seconds or an HTTP-date. */
export function parseRetryAfter(header: string | null): number | null {
  if (!header) return null
  const trimmed = header.trim()
  if (!trimmed) return null

  const asNumber = Number(trimmed)
  if (Number.isFinite(asNumber) && asNumber >= 0) {
    return Math.floor(asNumber * 1000)
  }

  const asDate = Date.parse(trimmed)
  if (Number.isFinite(asDate)) {
    return Math.max(0, asDate - Date.now())
  }
  return null
}

async function bufferResponse(response: Response, limit: number, controller: AbortController): Promise<Response> {
  if (!response.body) return response
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      length += next.value.byteLength
      if (length > limit) {
        controller.abort()
        throw new Error('Response exceeded the configured body size limit.')
      }
      chunks.push(next.value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new Response(bytes, {
    status: response.status, statusText: response.statusText, headers: response.headers,
  })
}

/**
 * fetch() wrapper that transparently retries throttled and transient
 * failures with Retry-After awareness and exponential backoff + jitter.
 *
 * Contract:
 *  - Returns the `Response` from the LAST attempt (body untouched). Callers
 *    check `response.ok` and read the body exactly as they would with raw
 *    fetch().
 *  - Throws for network-level failures and timeouts, same as raw fetch().
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options: FetchWithRetryOptions = {}
): Promise<Response> {
  const {
    maxAttempts = 5,
    timeoutMs = 30_000,
    retryOnTimeout = false,
    maxDelayMs = 60_000,
    baseDelayMs = 500,
    additionalRetryStatuses = [],
    label = 'graph',
    maxResponseBytes,
    recordDiagnostics = true,
  } = options
  const record: typeof recordCall = params => {
    if (recordDiagnostics) recordCall(params)
  }
  if (maxResponseBytes !== undefined && (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes <= 0)) {
    throw new Error('Response body limit must be a positive safe integer.')
  }

  const retryStatuses = new Set([...DEFAULT_RETRY_STATUSES, ...additionalRetryStatuses])
  const method = (init.method ?? 'GET').toUpperCase()

  let lastResponse: Response | null = null

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    init.signal?.throwIfAborted()
    const controller = new AbortController()
    const externalSignal = init.signal
    const onExternalAbort = externalSignal
      ? () => controller.abort(externalSignal.reason)
      : null
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort(externalSignal.reason)
      else externalSignal.addEventListener('abort', onExternalAbort!, { once: true })
    }
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

    const start = Date.now()
    let response: Response
    let retryAfterMs: number | null = null
    let retryAllowed = false
    try {
      response = await fetch(url, { ...init, signal: controller.signal })
      retryAfterMs = parseRetryAfter(response.headers.get('Retry-After'))
      retryAllowed = retryStatuses.has(response.status) && attempt < maxAttempts
        && (retryAfterMs === null || retryAfterMs <= maxDelayMs)
      if (maxResponseBytes !== undefined) {
        if (retryAllowed) {
          // A discarded transient response must not consume the returned-body
          // budget or stall retry scheduling while its error body streams.
          await response.body?.cancel()
        } else {
          response = await bufferResponse(response, maxResponseBytes, controller)
        }
      }
    } catch (err) {
      clearTimeout(timeoutId)
      if (externalSignal && onExternalAbort) {
        externalSignal.removeEventListener('abort', onExternalAbort)
      }
      record({
        url,
        method,
        status: null,
        durationMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      })
      if (err instanceof Error && err.name === 'AbortError' && !externalSignal?.aborted) {
        if (retryOnTimeout && attempt < maxAttempts) {
          const backoffMs = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs)
          const jitter = Math.floor(Math.random() * Math.min(250, backoffMs))
          const delay = Math.min(backoffMs + jitter, maxDelayMs)
          console.warn(
            `[${label}] timeout on ${method} ${url} — retrying in ${delay}ms (attempt ${attempt + 1}/${maxAttempts})`
          )
          await sleep(delay, externalSignal)
          continue
        }
        throw new Error(`Request timed out after ${timeoutMs}ms: ${url}`)
      }
      throw err
    }
    clearTimeout(timeoutId)
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener('abort', onExternalAbort)
    }

    record({ url, method, status: response.status, durationMs: Date.now() - start })
    lastResponse = response

    if (!retryAllowed) {
      return response
    }

    if (maxResponseBytes === undefined) {
      // The attempt timeout is already cleared, so draining a discarded error body
      // could hang forever. Cancel it without waiting; buffered callers cancelled above.
      response.body?.cancel().catch(() => undefined)
    }

    const backoffMs = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs)
    const jitter = Math.floor(Math.random() * Math.min(250, backoffMs))
    const delay = Math.min(
      retryAfterMs ?? backoffMs + jitter,
      maxDelayMs
    )

    console.warn(
      `[${label}] ${response.status} on ${method} ${url} — retrying in ${delay}ms (attempt ${attempt + 1}/${maxAttempts})`
    )
    await sleep(delay, init.signal)
  }

  // Unreachable, but keeps the type system happy.
  return lastResponse as Response
}

/** Convenience alias for calls specifically targeting Microsoft Graph. */
export function fetchGraphWithRetry(
  url: string,
  init: RequestInit = {},
  options: FetchWithRetryOptions = {}
): Promise<Response> {
  return fetchWithRetry(url, init, { label: 'graph', ...options })
}
