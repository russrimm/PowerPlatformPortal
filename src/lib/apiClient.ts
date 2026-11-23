/**
 * Centralized API client using SWR for data fetching, caching, and revalidation
 * 
 * Features:
 * - Automatic request deduplication
 * - Smart caching with configurable TTL
 * - Background revalidation
 * - Error retry with exponential backoff
 * - TypeScript support
 */

import { useCallback, useState } from 'react'
import useSWR, { SWRConfiguration, mutate } from 'swr'
import { forceSignout } from '@/lib/authClient'
import { onErrorRetryWithBackoff, parseRetryAfterMs, shouldRetryApiError } from '@/lib/apiRetryPolicy'

/**
 * Default SWR configuration
 */
const defaultConfig: SWRConfiguration = {
  revalidateOnFocus: false, // Don't revalidate when window regains focus (reduces API calls)
  revalidateOnReconnect: true, // Revalidate when internet connection is restored
  dedupingInterval: 5000, // Dedupe requests within 5 seconds
  errorRetryCount: 3, // Retry failed requests 3 times
  errorRetryInterval: 5000, // Wait 5 seconds between retries (bounded exponential backoff below)
  // Don't retry requests that cannot succeed unmodified (400/401/403/404/409/422,
  // or noRetry/consentRequired/notConfigured); do retry transient failures
  // (network errors, 408, 429, 5xx), honoring Retry-After when present.
  shouldRetryOnError: shouldRetryApiError,
  onErrorRetry: onErrorRetryWithBackoff,
  revalidateIfStale: true,
  // Keep data for 5 minutes after component unmount
  keepPreviousData: true,
}

/**
 * Track if we're currently refreshing the session to prevent multiple refresh attempts
 */
let isRefreshing = false
let refreshPromise: Promise<boolean> | null = null

/**
 * Track if we've already redirected to prevent multiple signout redirects
 * This is global state that persists across all API calls
 */
let hasRedirectedToSignout = false

/**
 * Reset the redirect flag (called when authentication is successful)
 */
export function resetAuthRedirectFlag() {
  hasRedirectedToSignout = false
  isRefreshing = false
}

/**
 * Attempt to refresh the session token silently
 * @returns true if refresh succeeded, false otherwise
 */
async function attemptTokenRefresh(): Promise<boolean> {
  if (typeof window === 'undefined') return false
  
  // If already refreshing, wait for that to complete
  if (isRefreshing && refreshPromise) {
    return refreshPromise
  }
  
  isRefreshing = true
  refreshPromise = (async () => {
    try {
      // Trigger NextAuth session refresh by calling the session endpoint
      const response = await fetch('/api/auth/session', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store', // Don't use cached session
      })
      
      if (response.ok) {
        const session = await response.json()
        // If we got a valid session back with a user, tokens should be available
        const hasSession = !!session?.user
        if (hasSession) {
          // Reset redirect flag on successful auth
          hasRedirectedToSignout = false
        }
        return hasSession
      }
      return false
    } catch (error) {
      console.error('[Token Refresh] Failed:', error)
      return false
    } finally {
      isRefreshing = false
      refreshPromise = null
    }
  })()
  
  return refreshPromise
}

/**
 * Generic fetcher function that handles responses and errors
 * Automatically attempts token refresh on 401 errors before redirecting to sign in.
 *
 * Exported so that components using `useSWR` directly (rather than `useApiData`)
 * can opt into the shared 401-recovery flow — e.g.
 *   import { fetcher } from '@/lib/apiClient'
 *   useSWR<MyType>('/api/foo', fetcher)
 *
 * This is required for deep-link UX: when a user opens a bookmarked page with
 * an expired session, the fetcher triggers force-signout → OAuth → callbackUrl
 * back to the original page. Local `fetch().then(r => r.json())` fetchers
 * bypass this and leave the user stuck on an error card.
 */
