/**
 * Shared retry predicate for SWR-based data fetching (`SWRProvider`,
 * `apiClient`). A single source of truth keeps retry behavior consistent
 * everywhere a component calls `useSWR`/`useApiData`, whether or not the
 * request goes through the shared `fetcher()` in `src/lib/apiClient.ts`.
 *
 * Requests that cannot succeed unmodified (bad input, auth/authorization
 * denial, not-found, conflict, unprocessable, or a route-flagged
 * `noRetry`/`consentRequired`/`notConfigured` condition) are never retried —
 * retrying them only burns provider quota and delays the real error from
 * reaching the user. Network failures, request timeouts (408), throttling
 * (429), and upstream 5xx are transient and are retried with bounded
 * exponential backoff, honoring `Retry-After` when the error carries one.
 */

import type { SWRConfiguration } from 'swr'

interface RetryableErrorShape {
  status?: number
  noRetry?: boolean
  consentRequired?: boolean
  notConfigured?: boolean
  retryAfterMs?: number
}

function asRetryableError(error: unknown): RetryableErrorShape | undefined {
  return error && typeof error === 'object' ? (error as RetryableErrorShape) : undefined
}

/**
 * Shared `shouldRetryOnError` predicate. Returns false for requests that
 * cannot succeed on retry (so they fail fast instead of wasting three more
 * round trips before the user sees the real error).
 */
export function shouldRetryApiError(error: unknown): boolean {
  const err = asRetryableError(error)
  // Genuine network/JS errors without a status (e.g. thrown before a
  // response was ever received): treat as transient and retry.
  if (!err) return true
  if (err.noRetry || err.consentRequired || err.notConfigured) return false

  const status = err.status
  if (typeof status !== 'number') return true
  // status 0 is how `fetcher()` flags a network failure (fetch() threw).
  if (status === 0 || status === 408 || status === 429 || status >= 500) return true
  // 400, 401, 403, 404, 409, 422, and any other unexpected 4xx: the request
  // itself cannot succeed unmodified, so don't retry.
  return false
}

/** Extracts a `Retry-After`-derived delay (ms) attached to an error, if any. */
export function getRetryAfterMs(error: unknown): number | undefined {
  const raw = asRetryableError(error)?.retryAfterMs
  return typeof raw === 'number' && raw > 0 ? raw : undefined
}

/**
 * Parses an HTTP `Retry-After` header value (either delay-seconds or an
 * HTTP-date) into a millisecond delay. Returns undefined when absent or
 * unparsable.
 */
export function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined
  const seconds = Number(headerValue)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
  const dateMs = Date.parse(headerValue)
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now()
    return delta > 0 ? delta : 0
  }
  return undefined
}

/**
 * SWR `onErrorRetry` override that honors a `Retry-After`-derived delay when
 * present, otherwise falls back to the same bounded exponential backoff SWR
 * uses by default. Still respects `config.errorRetryCount`.
 */
export const onErrorRetryWithBackoff: NonNullable<SWRConfiguration['onErrorRetry']> = (
  error,
  _key,
  config,
  revalidate,
  opts
) => {
  const maxRetryCount = config.errorRetryCount
  const currentRetryCount = opts.retryCount
  if (typeof maxRetryCount === 'number' && currentRetryCount > maxRetryCount) return

  const retryAfterMs = getRetryAfterMs(error)
  if (retryAfterMs !== undefined) {
    setTimeout(revalidate, retryAfterMs, opts)
    return
  }

  // Exponential backoff, mirroring SWR's own default `onErrorRetry` so
  // retries from many open tabs don't all land on the provider at once.
  const timeout =
    (~~((Math.random() + 0.5) * (1 << Math.min(currentRetryCount, 8)))) *
    (config.errorRetryInterval ?? 5000)
  setTimeout(revalidate, timeout, opts)
}
