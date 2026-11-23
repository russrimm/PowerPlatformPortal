let isRefreshing = false
let refreshPromise: Promise<boolean> | null = null

/**
 * Attempt to refresh the session token silently.
 */
export async function attemptTokenRefresh(): Promise<boolean> {
  if (typeof window === 'undefined') return false

  if (isRefreshing && refreshPromise) {
    return refreshPromise
  }

  isRefreshing = true
  refreshPromise = (async () => {
    try {
      const response = await fetch('/api/auth/session', {
        method: 'GET',
        credentials: 'include',
      })

      if (response.ok) {
        const session = await response.json()
        return !!session?.user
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
 * Fetch with one automatic retry after a silent session refresh when a 401 is returned.
 */
export async function fetchWithRefresh(url: string, retryCount = 0): Promise<Response> {
  const response = await fetch(url)

  if (response.status === 401 && retryCount === 0) {
    const refreshed = await attemptTokenRefresh()
    if (refreshed) {
      return fetchWithRefresh(url, retryCount + 1)
    }
  }

  return response
}
