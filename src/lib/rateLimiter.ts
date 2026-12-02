/**
 * Distributed sliding-window rate limiter backed by Redis (@redis/client).
 *
 * Replaces the previous in-process Map-based limiters in proxy.ts and
 * src/app/lib/validation.ts so that limits are enforced consistently across
 * App Service replicas / Functions instances.
 *
 * Falls back to an in-memory store when Redis is not configured (local dev)
 * or temporarily unavailable; the shared client reconnects, so limiting moves
 * back to Redis once it recovers. The in-memory fallback is best-effort and
 * single-instance only — production deployments must configure Redis.
 *
 * Callers without a verified session also share one per-IP bucket across all
 * routes (RATE_LIMIT_READ_UNAUTH_IP / RATE_LIMIT_WRITE_UNAUTH_IP, default 3x
 * the per-route limit) so varying the URL path cannot multiply their budget.
 *
 * Uses the shared client in src/lib/redis/client.ts, which reads:
 *   - AZURE_REDIS_HOST + AZURE_REDIS_USE_ENTRA_ID=true (Entra-ID auth)
 *   - REDIS_URL / AZURE_REDIS_CONNECTION_STRING (connection string auth)
 */

import type { RedisClientType } from '@redis/client'

import { getRedisClient } from '@/lib/redis/client'
import { classifyBackendError } from '@/lib/storageHealth/classify'
import { noteRedisBackedMode } from '@/lib/storageHealth/stateTracker'

export type RateLimitBucket = 'read' | 'write' | 'webhook'

export interface RateLimitOptions {
  /** Stable identity for the requester (e.g. session id hash, falls back to IP). */
  user?: string | null
  /** Client IP address. */
  ip: string
  /** Logical route/scope key (e.g. pathname or '/api/foo'). */
  route: string
  /** Bucket — read vs write. Writes get a stricter limit. */
  bucket: RateLimitBucket
  /** Whether the request carries a verified session. A cookie's mere presence does not qualify. */
  authenticated: boolean
}

export interface RateLimitResult {
  allowed: boolean
  limit: number
  remaining: number
  /** Seconds until the limiter resets enough to allow the next request. */
  retryAfterSeconds: number
  /** True when Redis was unreachable and the in-memory fallback was used. */
  fallback: boolean
}

// ---------------------------------------------------------------------------
// Limits (env-overridable)
// ---------------------------------------------------------------------------

const WINDOW_MS = parseIntEnv('RATE_LIMIT_WINDOW_MS', 60_000)
const LIMITS: Record<RateLimitBucket, { auth: number; unauth: number }> = {
  read: {
    unauth: parseIntEnv('RATE_LIMIT_READ_UNAUTH', 20),
    auth: parseIntEnv('RATE_LIMIT_READ_AUTH', 200),
  },
  write: {
    unauth: parseIntEnv('RATE_LIMIT_WRITE_UNAUTH', 5),
    auth: parseIntEnv('RATE_LIMIT_WRITE_AUTH', 30),
  },
  webhook: {
    unauth: parseIntEnv('RATE_LIMIT_WEBHOOK', 300),
    auth: parseIntEnv('RATE_LIMIT_WEBHOOK', 300),
  },
}

function parseIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

// Unauthenticated callers also share one per-IP budget across all routes, so
// path variation cannot multiply the per-route limits above.
const IP_LIMITS: Record<'read' | 'write', number> = {
  read: parseIntEnv('RATE_LIMIT_READ_UNAUTH_IP', LIMITS.read.unauth * 3),
  write: parseIntEnv('RATE_LIMIT_WRITE_UNAUTH_IP', LIMITS.write.unauth * 3),
}

function limitFor(opts: Pick<RateLimitOptions, 'bucket' | 'authenticated'>): number {
  return opts.authenticated ? LIMITS[opts.bucket].auth : LIMITS[opts.bucket].unauth
}

// ---------------------------------------------------------------------------
// In-memory fallback state. The Redis connection itself is the shared client in
// src/lib/redis/client.ts, which reconnects after an outage.
// ---------------------------------------------------------------------------

declare global {
  // eslint-disable-next-line no-var
  var __rateLimiter_memory: Map<string, number[]> | undefined
  // eslint-disable-next-line no-var
  var __rateLimiter_lastErrorLog: number | undefined
}

if (!globalThis.__rateLimiter_memory) {
  globalThis.__rateLimiter_memory = new Map<string, number[]>()
}

const ERROR_LOG_THROTTLE_MS = 30_000
const MAX_MEMORY_KEYS = 10_000

function logRedisError(message: string, err: unknown): void {
  const now = Date.now()
  const last = globalThis.__rateLimiter_lastErrorLog ?? 0
  if (now - last < ERROR_LOG_THROTTLE_MS) return
  globalThis.__rateLimiter_lastErrorLog = now
  // Redis errors can embed credential-bearing URLs and host names, so only a reason code is logged.
  console.warn(`[RateLimiter] ${message} (${classifyBackendError(err).reason})`)
}

// ---------------------------------------------------------------------------
// Lua sliding-window script (atomic check-and-increment)
// ---------------------------------------------------------------------------

const SLIDING_WINDOW_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, 0, now - windowMs)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local resetMs = windowMs
  if oldest[2] then
    resetMs = (tonumber(oldest[2]) + windowMs) - now
    if resetMs < 0 then resetMs = 0 end
  end
  return {0, count, resetMs}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, windowMs)
