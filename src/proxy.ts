import { createHash } from 'node:crypto'

import { NextRequest, NextResponse } from 'next/server'

import { getSessionCookieCandidates } from '@/lib/authCookies'
import { validateCsrf } from '@/lib/csrf'
import { checkRateLimit } from '@/lib/rateLimiter'
import { isSessionLive, verifySessionCookieJti } from '@/lib/sessionCookieIdentity'

function getClientIp(request: NextRequest): string {
  // SECURITY: trust only the right-most XFF entry. Behind App Service / Front Door,
  // the platform appends the real client IP last; the left-most entries are caller-
  // supplied and trivially spoofable to shift rate-limit buckets per request.
  const forwarded = request.headers.get('x-forwarded-for')
  if (forwarded) {
    const parts = forwarded.split(',').map((s) => s.trim()).filter(Boolean)
    if (parts.length > 0) return parts[parts.length - 1]
  }
  const azureClientIp = request.headers.get('x-azure-clientip')
  if (azureClientIp) return azureClientIp.trim()
  return request.headers.get('x-real-ip') ?? 'unknown'
}

/**
 * Derive a stable, non-reversible per-session identifier, or null when the request
 * has no validly signed, still-live session cookie. A forged or random cookie, or
 * one for a session that was signed out, must not earn the authenticated limit or
 * its own limiter key.
 */
async function getSessionIdentifier(request: NextRequest): Promise<string | null> {
  for (const name of getSessionCookieCandidates()) {
    const value = request.cookies.get(name)?.value
    if (!value) continue
    const jti = await verifySessionCookieJti(value)
    if (jti && (await isSessionLive(jti))) {
      return createHash('sha256').update(jti).digest('base64url').slice(0, 24)
    }
  }
  return null
}

// ---------------------------------------------------------------------------

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
// Paths that bypass auth/CSRF entirely. Health endpoints are intentionally open.
// /api/auth/* keeps unauthenticated for sign-in / callbacks, but is NOT fully
// exempt from rate limiting — only /api/auth/session (polled by SessionProvider)
// skips the limiter, so an attacker can't hammer the Entra callback unchecked.
const EXEMPT_API_PREFIXES = ['/api/auth/', '/api/health/']
const RATELIMIT_EXEMPT_PATHS = ['/api/auth/session', '/api/health/']
// Inbound provider callbacks. They carry no session and arrive in bursts from the
// provider, so the unauthenticated write budget would drop genuine deliveries.
// They get their own per-IP budget; each handler still validates its caller.
const WEBHOOK_PATHS = new Set(['/api/teams/transcripts/notifications'])

// API routes that render their own HTML (Swagger UI, ReDoc) and therefore must
// be allowed to ship a route-scoped Content-Security-Policy that permits the
// docs CDN. The middleware still applies its other security headers, but skips
// the global strict CSP so the route handler's CSP is the authoritative one.
const DOCS_HTML_PATHS = new Set(['/api/docs', '/api/redoc'])

function isApiPath(pathname: string): boolean {
  return pathname.startsWith('/api/')
}

