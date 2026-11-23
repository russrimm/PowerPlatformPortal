/**
 * Auth-diagnostics endpoint.
 *
 * Unauthenticated callers receive only `{ ok: true, timestamp }` so the route
 * remains usable as a startup/liveness probe. Full configuration diagnostics
 * (which reveal callback URIs, cookie namespaces, token-store backend, and
 * env-var presence — all useful for targeting or fingerprinting the tenant)
 * are only returned to authenticated admins with debug endpoints explicitly
 * enabled via `ENABLE_DEBUG_ENDPOINTS=1`.
 *
 * GET /api/auth/check
 */
import { NextRequest, NextResponse } from 'next/server'
import { isAdmin, verifyAuth } from '@/lib/api-auth'
import { getAuthCleanupCookieNames, getAuthCookieConfig } from '@/lib/authCookies'
import { hasRedisBeenReady, isRedisClientReady, isRedisEnabledForRuntime } from '@/lib/redis/client'
import { isRedisConfigured } from '@/lib/redisConfig'

const responseHeaders = { 'Cache-Control': 'private, no-store' }

export async function GET(req: NextRequest) {
  const env = process.env

  // Public probe response — always safe to return.
  const publicBody = { ok: true, timestamp: new Date().toISOString() }

  const session = await verifyAuth()
  const debugEnabled = env.ENABLE_DEBUG_ENDPOINTS === '1'
  if (!session || !isAdmin(session) || !debugEnabled) {
    return NextResponse.json(publicBody, { headers: responseHeaders })
  }

  // Resolve the canonical base URL the same way auth.ts does (strip trailing slash)
  const resolvedAuthUrl = (
    env.AUTH_URL || env.NEXTAUTH_URL || (env.WEBSITE_HOSTNAME ? `https://${env.WEBSITE_HOSTNAME}` : null)
  )?.replace(/\/+$/, '') ?? null

  const configured = isRedisConfigured(env)
  const runtimeEnabled = isRedisEnabledForRuntime(env)
  const connectionReady = runtimeEnabled && isRedisClientReady()
  const storeWarning = connectionReady ? null : runtimeEnabled
    ? 'Redis is not connected; token and rate-limit paths can use a process-local memory fallback.'
    : configured
      ? 'Redis is disabled for local development; tokens are stored in process memory.'
      : 'Redis is not configured; tokens are stored in process memory.'

  // Diagnostics must not mistake other localhost applications' cookies for ours.
  const ownedNames = getAuthCleanupCookieNames()
  const cookieNames = req.cookies.getAll().map(cookie => cookie.name)
    .filter(name => ownedNames.some(base => name === base
      || (base.endsWith('.session-token') && /^\.\d+$/.test(name.slice(base.length)) && name.startsWith(base))))
  const expectedCookies = getAuthCookieConfig(env.NODE_ENV === 'production')
  const legacyHostCookies = cookieNames.filter(name => name.startsWith('__Host-'))

  // Expected callback URI pattern
  const expectedCallbackPath = '/api/auth/callback/azure-ad'
  const expectedCallbackUri = resolvedAuthUrl ? `${resolvedAuthUrl}${expectedCallbackPath}` : null

  return NextResponse.json({
    ...publicBody,
    environment: {
      NODE_ENV: env.NODE_ENV ?? 'not set',
      hasAuthSecret: !!env.AUTH_SECRET || !!env.NEXTAUTH_SECRET,
      hasAuthUrl: !!env.AUTH_URL,
      hasNextAuthUrl: !!env.NEXTAUTH_URL,
      hasWebsiteHostname: !!env.WEBSITE_HOSTNAME,
      resolvedAuthUrl: resolvedAuthUrl ?? 'NONE — this will cause failures',
      expectedCallbackUri,
      hasClientId: !!(env.AUTH_MICROSOFT_ENTRA_ID_ID || env.AUTH_AZURE_AD_CLIENT_ID || env.AZURE_CLIENT_ID),
      hasClientSecret: !!(env.AUTH_MICROSOFT_ENTRA_ID_SECRET || env.AUTH_AZURE_AD_CLIENT_SECRET || env.AZURE_CLIENT_SECRET),
      hasTenantId: !!(env.AUTH_AZURE_AD_TENANT_ID || env.AZURE_TENANT_ID),
    },
    tokenStore: {
      backend: connectionReady ? 'redis' : 'in-memory',
      configured,
      runtimeEnabled,
      connectionReady,
      previouslyConnected: hasRedisBeenReady(),
      warning: storeWarning,
      scope: 'Passive connection observation only, not a persistence or cross-instance durability check. Individual operations may still fail or fall back.',
    },
    cookies: {
      present: cookieNames,
      hasSessionCookie: cookieNames.some(name => name === expectedCookies.sessionToken
        || (name.startsWith(expectedCookies.sessionToken) && /^\.\d+$/.test(name.slice(expectedCookies.sessionToken.length)))),
      hasCsrfCookie: cookieNames.includes(expectedCookies.csrfToken),
      hasOldHostPrefix: legacyHostCookies.length > 0,
    },
    hints: buildHints(resolvedAuthUrl, storeWarning, legacyHostCookies, env),
  }, { headers: responseHeaders })
}

function buildHints(
  resolvedAuthUrl: string | null,
  storeWarning: string | null,
  legacyHostCookies: string[],
  env: NodeJS.ProcessEnv,
): string[] {
  const hints: string[] = []

  if (!resolvedAuthUrl) {
    hints.push('CRITICAL: No AUTH_URL, NEXTAUTH_URL, or WEBSITE_HOSTNAME — NextAuth cannot resolve callback URLs')
  }

  if (!(env.AUTH_SECRET || env.NEXTAUTH_SECRET)) {
    hints.push('CRITICAL: No AUTH_SECRET or NEXTAUTH_SECRET — JWT encode/decode will fail')
  }

  if (!(env.AUTH_MICROSOFT_ENTRA_ID_ID || env.AUTH_AZURE_AD_CLIENT_ID || env.AZURE_CLIENT_ID)) {
    hints.push('CRITICAL: No client ID configured — OAuth flow cannot start')
  }

  if (!(env.AUTH_MICROSOFT_ENTRA_ID_SECRET || env.AUTH_AZURE_AD_CLIENT_SECRET || env.AZURE_CLIENT_SECRET)) {
    hints.push('CRITICAL: No client secret configured — token exchange will fail')
  }

  if (storeWarning) {
    hints.push(`WARNING: ${storeWarning} Memory state is not durable or shared across instances.`)
  }

  if (legacyHostCookies.length > 0) {
    hints.push('WARNING: Legacy auth cookies for this app are present. If sign-in recovery is needed, use this portal\'s sign-out flow; do not clear other applications\' cookies.')
  }

  if (hints.length === 0) {
    hints.push('No missing configuration detected by this check. Consent, roles, redirect registration, provider access, and durable storage still require independent verification.')
  }

  return hints
}