export async function fetcher<T>(url: string, init?: RequestInit, retryCount = 0): Promise<T> {
  let response: Response
  try {
    response = await fetch(url, init)
  } catch (err) {
    const error = new Error('Network request failed') as Error & {
      status: number
      info: string
      url: string
    }
    error.status = 0
    error.info = err instanceof Error ? err.message : String(err)
    error.url = url
    throw error
  }
  
  if (!response.ok) {
    // Parse error body first to check for special flags
    let errorBody: any
    try {
      const text = await response.text()
      errorBody = text ? JSON.parse(text) : {}
    } catch {
      errorBody = {}
    }

    // Check for 401 Unauthorized
    if (response.status === 401) {
      if (errorBody.interactionRequired === true) {
        throw Object.assign(new Error('Interactive resource authentication required'), {
          status: 401,
          noRetry: true,
          interactionRequired: true,
          details: typeof errorBody.details === 'string' ? errorBody.details : undefined,
        })
      }
      // If this is an admin consent requirement, don't try token refresh.
      if (errorBody.consentRequired) {
        // Prefer `details` — `error` is the machine-readable code
        // (`reauth_required`), which is meaningless to a user.
        const error = new Error(errorBody.details || errorBody.error || 'Admin consent required') as Error & {
          status: number
          noRetry: boolean
          consentRequired: boolean
          details?: string
          requiredScopes?: string[]
        }
        error.status = 403
        error.noRetry = true
        error.consentRequired = true
        error.details = errorBody.details
        // Some consent-required responses (e.g. incremental delegated
        // consent for a resource the app registration never pre-declares,
        // like Purview/Compliance Manager) include the scope the client
        // should re-request via signIn(..., { scope }) rather than an
        // admin-only app registration grant.
        if (Array.isArray(errorBody.requiredScopes)) {
          error.requiredScopes = errorBody.requiredScopes
        }
        throw error
      }

      if (errorBody.requiresDevOpsAuth) {
        const error = new Error(errorBody.error || errorBody.details || 'Azure DevOps sign-in required') as Error & {
          status: number
          noRetry: boolean
          requiresDevOpsAuth: boolean
          details?: string
          provider?: string
        }
        error.status = 401
        error.noRetry = true
        error.requiresDevOpsAuth = true
        error.details = errorBody.details
        error.provider = errorBody.provider
        throw error
      }

      // If this is a device auth requirement (Power Platform Licensing API), don't try session refresh
      if (errorBody.requiresDeviceAuth) {
        const error = new Error('Device authentication required') as Error & {
          status: number
          requiresDeviceAuth: boolean
          details?: string
        }
        error.status = 401
        error.requiresDeviceAuth = true
        error.details = errorBody.details || errorBody.error
        throw error
      }

      // If API response indicates tokens are lost and re-auth is required
      if (errorBody.requiresReauth) {
        console.warn('[API Client] API indicates tokens lost (requiresReauth), clearing session and redirecting to sign-in')

        // Only redirect once globally
        if (typeof window !== 'undefined' && !hasRedirectedToSignout) {
          const isInAuthFlow = window.location.pathname.startsWith('/api/auth/')
          if (!isInAuthFlow) {
            hasRedirectedToSignout = true
            const callbackUrl = window.location.pathname + window.location.search
            // Use force-signout (POST) to clear the stale session cookie before starting a fresh OAuth flow.
            // Redirecting directly to /api/auth/signin bounces back to the home page (pages.signIn='/')
            // with the invalid cookie still present, causing an infinite redirect loop.
            void forceSignout({ callbackUrl })
          }
        }

        // Throw a special error that SWR won't retry
        const error = new Error('Re-authentication required') as Error & {
          status: number
          noRetry: boolean
          requiresReauth: boolean
        }
        error.status = 401
        error.noRetry = true
        error.requiresReauth = true
        throw error
      }

      // Otherwise, attempt token refresh for main session (first retry only)
      if (retryCount === 0) {
        console.warn('[API Client] 401 error on', url, '- attempting token refresh')
        const refreshed = await attemptTokenRefresh()
        
        if (refreshed) {
          // Token refreshed successfully, retry the original request
          return fetcher<T>(url, init, retryCount + 1)
        }
        
        // Refresh failed - session is invalid or tokens are missing
        // Use force-signout to clear cookies before re-authentication
        console.warn('[API Client] Token refresh failed, redirecting to sign-in')

        // Only redirect once globally, even if multiple API calls fail
        if (typeof window !== 'undefined' && !hasRedirectedToSignout) {
          // Prevent redirect loop - only redirect if we're not already in auth flow
          const isInAuthFlow = window.location.pathname.startsWith('/api/auth/')
          if (!isInAuthFlow) {
            hasRedirectedToSignout = true
            const callbackUrl = window.location.pathname + window.location.search
            // Use force-signout (POST) to clear the stale session cookie before starting a fresh OAuth flow.
            // Redirecting directly to /api/auth/signin bounces back to the home page (pages.signIn='/')
            // with the invalid cookie still present, causing an infinite redirect loop.
            void forceSignout({ callbackUrl })
          }
        }
        
        // Throw a special error that SWR won't retry
        const error = new Error('Authentication required') as Error & {
          status: number
          noRetry: boolean
        }
        error.status = 401
        error.noRetry = true
        throw error
      }
    }
    
    const error = new Error('API request failed') as Error & {
      status: number
      info: string
      details?: string
      consentRequired?: boolean
      notConfigured?: boolean
      noRetry?: boolean
      retryAfterMs?: number
    }
    // Attach response details for error handling
    error.status = response.status
    error.info = typeof errorBody === 'string' ? errorBody : JSON.stringify(errorBody)
    // Honor Retry-After on throttled/unavailable responses so retries back off
    // to the interval the upstream provider actually asked for.
    if (response.status === 429 || response.status === 503) {
      const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'))
      if (retryAfterMs !== undefined) error.retryAfterMs = retryAfterMs
    }
    // Extract a human-readable detail: prefer .details, then .message, then .error (string only)
    error.details = typeof errorBody === 'object'
      ? (errorBody.details || errorBody.message || (typeof errorBody.error === 'string' ? errorBody.error : undefined))
      : errorBody
    error.consentRequired = !!errorBody?.consentRequired
    // A missing upstream configuration is not a failure the user can retry away,
    // so surface it as its own flag and let the page render a neutral empty state.
    error.notConfigured = !!errorBody?.notConfigured
    if (error.notConfigured) error.noRetry = true
    ;(error as Error & { requiresDevOpsAuth?: boolean; provider?: string }).requiresDevOpsAuth = !!errorBody?.requiresDevOpsAuth
    ;(error as Error & { requiresDevOpsAuth?: boolean; provider?: string }).provider = errorBody?.provider
    if (error.consentRequired) {
      error.noRetry = true
      error.status = 403
      error.message = errorBody.details || errorBody.error || 'Admin consent required'
    }
    throw error
  }
  
  if (response.status === 204) {
    return {} as T
  }

  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('application/json')) {
    return response.json()
  }

  const text = await response.text()
  return ({ raw: text } as unknown) as T
}

