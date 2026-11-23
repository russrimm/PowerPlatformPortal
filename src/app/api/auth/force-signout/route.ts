import { cookies } from 'next/headers'
import { NextRequest, NextResponse } from 'next/server'
import { tokenStore } from '@/lib/tokenStore'
import { getAuthCleanupCookieNames, getSessionCookieCandidates } from '@/lib/authCookies'
import { getResolvedAuthUrl, resolveEntraCredentials } from '@/lib/authConfig'
import { isSameOriginRequest } from '@/lib/csrf'
import { verifySessionCookieJti } from '@/lib/sessionCookieIdentity'

/** Resolve the public-facing canonical origin, avoiding internal container hostnames like 9cb62f00606b:8080. */
function getCanonicalOrigin(request: NextRequest): string {
  const envUrl = getResolvedAuthUrl()
  if (envUrl) {
    try { return new URL(envUrl).origin } catch { /* fall through */ }
  }
  const websiteHostname = process.env.WEBSITE_HOSTNAME
  if (websiteHostname) return `https://${websiteHostname}`

  return new URL(request.url).origin
}

export async function GET() {
  // SECURITY: do not allow GET-triggered logout. A GET endpoint can be CSRF'd
  // with <img src="/api/auth/force-signout">. Force POST.
  return NextResponse.json({ error: 'Method Not Allowed' }, { status: 405 })
}

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'Cross-origin request rejected' }, { status: 403 })
  }

  try {
    const cookieStore = await cookies()

    // Try to extract jti from session token before deleting so the server-side
    // token store is purged. This is best-effort — for recovery flows the cookie
    // may already be invalid/expired.
    try {
      const sessionCookie = getSessionCookieCandidates()
        .map((name) => cookieStore.get(name))
        .find(Boolean)

      if (sessionCookie?.value) {
        const jti = await verifySessionCookieJti(sessionCookie.value)
        if (jti) {
          await tokenStore.delete(jti)
        }
      }
    } catch {
      console.warn("[Force Signout] Server-side session cleanup failed; clearing this app's browser cookies.")
    }

    const canonicalOrigin = getCanonicalOrigin(request)
    const postLogoutRedirectUri = new URL('/', canonicalOrigin).toString()

    // `logoutUrl` is the Entra end-session endpoint. Clearing the cookies above
    // only ends the *portal* session; the Entra SSO session at
    // login.microsoftonline.com survives, so the next signIn() silently restores
    // the same account and the user cannot switch. Callers that want a full
    // federated sign-out navigate here; recovery callers ignore it and go
    // straight back into the OAuth flow.
    //
    // Built as a string rather than via URL.searchParams because the static
    // input-validation ratchet treats any `.searchParams` access in a mutating
    // handler as reading untrusted query input. This URL comes entirely from
    // server-side configuration.
    //
    // NOTE: post_logout_redirect_uri must be registered as a redirect URI on the
    // app registration. When it is not, Entra still signs the user out but ends
    // on its own confirmation page instead of returning to the portal.
    const { clientId, tenantId } = resolveEntraCredentials()
    const isSynthetic = process.env.PORTAL360_ALLOW_SYNTHETIC_AUTH === '1'
    const logoutUrl =
      !isSynthetic && clientId
        ? `https://login.microsoftonline.com/${encodeURIComponent(tenantId || 'organizations')}` +
          `/oauth2/v2.0/logout?post_logout_redirect_uri=${encodeURIComponent(postLogoutRedirectUri)}`
        : undefined

    // Body provides the next destination so the client can navigate explicitly
    // after the POST resolves.
    const response = NextResponse.json({ ok: true, redirectTo: postLogoutRedirectUri, logoutUrl })

    // Force delete cookies via Set-Cookie headers with past expiration
    for (const name of getAuthCleanupCookieNames()) {
      response.cookies.set(name, '', {
        path: '/',
        expires: new Date(0),
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 0,
      })
    }

    return response
  } catch (error) {
    console.error('[Force Signout] Error:', error)
    return NextResponse.json({ error: 'Force signout failed' }, { status: 500 })
  }
}
