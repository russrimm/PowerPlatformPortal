import { forceSignout } from './authClient'
import { getCsrfCookieCandidates } from './authCookies'

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const EXEMPT_API_PREFIXES = ['/api/auth/', '/api/health/']
const AUTH_API_ROUTE_PREFIXES = ['/api/auth/']

function getCookieValue(name: string): string | null {
  if (typeof document === 'undefined') return null
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${escapedName}=([^;]*)`))
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

function extractToken(raw: string | null): string | null {
  if (!raw) return null
  const token = raw.split('|')[0]?.trim()
  return token || null
}

function getTokenFromCookie(): string | null {
  const candidates = getCsrfCookieCandidates()
  for (const name of candidates) {
    const token = extractToken(getCookieValue(name))
    if (token) return token
  }
  return null
}

let csrfTokenPromise: Promise<string | null> | null = null

async function getCsrfToken(): Promise<string | null> {
  const cookieToken = getTokenFromCookie()
  if (cookieToken) return cookieToken

  if (!csrfTokenPromise) {
    csrfTokenPromise = fetch('/api/auth/csrf', { credentials: 'same-origin' })
      .then(async (res) => {
        if (!res.ok) return null
        const data = (await res.json()) as { csrfToken?: string }
        return data.csrfToken?.trim() || null
      })
      .catch(() => null)
      .finally(() => {
        csrfTokenPromise = null
      })
  }

  return csrfTokenPromise
}

function isSameOriginApi(url: URL): boolean {
  if (url.origin !== window.location.origin) return false
  if (!url.pathname.startsWith('/api/')) return false
  return !EXEMPT_API_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))
}

function resolveUrl(input: RequestInfo | URL): URL | null {
  try {
    if (typeof input === 'string') {
      return new URL(input, window.location.origin)
    }

    if (input instanceof URL) {
      return input
    }

    if (typeof Request !== 'undefined' && input instanceof Request) {
      return new URL(input.url, window.location.origin)
    }

    return null
  } catch {
    return null
  }
}

function safeRelativeCallbackUrl(): string {
  try {
    // Build the callback URL from the current location but strip any existing
    // `callbackUrl` query parameter to prevent recursive nesting. Each sign-in
    // redirect encodes the current URL as `callbackUrl`; if that URL already
    // contains a `callbackUrl` param the next redirect double-encodes it,
    // producing exponentially growing URLs.
    const url = new URL(window.location.href)
    url.searchParams.delete('callbackUrl')
    const search = url.searchParams.toString()
    const value = url.pathname + (search ? `?${search}` : '')
    if (!value.startsWith('/') || value.startsWith('//') || value.includes('://')) {
      return '/'
    }
    return value
  } catch {
    return '/'
  }
}

function getMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase()
  if (typeof Request !== 'undefined' && input instanceof Request) return input.method.toUpperCase()
  return 'GET'
}

export function installCsrfFetchInterceptor() {
  if (typeof window === 'undefined') return

  type WindowWithCsrfFlag = Window & typeof globalThis & {
    __portalCsrfFetchPatched__?: boolean
    __portalAuthRedirecting__?: boolean
  }

  const globalWindow = window as WindowWithCsrfFlag
  if (globalWindow.__portalCsrfFetchPatched__) return

  const originalFetch = window.fetch.bind(window)

  async function shouldRedirectToSignin(response: Response, input: RequestInfo | URL): Promise<boolean> {
    if (response.status !== 401) return false

    const url = resolveUrl(input)
    if (!url || !isSameOriginApi(url)) return false

    if (AUTH_API_ROUTE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
      return false
    }

    const isInAuthFlow = AUTH_API_ROUTE_PREFIXES.some((prefix) => window.location.pathname.startsWith(prefix))
    if (isInAuthFlow) return false

    const contentType = response.headers.get('content-type') || ''
    if (contentType.includes('application/json')) {
      try {
        const body: unknown = await response.clone().json()
        const hasRequiresDeviceAuth =
          typeof body === 'object' &&
          body !== null &&
          'requiresDeviceAuth' in body &&
          (body as Record<string, unknown>).requiresDeviceAuth === true
        const hasConsentRequired =
          typeof body === 'object' &&
          body !== null &&
          'consentRequired' in body &&
          (body as Record<string, unknown>).consentRequired === true
        const hasRequiresDevOpsAuth =
          typeof body === 'object' &&
          body !== null &&
          'requiresDevOpsAuth' in body &&
          (body as Record<string, unknown>).requiresDevOpsAuth === true
        const hasInteractionRequired =
          typeof body === 'object' &&
          body !== null &&
          'interactionRequired' in body &&
          (body as Record<string, unknown>).interactionRequired === true

        if (hasRequiresDeviceAuth || hasConsentRequired || hasRequiresDevOpsAuth || hasInteractionRequired) {
          return false
        }
      } catch {
        // Ignore parse failures and treat as generic unauthorized
      }
    }

    return true
  }

  const callFetch = async (
    input: RequestInfo | URL,
    init: RequestInit | undefined,
    method: string,
  ): Promise<Response> => {
    try {
      return await originalFetch(input, init)
    } catch (err) {
      // Let aborts (component unmount, route change) propagate unchanged so
      // callers can detect them via err.name === 'AbortError'.
      if (err instanceof DOMException && err.name === 'AbortError') throw err
      if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') throw err

      // Network-level failures from the browser surface as a generic
      // `TypeError: Failed to fetch` with no request context, which the
      // Next.js dev overlay then attributes to this wrapper. Re-throw with
      // the method + URL so the real culprit is visible.
      if (err instanceof TypeError) {
        const url = resolveUrl(input)
        const target = url?.href ?? (typeof input === 'string' ? input : '<unknown>')
        const wrapped = new TypeError(`${err.message} (${method} ${target})`)
        ;(wrapped as Error & { cause?: unknown }).cause = err
        throw wrapped
      }
      throw err
    }
  }

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = getMethod(input, init)
    let response: Response

    if (!MUTATING_METHODS.has(method)) {
      response = await callFetch(input, init, method)
    } else {
      const url = resolveUrl(input)
      if (!url || !isSameOriginApi(url)) {
        response = await callFetch(input, init, method)
      } else {
        const headers = new Headers(typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined)
        if (init?.headers) {
          const initHeaders = new Headers(init.headers)
          initHeaders.forEach((value, name) => headers.set(name, value))
        }

        if (!headers.has('x-csrf-token')) {
          const token = await getCsrfToken()
          if (token) {
            headers.set('x-csrf-token', token)
          }
        }

        response = await callFetch(
          input,
          {
            ...init,
            headers,
            credentials: init?.credentials ?? 'same-origin',
          },
          method,
        )
      }
    }

    if (await shouldRedirectToSignin(response, input)) {
      if (!globalWindow.__portalAuthRedirecting__) {
        globalWindow.__portalAuthRedirecting__ = true
        const callbackUrl = safeRelativeCallbackUrl()
        // Route through force-signout rather than a raw redirect to
        // /api/auth/signin. pages.signIn is '/', so a plain signin redirect
        // bounces back to '/', re-fires the same failing request, gets 401
        // again, and redirects again — an infinite reload loop. force-signout
        // clears the stale session cookie server-side first, breaking the loop.
        void forceSignout({ callbackUrl })
      }
    }

    return response
  }

  globalWindow.__portalCsrfFetchPatched__ = true
}