/**
 * Hook for GET requests with automatic caching
 * 
 * @param endpoint - API endpoint (e.g., '/api/users')
 * @param config - Optional SWR configuration overrides
 * @returns { data, error, isLoading, isValidating, mutate }
 * 
 * @example
 * const { data, error, isLoading } = useApiData<User[]>('/api/users')
 * if (isLoading) return <LoadingSpinner />
 * if (error) return <ErrorMessage error={error} />
 * return <UserList users={data} />
 */
export function useApiData<T>(
  endpoint: string | null,
  config?: SWRConfiguration
) {
  const { data, error, isLoading, isValidating, mutate: mutateFn } = useSWR<T>(
    endpoint, // Key - null disables the request
    config?.fetcher ?? fetcher,
    { ...defaultConfig, ...config }
  )

  return {
    data,
    error,
    isLoading,
    isValidating, // True when revalidating in background
    mutate: mutateFn, // Manually revalidate or update cache
  }
}

/**
 * Hook for POST/PUT/DELETE requests with optimistic updates
 * 
 * @example
 * const { execute, isLoading, error, data } = useApiMutation('/api/users', 'POST')
 * 
 * const handleCreate = async () => {
 *   const result = await execute({ name: 'John Doe' })
 *   if (result) {
 *     // Success!
 *   }
 * }
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function useApiMutation<TData = any, TResponse = any>(
  endpoint: string,
  method: 'POST' | 'PUT' | 'DELETE' | 'PATCH' = 'POST'
) {
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<Error | null>(null)
  const [data, setData] = useState<TResponse | null>(null)

  const execute = useCallback(
    async (body?: TData, optimisticData?: TResponse): Promise<TResponse | null> => {
      setIsLoading(true)
      setError(null)

      try {
        // Optimistic update if provided
        if (optimisticData) {
          mutate(endpoint, optimisticData, false)
        }

        const response = await fetch(endpoint, {
          method,
          headers: {
            'Content-Type': 'application/json',
          },
          body: body ? JSON.stringify(body) : undefined,
        })

        if (!response.ok) {
          const errorText = await response.text()
          throw new Error(errorText || `Request failed with status ${response.status}`)
        }

        const result = await response.json()
        setData(result)

        // Revalidate any cached data for this endpoint
        mutate(endpoint)

        return result
      } catch (err) {
        const error = err instanceof Error ? err : new Error('Unknown error')
        setError(error)
        
        // Revert optimistic update on error
        if (optimisticData) {
          mutate(endpoint)
        }
        
        return null
      } finally {
        setIsLoading(false)
      }
    },
    [endpoint, method]
  )

  return { execute, isLoading, error, data }
}

/**
 * Hook for paginated API requests
 * 
 * @example
 * const { data, error, isLoading, page, setPage, hasMore } = usePaginatedApi<User[]>(
 *   '/api/users',
 *   { pageSize: 50 }
 * )
 */
