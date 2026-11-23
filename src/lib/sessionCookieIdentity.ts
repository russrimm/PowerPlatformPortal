/**
 * Session identity for request throttling.
 *
 * The proxy needs to know whether a request carries a genuine, still-live portal
 * session before it grants the larger authenticated rate limit. Cookie presence
 * proves nothing: anyone can send any value, and a per-request random value would
 * also create a fresh limiter key each time.
 *
 * `verifySessionCookieJti` checks the signature only. `isSessionLive` adds a
 * bounded revocation check so a signed-out session stops earning the larger
 * limit quickly instead of when its cookie expires:
 *
 *  - Sign-out on this instance is reflected immediately (`markSessionRevoked`).
 *  - With Redis configured, the shared token store is consulted at most once per
 *    session per `LIVENESS_TTL_MS`, so a sign-out on another instance takes
 *    effect within that window without a network hop on every request.
 *  - If the store cannot answer (Redis down, or not configured), the signature
 *    verdict stands: this is a throttling hint, not an authorization check.
 */

import { isRedisConfigured } from '@/lib/redisConfig'

function resolveSecret(): string | null {
  return process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || null
}

/** Returns the session `jti` when the cookie is a validly signed, unexpired session JWT. */
export async function verifySessionCookieJti(cookieValue: string): Promise<string | null> {
  const secret = resolveSecret()
  if (!secret || !cookieValue) return null
  try {
    const jwt = await import('jsonwebtoken')
    const payload = jwt.verify(cookieValue, secret, { algorithms: ['HS256'] })
    if (typeof payload !== 'object' || payload === null) return null
    // OAuth check cookies (pkce/state/nonce) are signed with the same key but are not sessions.
    if ('value' in payload) return null
    const jti = (payload as { jti?: unknown }).jti
    return typeof jti === 'string' && jti.length > 0 ? jti : null
  } catch {
    return null
  }
}

/** How long a liveness verdict is reused, which bounds the cross-instance sign-out window. */
export const LIVENESS_TTL_MS = 15_000
const REVOCATION_TTL_MS = 24 * 60 * 60 * 1000
const MAX_LIVENESS_ENTRIES = 5_000

interface LivenessEntry {
  live: boolean
  until: number
}

declare global {
  var __sessionLiveness: Map<string, LivenessEntry> | undefined
}

function livenessCache(): Map<string, LivenessEntry> {
  return (globalThis.__sessionLiveness ??= new Map<string, LivenessEntry>())
}

function remember(jti: string, entry: LivenessEntry): void {
  const cache = livenessCache()
  cache.delete(jti)
  if (cache.size >= MAX_LIVENESS_ENTRIES) {
    const now = Date.now()
    for (const [key, value] of cache) {
      if (value.until <= now) cache.delete(key)
    }
    // Prefer keeping revocations over live verdicts, which are cheap to recompute.
    for (const [key, value] of cache) {
      if (cache.size < MAX_LIVENESS_ENTRIES) break
      if (value.live) cache.delete(key)
    }
    if (cache.size >= MAX_LIVENESS_ENTRIES) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
  }
  cache.set(jti, entry)
}

/** Called when a session is signed out or its token-store entry is deleted. */
export function markSessionRevoked(jti: string): void {
  remember(jti, { live: false, until: Date.now() + REVOCATION_TTL_MS })
}

/** Called when a session is (re)created, so an old revocation cannot shadow it. */
export function clearSessionRevocation(jti: string): void {
  globalThis.__sessionLiveness?.delete(jti)
}

/** False only when the session is known to be signed out or deleted. */
export async function isSessionLive(jti: string): Promise<boolean> {
  const cached = globalThis.__sessionLiveness?.get(jti)
  if (cached && cached.until > Date.now()) return cached.live

  if (process.env.NODE_ENV === 'development' || !isRedisConfigured()) return true

  try {
    const { tokenStore } = await import('@/lib/tokenStore')
    const live = await tokenStore.isSessionLive(jti)
    if (live === null) return true
    // A "not found" is re-checked soon: the entry may only be missing because a
    // Redis write failed or has not propagated yet.
    remember(jti, { live, until: Date.now() + LIVENESS_TTL_MS })
    return live
  } catch {
    return true
  }
}
