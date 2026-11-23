'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { fetcher } from '@/lib/apiClient'
import { describeClientApiError, type ClientApiError, type ClientErrorKind } from '@/lib/clientApiError'

export interface CollectionEnvelope<T> {
  value: T[]
  count: number
  /** `false` when the server stopped at its page cap and more data exists. */
  complete?: boolean
  retrievedAt?: string
}

/**
 * Backward-compatible aliases: the error mapping used to live only here, so
 * `CollectionErrorKind`/`CollectionError` are kept as the names existing
 * consumers import. The canonical logic now lives in `@/lib/clientApiError`
 * and is shared with call sites that use a raw `fetch()`.
 */
export type CollectionErrorKind = ClientErrorKind
export type CollectionError = ClientApiError

export interface CollectionState<E> {
  data: E | null
  error: CollectionError | null
  /** True while the first load for the current URL is in flight. */
  loading: boolean
  /** True while a user-requested refresh is in flight; previous data stays visible. */
  refreshing: boolean
  /** True when `data` is the last good result and a later refresh failed (`error` is set). */
  stale: boolean
  refresh: () => Promise<void>
}

interface FetchError {
  status?: number
  details?: string
  message?: string
  info?: string
  consentRequired?: boolean
  requiresDeviceAuth?: boolean
  requiresDevOpsAuth?: boolean
}

function collectionFallbackMessage(kind: CollectionErrorKind, subject: string): string | null {
  switch (kind) {
    case 'consent':
      return `An administrator must grant consent before ${subject} can be loaded.`
    case 'forbidden':
      return `Access was denied while loading ${subject}. Check your role and the app's permissions.`
    case 'failed':
      return `Unable to load ${subject}. Try again.`
    default:
      return null
  }
}

function collectionUnreachableMessage(subject: string): string {
  return `${subject.length ? subject.charAt(0).toUpperCase() + subject.slice(1) : subject} could not be reached. Check your connection and try again.`
}

/**
 * The shared fetcher already tried a silent token refresh before this error
 * reaches a consumer, so a bare 401 here (no `requiresDeviceAuth`/
 * `requiresDevOpsAuth` flag) is a genuine `reauth` case, not a transient
 * failure. Kept under the historical name for existing imports.
 */
export function describeCollectionError(error: unknown, subject: string): CollectionError {
  const described = describeClientApiError(error as FetchError, subject)
  const fallback = collectionFallbackMessage(described.kind, subject)
  if (!fallback) return described

  const modernFallback =
    described.kind === 'consent'
      ? `An administrator must grant consent for ${subject}.`
      : described.kind === 'forbidden'
        ? `You don't have permission for ${subject}. Check your role and the app's permissions.`
        : `Something went wrong with ${subject}. Try again.`

  // Keep collection-driven surfaces on their long-established copy unless the
  // route supplied a vetted, user-facing detail that should still pass
  // through unchanged. This preserves truthful-state expectations on existing
  // collection cards while still sharing the new auth-kind detection and
  // sanitization from `clientApiError.ts`.
  if (
    described.message === modernFallback ||
    (described.kind === 'failed' && described.message === collectionUnreachableMessage(subject))
  ) {
    return { ...described, message: fallback }
  }

  return described
}

/**
 * Load a read-only collection from a portal BFF route.
 *
 * Results are bound to the exact URL that produced them: when the URL changes
 * (a new filter, subscription, or window), earlier data is cleared and any
 * response for the previous URL is ignored, so a slow request can never paint
 * over the current scope. The portal routes behind these views do not cache
 * responses, so Refresh re-reads the provider with the caller's current access.
 * A failed refresh keeps the last good data and reports the failure alongside
 * it, so consumers can label that data as stale rather than discard it.
 */
export function useCollection<E>(url: string | null, subject: string): CollectionState<E> {
  // Loading is derived: until a result for the current URL arrives, the view is
  // loading. Nothing is set synchronously when the URL changes.
  const [result, setResult] = useState<{ url: string; data: E | null; error: CollectionError | null } | null>(null)
  const [refreshingUrl, setRefreshingUrl] = useState<string | null>(null)
  const controllerRef = useRef<AbortController | null>(null)

  const run = useCallback(
    async (target: string, refresh: boolean) => {
      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller
      try {
        const data = await fetcher<E>(target, {
          signal: controller.signal,
          cache: 'no-store',
        })
        if (controller.signal.aborted) return
        setResult({ url: target, data, error: null })
      } catch (error) {
        if (controller.signal.aborted) return
        setResult((previous) => ({
          url: target,
          // A failed refresh keeps the last good data but reports the failure.
          data: refresh && previous?.url === target ? previous.data : null,
          error: describeCollectionError(error, subject),
        }))
      } finally {
        if (controllerRef.current === controller) controllerRef.current = null
        if (refresh) setRefreshingUrl((current) => (current === target ? null : current))
      }
    },
    [subject]
  )

  useEffect(() => {
    if (!url) return
    void run(url, false)
    return () => controllerRef.current?.abort()
  }, [url, run])

  const refresh = useCallback(async () => {
    if (!url) return
    setRefreshingUrl(url)
    await run(url, true)
  }, [url, run])

  const current = url !== null && result?.url === url
  return {
    data: current ? result.data : null,
    error: current ? result.error : null,
    loading: url !== null && !current,
    refreshing: url !== null && refreshingUrl === url,
    stale: current && result.data !== null && result.error !== null,
    refresh,
  }
}