function isExemptPath(pathname: string): boolean {
  return EXEMPT_API_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

function isDocsHtmlPath(pathname: string): boolean {
  return DOCS_HTML_PATHS.has(pathname)
}

function getAppInsightsConnectSources(): string[] {
  const connectionString =
    process.env.APPLICATIONINSIGHTS_CONNECTION_STRING ||
    process.env.NEXT_PUBLIC_APPLICATIONINSIGHTS_CONNECTION_STRING ||
    ''
  const allowedKeys = new Set(['ingestionendpoint', 'liveendpoint'])
  const sources = new Set<string>()

  for (const part of connectionString.split(';')) {
    const separator = part.indexOf('=')
    if (separator <= 0) continue
    const key = part.slice(0, separator).trim().toLowerCase()
    if (!allowedKeys.has(key)) continue
    const value = part.slice(separator + 1).trim()
    try {
      const endpoint = new URL(value)
      if (endpoint.protocol === 'https:') sources.add(endpoint.origin)
    } catch {
      // Invalid telemetry endpoints are ignored; browser telemetry stays blocked.
    }
  }

  return Array.from(sources)
}

const APP_INSIGHTS_CONNECT_SOURCES = getAppInsightsConnectSources()

function hasSessionCookie(request: NextRequest): boolean {
  return getSessionCookieCandidates().some((name) => Boolean(request.cookies.get(name)?.value))
}

function applySecurityHeaders(
  response: NextResponse,
  nonce: string,
  options: { skipCsp?: boolean } = {},
): NextResponse {
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('X-Frame-Options', 'DENY')
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  response.headers.set('Cross-Origin-Opener-Policy', 'same-origin')
  response.headers.set(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
  )
  // Only set HSTS in production — localhost HSTS can corrupt browser HTTP/2 session state
  if (process.env.NODE_ENV === 'production') {
    response.headers.set(
      'Strict-Transport-Security',
      'max-age=63072000; includeSubDomains; preload'
    )
  }
  if (options.skipCsp) {
    // Route handler is expected to set its own Content-Security-Policy
    // (e.g. /api/docs, /api/redoc which load a vetted CDN).
    return response
  }
  // React dev mode uses eval() to reconstruct component stack traces across
  // environments; it never uses eval() in production. Without 'unsafe-eval'
  // the strict CSP blocks this and logs a console error in every dev route.
  // Scoped to development only — production CSP is untouched.
  const isDev = process.env.NODE_ENV !== 'production'
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}'`,
    // style-src-attr governs inline `style="..."` attributes as a distinct CSP3
    // directive from style-src (which still nonce-gates <style> elements/blocks).
    // Recharts (and other measurement-driven libraries) position wrapper divs via
    // inline style attributes it sets directly on DOM nodes — there is no nonce
    // hook for that, so without this the browser silently drops `position`,
    // `left`/`top`, causing legends/tooltips to render in normal flow and overlap
    // surrounding text. Splitting the directive keeps <style> tag injection blocked.
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' blob: data: https:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `connect-src 'self'${APP_INSIGHTS_CONNECT_SOURCES.length ? ` ${APP_INSIGHTS_CONNECT_SOURCES.join(' ')}` : ''}`,
  ].join('; ')
  response.headers.set('Content-Security-Policy', csp)
  return response
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Generate a fresh nonce per request for Content-Security-Policy.
  // base64url avoids '+' and '/' which can confuse some CSP parsers and slightly inflate the header.
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64url')

  // Forward nonce to server components via a request header
  const requestHeaders = new Headers(request.headers)
  requestHeaders.set('x-nonce', nonce)

  // Override x-forwarded-host/proto so NextAuth always builds URLs against the canonical
  // public origin rather than the internal container hostname (e.g. https://7391b8efe853:8080)
  // that Azure App Service exposes as the Host header inside the container.
  // Priority: AUTH_URL / NEXTAUTH_URL → WEBSITE_HOSTNAME (set automatically by Azure App Service)
  {
    const authUrlEnv = process.env.AUTH_URL || process.env.NEXTAUTH_URL
    const websiteHostname = process.env.WEBSITE_HOSTNAME
    const canonicalRaw = authUrlEnv || (websiteHostname ? `https://${websiteHostname}` : null)
    if (canonicalRaw) {
      try {
        const canonical = new URL(canonicalRaw)
        requestHeaders.set('x-forwarded-host', canonical.host)
        requestHeaders.set('x-forwarded-proto', canonical.protocol.replace(':', ''))
      } catch {
        // Malformed canonical URL — skip override
      }
    }
  }

  const skipCsp = isDocsHtmlPath(pathname)

  if (!isApiPath(pathname)) {
    return applySecurityHeaders(
      NextResponse.next({ request: { headers: requestHeaders } }),
      nonce,
    )
  }

  // Rate limiting applies to all /api/* routes. /api/auth/* is no longer fully
  // exempt — only /api/auth/session (polled by SessionProvider) and /api/health/*
  // skip the limiter. This prevents abuse of the OAuth callback.
  if (!RATELIMIT_EXEMPT_PATHS.some((p) => pathname === p.replace(/\/$/, '') || pathname.startsWith(p))) {
    const ip = getClientIp(request)
    const isWebhook = WEBHOOK_PATHS.has(pathname.replace(/\/+$/, ''))
    const sessionId = isWebhook ? null : await getSessionIdentifier(request)
    const authenticated = sessionId !== null
    const bucket = isWebhook ? 'webhook' : MUTATING_METHODS.has(request.method) ? 'write' : 'read'

    const result = await checkRateLimit({
      ip,
      user: sessionId,
      route: pathname,
      bucket,
      authenticated,
    })

    if (!result.allowed) {
      return NextResponse.json(
        { error: 'Too Many Requests' },
        {
          status: 429,
          headers: {
            'Retry-After': String(result.retryAfterSeconds),
            'X-RateLimit-Limit': String(result.limit),
            'X-RateLimit-Remaining': '0',
          },
        }
      )
    }
  }

  if (!MUTATING_METHODS.has(request.method)) {
    return applySecurityHeaders(
      NextResponse.next({ request: { headers: requestHeaders } }),
      nonce,
      { skipCsp },
    )
  }

  if (isExemptPath(pathname)) {
    return applySecurityHeaders(
      NextResponse.next({ request: { headers: requestHeaders } }),
      nonce,
      { skipCsp },
    )
  }

  // Only enforce CSRF for cookie-authenticated API mutations.
  if (!hasSessionCookie(request)) {
    return applySecurityHeaders(
      NextResponse.next({ request: { headers: requestHeaders } }),
      nonce,
      { skipCsp },
    )
  }

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json(
      {
        error: 'Invalid CSRF token',
        reason: csrf.reason,
      },
      { status: 403 }
    )
  }

  return applySecurityHeaders(
    NextResponse.next({ request: { headers: requestHeaders } }),
    nonce,
    { skipCsp },
  )
}

export const config = {
  // Run middleware on all routes except Next.js internals and static assets
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
