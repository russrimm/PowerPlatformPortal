import { getCsrfCookieCandidates } from '@/lib/authCookies'

/**
 * Read the NextAuth CSRF token from its cookie for use as the `x-csrf-token`
 * header on mutating client requests. Falls back to `/api/auth/csrf` when the
 * cookie isn't readable (e.g. it hasn't been set yet in this browser session).
 *
 * Shared by environment settings and role assignments so client components
 * do not need to re-implement cookie parsing.
 */
export async function getClientCsrfToken(): Promise<string | null> {
  if (typeof document !== 'undefined') {
    for (const name of getCsrfCookieCandidates()) {
      const cookie = document.cookie.split('; ').find((entry) => entry.startsWith(`${name}=`))
      if (cookie) {
        const value = decodeURIComponent(cookie.split('=')[1] ?? '')
        const token = value.split('|')[0] || null
        if (token) return token
      }
    }
  }

  try {
    const response = await fetch('/api/auth/csrf')
    if (!response.ok) return null
    const data = (await response.json()) as { csrfToken?: string }
    return data.csrfToken || null
  } catch {
    return null
  }
}