return {1, count + 1, windowMs}
`.trim()

let scriptSha: string | null = null

async function evalSlidingWindow(
  redis: RedisClientType,
  key: string,
  now: number,
  windowMs: number,
  limit: number,
  member: string,
): Promise<[number, number, number]> {
  try {
    if (!scriptSha) {
      scriptSha = (await redis.scriptLoad(SLIDING_WINDOW_SCRIPT)) as string
    }
    const result = (await redis.evalSha(scriptSha, {
      keys: [key],
      arguments: [String(now), String(windowMs), String(limit), member],
    })) as [number, number, number]
    return result
  } catch (err) {
    // NOSCRIPT — reload and retry once
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes('NOSCRIPT')) {
      scriptSha = (await redis.scriptLoad(SLIDING_WINDOW_SCRIPT)) as string
      const result = (await redis.evalSha(scriptSha, {
        keys: [key],
        arguments: [String(now), String(windowMs), String(limit), member],
      })) as [number, number, number]
      return result
    }
    throw err
  }
}

// ---------------------------------------------------------------------------
// In-memory fallback (single-instance only)
// ---------------------------------------------------------------------------

function checkMemory(key: string, windowMs: number, limit: number): { allowed: boolean; remaining: number; retryAfterMs: number } {
  const store = globalThis.__rateLimiter_memory!
  const now = Date.now()
  const windowStart = now - windowMs
  const timestamps = (store.get(key) ?? []).filter((t) => t > windowStart)

  if (timestamps.length >= limit) {
    store.set(key, timestamps)
    const oldest = timestamps[0]
    const retryAfterMs = Math.max(0, oldest + windowMs - now)
    return { allowed: false, remaining: 0, retryAfterMs }
  }

  timestamps.push(now)
  store.set(key, timestamps)

  // Bound memory: when the keyset exceeds the cap, evict the oldest 10%
  if (store.size > MAX_MEMORY_KEYS) {
    const evict = Math.ceil(store.size / 10)
    const it = store.keys()
    for (let i = 0; i < evict; i += 1) {
      const k = it.next().value
      if (k === undefined) break
      store.delete(k)
    }
  }

  return { allowed: true, remaining: Math.max(0, limit - timestamps.length), retryAfterMs: 0 }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function normalizeRoute(route: string): string {
  // Strip query string, collapse trailing slashes, lowercase for stable keys.
  const noQuery = route.split('?')[0] ?? route
  const trimmed = noQuery.replace(/\/+$/, '') || '/'
  return trimmed.toLowerCase()
}

function buildKey(opts: RateLimitOptions): string {
  const subject = opts.user && opts.user.length > 0 ? `u:${opts.user}` : `ip:${opts.ip}`
  return `rl:${opts.bucket}:${normalizeRoute(opts.route)}:${subject}:${opts.ip}`
}

/**
 * Atomically check (and increment) the sliding-window rate limit for the given
 * scope. Returns whether the request is allowed plus telemetry headers.
 *
 * Callers without a verified session are additionally counted in one per-IP
 * bucket shared by every route, so varying the URL path cannot mint a fresh
 * per-route budget. The webhook bucket and verified sessions are not subject to
 * that aggregate; verified sessions are already keyed by session identity.
 *
 * Never throws — Redis failures degrade to the in-memory fallback.
 */
export async function checkRateLimit(opts: RateLimitOptions): Promise<RateLimitResult> {
  const limit = limitFor(opts)
  const route = await consume(buildKey(opts), limit)
  const result = toResult(route, limit)

  if (!route.allowed || opts.authenticated || opts.bucket === 'webhook') return result

  const ipLimit = IP_LIMITS[opts.bucket]
  const aggregate = await consume(`rl:${opts.bucket}:all-routes:ip:${opts.ip}`, ipLimit)
  if (!aggregate.allowed) return toResult(aggregate, ipLimit, route.fallback)

  return {
    ...result,
    remaining: Math.min(result.remaining, aggregate.remaining),
    fallback: route.fallback || aggregate.fallback,
  }
}

interface ConsumeOutcome {
  allowed: boolean
  remaining: number
  retryAfterSeconds: number
  fallback: boolean
}

function toResult(outcome: ConsumeOutcome, limit: number, alsoFallback = false): RateLimitResult {
  return {
    allowed: outcome.allowed,
    limit,
    remaining: outcome.remaining,
    retryAfterSeconds: outcome.retryAfterSeconds,
    fallback: outcome.fallback || alsoFallback,
  }
}

async function consume(key: string, limit: number): Promise<ConsumeOutcome> {
  const now = Date.now()
  const member = `${now}-${Math.random().toString(36).slice(2, 10)}`

  const redis = await getRedisClient()
  if (redis && redis.isReady) {
    try {
      const [allowedFlag, count, resetMs] = await evalSlidingWindow(
        redis,
        key,
        now,
        WINDOW_MS,
        limit,
        member,
      )
      noteRedisBackedMode('rate-limits', true)
      const allowed = allowedFlag === 1
      return {
        allowed,
        remaining: allowed ? Math.max(0, limit - count) : 0,
        retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil(resetMs / 1000)),
        fallback: false,
      }
    } catch (err) {
      logRedisError('Sliding-window script failed, using memory fallback', err)
      // fall through to memory
    }
  }

  // Counting per process instead of in the shared store: visible once per change.
  noteRedisBackedMode('rate-limits', false)
  const mem = checkMemory(key, WINDOW_MS, limit)
  return {
    allowed: mem.allowed,
    remaining: mem.remaining,
    retryAfterSeconds: mem.allowed ? 0 : Math.max(1, Math.ceil(mem.retryAfterMs / 1000)),
    fallback: true,
  }
}

/** Exposed for tests / diagnostics. */
export function _resetRateLimiterForTests(): void {
  globalThis.__rateLimiter_memory?.clear()
}