export function usePaginatedApi<T>(
  baseEndpoint: string,
  options: {
    pageSize?: number
    initialPage?: number
  } = {}
) {
  const { pageSize = 50, initialPage = 1 } = options
  const [page, setPage] = useState(initialPage)

  const endpoint = `${baseEndpoint}${baseEndpoint.includes('?') ? '&' : '?'}$top=${pageSize}&$skip=${(page - 1) * pageSize}`
  
  const { data, error, isLoading, isValidating, mutate: mutateFn } = useApiData<{
    value: T[]
    '@odata.count'?: number
    '@odata.nextLink'?: string
  }>(endpoint)

  const hasMore = data?.['@odata.nextLink'] !== undefined

  return {
    data: data?.value,
    error,
    isLoading,
    isValidating,
    page,
    setPage,
    hasMore,
    totalCount: data?.['@odata.count'],
    mutate: mutateFn,
  }
}

/**
 * Manually invalidate cache for an endpoint
 * 
 * @example
 * await invalidateCache('/api/users') // Refetch users
 * await invalidateCache('/api/users/123') // Refetch specific user
 */
export async function invalidateCache(endpoint: string) {
  return mutate(endpoint)
}

/**
 * Update cache without revalidating
 * 
 * @example
 * updateCache('/api/users/123', { ...user, name: 'Updated Name' })
 */
export function updateCache<T>(endpoint: string, data: T | ((current: T | undefined) => T | undefined)) {
  return mutate(endpoint, data as T, false)
}

/**
 * Clear all SWR cache
 */
export function clearAllCache() {
  return mutate(() => true, undefined, { revalidate: false })
}

/**
 * Prefetch data for faster navigation
 * 
 * @example
 * <Link href="/users" onMouseEnter={() => prefetchData('/api/users')}>
 *   Users
 * </Link>
 */
export async function prefetchData<T>(endpoint: string): Promise<T | undefined> {
  try {
    const data = await fetcher<T>(endpoint)
    mutate(endpoint, data, false)
    return data
  } catch (err) {
    console.error('Prefetch failed:', err)
    return undefined
  }
}

const apiClientExports = {
  useApiData,
  useApiMutation,
  usePaginatedApi,
  invalidateCache,
  updateCache,
  clearAllCache,
  prefetchData,
}

export default apiClientExports
