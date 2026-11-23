/**
 * Default-deadline wrapper around `fetch` for server-side provider calls.
 *
 * A raw `fetch` with no signal can hold a route handler open indefinitely when
 * an upstream accepts the connection and never answers. This wrapper aborts
 * the request (including the body read, because the same signal stays attached
 * to the response) when `timeoutMs` elapses and throws {@link UpstreamTimeoutError}.
 * That error carries `status = 504`, so `toClientError` / `toClientErrorResponse`
 * return a safe 504 that only exposes the route's static fallback in production.
 *
 * It never retries. Use `fetchWithRetry` from `@/lib/graphFetch` when idempotent
 * reads should also honor Retry-After. A timed-out write has an unknown outcome:
 * check {@link UpstreamTimeoutError.outcomeUnknown} before offering a retry.
 *
 * A caller-provided `signal` is honored and its rejection is passed through
 * unchanged (an `AbortError`, not a timeout). Long-running exports and streams
 * must pass an explicit longer `timeoutMs` such as {@link LONG_UPSTREAM_TIMEOUT_MS}.
 */

export const DEFAULT_UPSTREAM_TIMEOUT_MS = 30_000
export const LONG_UPSTREAM_TIMEOUT_MS = 120_000

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export class UpstreamTimeoutError extends Error {
  readonly name = 'UpstreamTimeoutError'
  readonly status = 504
  readonly code = 'upstream_timeout'
  readonly timeoutMs: number
  readonly method: string
  /** True when the request could have changed state before it was aborted. */
  readonly outcomeUnknown: boolean

  constructor(params: { timeoutMs: number; method: string; host: string }) {
    super(`Upstream request timed out after ${params.timeoutMs}ms (${params.method} ${params.host})`)
    this.timeoutMs = params.timeoutMs
    this.method = params.method
    this.outcomeUnknown = !SAFE_METHODS.has(params.method)
  }
}

export function isUpstreamTimeoutError(error: unknown): error is UpstreamTimeoutError {
  return error instanceof UpstreamTimeoutError
}

export interface FetchWithTimeoutOptions {
  /** Deadline in ms for the whole exchange, including the body read. Default 30_000. */
  timeoutMs?: number
}

function describeHost(input: string | URL): string {
  try {
    return new URL(input).host
  } catch {
    return 'unknown-host'
  }
}

export async function fetchWithTimeout(
  input: string | URL,
  init: RequestInit = {},
  options: FetchWithTimeoutOptions = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('timeoutMs must be a positive finite number.')
  }

  const callerSignal = init.signal ?? undefined
  callerSignal?.throwIfAborted()

  const method = (init.method ?? 'GET').toUpperCase()
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new UpstreamTimeoutError({ timeoutMs, method, host: describeHost(input) }))
  }, timeoutMs)
  timer.unref?.()

  const onCallerAbort = () => controller.abort(callerSignal?.reason)
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
  const cleanup = () => {
    clearTimeout(timer)
    callerSignal?.removeEventListener('abort', onCallerAbort)
  }

  try {
    const response = await fetch(input, { ...init, signal: controller.signal })
    // With a body, the deadline and abort link stay armed until the caller finishes reading it.
    if (!response.body) cleanup()
    return response
  } catch (error) {
    cleanup()
    throw error
  }
}
