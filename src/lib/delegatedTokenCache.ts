/**
 * Short-lived in-process cache for refresh-token redemptions.
 *
 * MSAL's `acquireTokenByRefreshToken` never consults its own token cache: every
 * call is a network round trip to the Entra token endpoint. The delegated helpers
 * try the refresh token first, so a single page that fans out into a dozen API
 * calls used to make a dozen token-endpoint requests, each adding tens to
 * hundreds of milliseconds before the real provider call could start.
 *
 * Safety properties:
 *  - Callers authenticate first. A signed-out session has no refresh token to look
 *    up, so a cached entry can never authorize a request that lacks a session.
 *  - The key is a SHA-256 of the refresh token plus the sorted scopes, so entries
 *    are per user, per client session, and per resource. Raw tokens are never keys.
 *  - Entries live at most `MAX_TTL_MS`, and never past five minutes before the
 *    token expires. That bounds how long a changed consent grant or revoked token
 *    can go unnoticed; callers that must observe a change immediately (for example
 *    after a 401) pass `forceRefresh`.
 *  - Failures are never cached, and concurrent identical requests share one call.
 *  - Tokens stay in server memory only. Set `PORTAL360_DELEGATED_TOKEN_CACHE=off`
 *    to bypass the cache without a redeploy.
 */

import { createHash } from 'node:crypto'

export interface RefreshTokenResult {
  accessToken?: string | null
  expiresOn?: Date | null
}

export interface RefreshTokenRedeemer {
  acquireTokenByRefreshToken(request: {
    refreshToken: string
    scopes: string[]
  }): Promise<RefreshTokenResult | null>
}

interface CacheEntry {
  accessToken: string
  expiresAt: number
}

type Flight = Promise<{ accessToken: string } | null>

// Held on globalThis so the cache survives dev-server module reloads.
const state = globalThis as typeof globalThis & {
  __delegatedTokenCache?: Map<string, CacheEntry>
  __delegatedTokenInflight?: Map<string, Flight>
}
const MAX_TTL_MS = 5 * 60 * 1000
const EXPIRY_SAFETY_MS = 5 * 60 * 1000
const MAX_ENTRIES = 500

function entries(): Map<string, CacheEntry> {
  return (state.__delegatedTokenCache ??= new Map<string, CacheEntry>())
}

function inflight(): Map<string, Flight> {
  return (state.__delegatedTokenInflight ??= new Map())
}

function cacheDisabled(): boolean {
  return process.env.PORTAL360_DELEGATED_TOKEN_CACHE === 'off'
}

const appIds = new WeakMap<RefreshTokenRedeemer, number>()
let nextAppId = 0

function cacheKey(app: RefreshTokenRedeemer, refreshToken: string, scopes: readonly string[]): string {
  const digest = createHash('sha256').update(refreshToken).digest('hex')
  if (!appIds.has(app)) appIds.set(app, ++nextAppId)
  return `${appIds.get(app)}|${digest}|${[...scopes].sort().join(' ')}`
}

function store(key: string, accessToken: string, expiresOn: Date | null | undefined): void {
  if (!(expiresOn instanceof Date) || Number.isNaN(expiresOn.getTime())) return
  const now = Date.now()
  const expiresAt = Math.min(now + MAX_TTL_MS, expiresOn.getTime() - EXPIRY_SAFETY_MS)
  if (expiresAt <= now) return

  const cache = entries()
  cache.delete(key)
  if (cache.size >= MAX_ENTRIES) {
    for (const [existing, entry] of cache) {
      if (entry.expiresAt <= now) cache.delete(existing)
    }
    if (cache.size >= MAX_ENTRIES) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
  }
  cache.set(key, { accessToken, expiresAt })
}

/**
 * Redeems a refresh token, reusing a recent result for the same refresh token and
 * scopes. Resolves null when MSAL returns no access token; rejects with the
 * original MSAL error so callers keep their consent/invalid-grant classification.
 */
export async function acquireTokenByRefreshTokenCached(
  app: RefreshTokenRedeemer,
  request: { refreshToken: string; scopes: string[] },
  options: { forceRefresh?: boolean } = {},
): Promise<{ accessToken: string } | null> {
  if (cacheDisabled()) {
    const result = await app.acquireTokenByRefreshToken(request)
    return result?.accessToken ? { accessToken: result.accessToken } : null
  }

  const key = cacheKey(app, request.refreshToken, request.scopes)

  if (!options.forceRefresh) {
    const hit = entries().get(key)
    if (hit) {
      if (hit.expiresAt > Date.now()) return { accessToken: hit.accessToken }
      entries().delete(key)
    }
    const pending = inflight().get(key)
    if (pending) return pending
  }

  const flight = (async () => {
    const result = await app.acquireTokenByRefreshToken(request)
    if (!result?.accessToken) return null
    store(key, result.accessToken, result.expiresOn)
    return { accessToken: result.accessToken }
  })()

  inflight().set(key, flight)
  try {
    return await flight
  } finally {
    if (inflight().get(key) === flight) inflight().delete(key)
  }
}

/** Drops every cached token, for callers that just changed a consent grant. */
export function clearDelegatedTokenCache(): void {
  state.__delegatedTokenCache?.clear()
  state.__delegatedTokenInflight?.clear()
}
