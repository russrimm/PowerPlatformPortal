import 'server-only'

/**
 * Centralized API response caching — fail-safe, caller-scoped.
 *
 * Public surface (`cache1min`, `cache5min`, …, `cacheCustom`, `generateCacheKey`,
 * `scopeCacheKey`) is unchanged, so existing callers compile and run as before.
 *
 * ## The rule that makes this safe
 *
 * **Only keys produced by `scopeCacheKey()` with an identifiable caller are ever
 * cached.** Every other key passes straight through to the underlying function,
 * exactly as it did while caching was fully disabled.
 *
 * That inverts the historical risk. Caching used to be off wholesale because ~380
 * call sites use flat keys (`'risky-users:high:100'`) carrying no tenant/caller
 * qualifier — a populated entry from one admin's delegated request would have been
 * served to another admin with different RBAC. Those flat keys are still not
 * cached: they fail the scope gate and pass through. A route opts in only by
 * switching its key to `scopeCacheKey()`, which is when it also gains the
 * tenant+caller qualifier that makes sharing impossible.
 *
 * This is the remediation the product engineering audit asked for: "Re-enable
 * shared response caching only after every key includes tenant and caller
 * identity" (`docs/audits/2026/07-31-product-engineering-audit.md`).
 *
 * ## Why not `unstable_cache`
 *
 * Next.js's `unstable_cache` forbids per-request dynamic APIs (`headers()`,
 * `cookies()`) inside its callback, which collides with delegated token
 * acquisition — the reason so many routes carry "acquire the client OUTSIDE
 * unstable_cache" comments. This store is a plain Redis/in-memory cache, so it
 * has no such restriction: acquiring a delegated token inside the callback is
 * permitted. Callers may still prefer to hoist it for latency reasons.
 *
 * It also sidesteps `unstable_cache`'s 2 MB entry limit, which several routes
 * had to work around with bespoke in-process maps.
 *
 * ## Storage
 *
 * Redis when configured (shared across App Service replicas), otherwise a
 * bounded in-process map. Same env vars as `src/lib/tokenStore.ts` and
 * `src/lib/rateLimiter.ts`:
 *   - `AZURE_REDIS_HOST` + `AZURE_REDIS_USE_ENTRA_ID=true` (Entra ID auth)
 *   - `REDIS_URL` / `AZURE_REDIS_CONNECTION_STRING` (connection string auth)
 *
 * Set `PORTAL360_RESPONSE_CACHE=off` to bypass the cache entirely at runtime
 * without a redeploy.
 */

import type { RedisClientType } from '@redis/client'
import { createHash, randomUUID } from 'node:crypto'
import { logger } from '@/lib/logger'
import { createRedisClient, isRedisEnabledForRuntime } from '@/lib/redis/client'

export interface CacheOptions {
  /**
   * Time in seconds before cache is revalidated
   */
  revalidate: number
  /**
   * Cache tags for targeted invalidation.
   *
   * NOTE: accepted for source compatibility but NOT currently honored — there
   * is no tag-based invalidation. Entries expire by TTL only. Do not rely on
   * tags to purge an entry after a write; use invalidateCacheScope instead.
   */
  tags?: string[]
}

// ---------------------------------------------------------------------------
// Scope gate
// ---------------------------------------------------------------------------

/**
 * Marker prefix emitted by `scopeCacheKey()` when — and only when — it could
 * bind the key to a specific caller. `isScopedKey()` is the single gate that
 * decides whether anything is cached at all.
 *
 * Versioned (`sc1`) so the key space can be rotated if the derivation changes.
 */
const SCOPED_PREFIX = 'sc1|'

/** Namespace so cache entries never collide with tokenStore/rateLimiter keys. */
const REDIS_NAMESPACE = 'p360:cache:v2:'

function isScopedKey(key: string): boolean {
  return key.startsWith(SCOPED_PREFIX)
}

function cacheDisabled(): boolean {
  return process.env.PORTAL360_RESPONSE_CACHE === 'off'
}

// ---------------------------------------------------------------------------
// Redis client (singleton, this module only)
// ---------------------------------------------------------------------------

declare global {
  // eslint-disable-next-line no-var
  var __responseCache_redis: RedisClientType | null | undefined
  // eslint-disable-next-line no-var
  var __responseCache_initPromise: Promise<RedisClientType | null> | undefined
  // eslint-disable-next-line no-var
  var __responseCache_memory: Map<string, { value: string; expiresAt: number }> | undefined
  // eslint-disable-next-line no-var
  var __responseCache_inflight: Map<string, Promise<unknown>> | undefined
  // eslint-disable-next-line no-var
  var __responseCache_lastErrorLog: number | undefined
}

if (!globalThis.__responseCache_memory) {
  globalThis.__responseCache_memory = new Map()
}
if (!globalThis.__responseCache_inflight) {
  globalThis.__responseCache_inflight = new Map()
}

const ERROR_LOG_THROTTLE_MS = 30_000
let redisRetryAt = 0
const MAX_MEMORY_KEYS = 5_000
/**
 * Skip caching payloads above this size. Dashboard aggregates are small; a
 * multi-megabyte inventory response would evict everything useful and cost more
 * in serialization than it saves upstream.
 */
const MAX_ENTRY_BYTES = 1_000_000
const MAX_TTL_SECONDS = 86_400

function redisConfigured(): boolean {
  return isRedisEnabledForRuntime()
}

function logCacheError(message: string, err: unknown): void {
  const now = Date.now()
  const last = globalThis.__responseCache_lastErrorLog ?? 0
  if (now - last < ERROR_LOG_THROTTLE_MS) return
  globalThis.__responseCache_lastErrorLog = now
  // Connection errors can contain credential-bearing URLs.
  void err
  logger.warn(`[ResponseCache] ${message}`)
}

async function initRedis(): Promise<RedisClientType | null> {
  let client: RedisClientType | null
  try {
    client = createRedisClient({ disableOfflineQueue: true })
  } catch (err) {
    logCacheError('Failed to construct Redis client; caching unavailable', err)
    return null
  }
  if (!client) return null

  client.on('error', (err) => {
    logCacheError('Redis error; caching unavailable', err)
  })

  // node-redis emits 'end' once its own reconnectStrategy gives up (here, after
  // 3 attempts — see reconnectStrategy above) and the client will never
  // reconnect on its own. Without this, the singleton below would keep handing
  // out that permanently-dead client for the rest of the process lifetime —
  // every request would pay the Redis error path and silently fall back to the
  // in-process memory store forever instead of retrying Redis. Clearing the
  // cached client/init-promise here lets the next `getRedis()` call build a
  // fresh connection instead.
  client.on('end', () => {
    if (globalThis.__responseCache_redis === client) {
      globalThis.__responseCache_redis = undefined
      globalThis.__responseCache_initPromise = undefined
    }
  })

  try {
    await client.connect()
  } catch (err) {
    logCacheError('Failed to connect to Redis; caching unavailable', err)
    globalThis.__responseCache_redis = null
    globalThis.__responseCache_initPromise = undefined
    return null
  }

  return client
}

async function getRedis(): Promise<RedisClientType | null> {
  if (globalThis.__responseCache_redis !== undefined) {
    const existing = globalThis.__responseCache_redis
    if (existing && existing.isReady) return existing
    if (existing) {
      if (existing.isOpen) return null
      globalThis.__responseCache_redis = undefined
      globalThis.__responseCache_initPromise = undefined
    }
    if (existing === null && (!redisConfigured() || Date.now() < redisRetryAt)) return null
    if (existing === null) globalThis.__responseCache_initPromise = undefined
  }
  if (!globalThis.__responseCache_initPromise) {
    globalThis.__responseCache_initPromise = initRedis()
      .then((c) => {
        globalThis.__responseCache_redis = c
        if (!c) redisRetryAt = Date.now() + ERROR_LOG_THROTTLE_MS
        return c
      })
      .catch(error => {
        globalThis.__responseCache_redis = null
        globalThis.__responseCache_initPromise = undefined
        redisRetryAt = Date.now() + ERROR_LOG_THROTTLE_MS
        throw error
      })
  }
  return globalThis.__responseCache_initPromise
}

// ---------------------------------------------------------------------------
// Store primitives
// ---------------------------------------------------------------------------

function memoryGet(key: string): string | null {
  const store = globalThis.__responseCache_memory!
  const hit = store.get(key)
  if (!hit) return null
  if (hit.expiresAt <= Date.now()) {
    store.delete(key)
    return null
  }
  return hit.value
}

function memorySet(key: string, value: string, ttlSeconds: number): void {
  const store = globalThis.__responseCache_memory!
  // Bound growth: drop the oldest insertion when full (Map preserves order).
  if (store.size >= MAX_MEMORY_KEYS && !store.has(key)) {
    const oldest = store.keys().next()
    if (!oldest.done) store.delete(oldest.value)
  }
  store.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1_000 })
}

// Each prefix has a revision shared by all query variants. Unique revisions on
// recreation avoid ABA after expiration/eviction without unbounded tombstones.
function scopeBase(key: string): string {
  const match = /^sc1\|(?:[a-f0-9]{32}|public)\|(\d+):/.exec(key)
  if (!match) return key
  return key.slice(0, match[0].length + Number(match[1]))
}

function storeKeys(key: string): { revision: string; data: string } {
  const digest = createHash('sha256').update(scopeBase(key)).digest('hex')
  // Both keys share a Redis Cluster hash slot for atomic scripts.
  const base = `${REDIS_NAMESPACE}{${digest}}`
  return { revision: `${base}:revision`, data: `${base}:${createHash('sha256').update(key).digest('hex')}` }
}

const READ_SNAPSHOT = `
local revision = redis.call('GET', KEYS[1])
if not revision then
  revision = ARGV[1]
  redis.call('SET', KEYS[1], revision, 'EX', ARGV[2])
end
return {revision, redis.call('GET', KEYS[2]) or ''}
`

const PUBLISH_IF_CURRENT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
return 1
`

interface CacheSnapshot {
  revision: string
  stored: string | null
  redis: RedisClientType | null
}

async function readSnapshot(key: string): Promise<CacheSnapshot> {
  const redis = await getRedis()
  const keys = storeKeys(key)
  if (redis) {
    const result = await redis.withCommandOptions({ timeout: 5_000 }).eval(READ_SNAPSHOT, {
      keys: [keys.revision, keys.data],
      arguments: [randomUUID(), String(MAX_TTL_SECONDS)],
    })
    if (!Array.isArray(result) || typeof result[0] !== 'string' || typeof result[1] !== 'string') {
      throw new Error('Invalid cache snapshot')
    }
    return { revision: result[0], stored: result[1] || null, redis }
  }
  if (redisConfigured()) throw new Error('Shared cache unavailable')
  let revision = memoryGet(keys.revision)
  if (!revision) {
    revision = randomUUID()
    memorySet(keys.revision, revision, MAX_TTL_SECONDS)
  }
  return { revision, stored: memoryGet(keys.data), redis: null }
}

// ---------------------------------------------------------------------------
// Core
// ---------------------------------------------------------------------------

/**
 * Read-through cache with single-flight de-duplication.
 *
 * Fail-safe by construction — returns `fn()` uncached when the key is not
 * caller-scoped, when the cache is switched off, when the payload is not
 * JSON-serializable, when it exceeds `MAX_ENTRY_BYTES`, or when the store errors.
 * Rejections are never cached.
 */
async function readThrough<T>(key: string, fn: () => Promise<T>, ttlSeconds: number): Promise<T> {
  // THE GATE: unscoped keys are never cached, preserving the previous
  // pass-through behavior for every call site that has not opted in.
  if (cacheDisabled() || !isScopedKey(key) || !Number.isFinite(ttlSeconds) || ttlSeconds <= 0) return fn()

  let snapshot: CacheSnapshot
  try {
    snapshot = await readSnapshot(key)
    if (snapshot.stored !== null) {
      const hit = JSON.parse(snapshot.stored) as { revision?: string; value?: T }
      if (hit.revision === snapshot.revision) return hit.value as T
    }
  } catch (err) {
    logCacheError('Cache read failed, executing uncached', err)
    return fn()
  }

  // Collapse concurrent identical requests onto one upstream call. Keyed by the
  // caller-scoped key, so this can never merge two different admins' requests.
  const inflight = globalThis.__responseCache_inflight!
  const flightKey = `${key}|revision=${snapshot.revision}`
  const pending = inflight.get(flightKey) as Promise<T> | undefined
  if (pending) return pending
  if (inflight.size >= MAX_MEMORY_KEYS) return fn()

  const promise = (async () => {
    const value = await fn()

    // Only persist round-trippable values. `undefined` has no JSON form, and a
    // value whose shape changes through JSON would corrupt later reads.
    if (value !== undefined) {
      try {
        await persistEntry(snapshot, key, value, ttlSeconds)
      } catch (err) {
        logCacheError('Cache write skipped', err)
      }
    }

    return value
  })()

  inflight.set(flightKey, promise)
  try {
    return await promise
  } finally {
    if (inflight.get(flightKey) === promise) inflight.delete(flightKey)
  }
}

/** Publishes a value under the snapshot's revision; a concurrent invalidation fences it out. */
async function persistEntry(snapshot: CacheSnapshot, key: string, value: unknown, ttlSeconds: number): Promise<void> {
  const serialized = JSON.stringify({ revision: snapshot.revision, value })
  if (serialized === undefined || Buffer.byteLength(serialized, 'utf8') > MAX_ENTRY_BYTES) return
  const keys = storeKeys(key)
  const ttl = Math.min(MAX_TTL_SECONDS, Math.ceil(ttlSeconds))
  if (snapshot.redis) {
    await snapshot.redis.withCommandOptions({ timeout: 5_000 }).eval(PUBLISH_IF_CURRENT, {
      keys: [keys.revision, keys.data],
      arguments: [snapshot.revision, serialized, String(ttl)],
    })
  } else if (memoryGet(keys.revision) === snapshot.revision) {
    memorySet(keys.data, serialized, ttl)
  }
}

/**
 * Read a value stored with `writeCachedValue`, without a loader. Returns
 * `undefined` for an unscoped key, a missing or expired entry, a disabled
 * cache, or a store error, so callers must treat the store as best effort.
 */
export async function readCachedValue<T>(key: string): Promise<T | undefined> {
  if (cacheDisabled() || !isScopedKey(key)) return undefined
  try {
    const snapshot = await readSnapshot(key)
    if (snapshot.stored === null) return undefined
    const hit = JSON.parse(snapshot.stored) as { revision?: string; value?: T }
    return hit.revision === snapshot.revision ? hit.value : undefined
  } catch (err) {
    logCacheError('Cache read failed', err)
    return undefined
  }
}

/**
 * Store a value for `ttlSeconds` under a caller-scoped key, replacing any
 * earlier value. Returns false when nothing was stored (unscoped key, disabled
 * cache, oversized value, or a store error). Use for small state that should
 * outlive a process, such as a provider throttle deadline; use the `cache*`
 * read-through helpers for data fetched on demand.
 */
export async function writeCachedValue(key: string, value: unknown, ttlSeconds: number): Promise<boolean> {
  if (cacheDisabled() || !isScopedKey(key) || !Number.isFinite(ttlSeconds) || ttlSeconds <= 0) return false
  try {
    const snapshot = await readSnapshot(key)
    await persistEntry(snapshot, key, value, ttlSeconds)
    return true
  } catch (err) {
    logCacheError('Cache write skipped', err)
    return false
  }
}

// ---------------------------------------------------------------------------
// Public cache helpers
// ---------------------------------------------------------------------------

/**
 * Cache a function with 1 minute TTL
 * Ideal for: Security alerts, real-time data
 *
 * Caches only when `key` came from `scopeCacheKey()`; otherwise passes through.
 */
export function cache1min<T>(
  key: string,
  fn: () => Promise<T>,
  _additionalTags?: string[]
): Promise<T> {
  return readThrough(key, fn, 60)
}

/**
 * Cache a function with 2 minute TTL
 * Ideal for: Service health, sign-in logs
 *
 * Caches only when `key` came from `scopeCacheKey()`; otherwise passes through.
 */
export function cache2min<T>(
  key: string,
  fn: () => Promise<T>,
  _additionalTags?: string[]
): Promise<T> {
  return readThrough(key, fn, 120)
}

/**
 * Cache a function with 5 minute TTL
 * Ideal for: Users, groups, devices
 *
 * Caches only when `key` came from `scopeCacheKey()`; otherwise passes through.
 */
export function cache5min<T>(
  key: string,
  fn: () => Promise<T>,
  _additionalTags?: string[]
): Promise<T> {
  return readThrough(key, fn, 300)
}

/**
 * Cache a function with 10 minute TTL
 * Ideal for: Azure resources, Power Platform environments
 *
 * Caches only when `key` came from `scopeCacheKey()`; otherwise passes through.
 */
export function cache10min<T>(
  key: string,
  fn: () => Promise<T>,
  _additionalTags?: string[]
): Promise<T> {
  return readThrough(key, fn, 600)
}

/**
 * Cache a function with 1 hour TTL
 * Ideal for: Licensing, service principals, app registrations
 *
 * Caches only when `key` came from `scopeCacheKey()`; otherwise passes through.
 */
export function cache1hour<T>(
  key: string,
  fn: () => Promise<T>,
  _additionalTags?: string[]
): Promise<T> {
  return readThrough(key, fn, 3600)
}

/**
 * Cache a function with custom TTL
 *
 * Caches only when `key` came from `scopeCacheKey()`; otherwise passes through.
 */
export function cacheCustom<T>(
  key: string,
  fn: () => Promise<T>,
  options: CacheOptions
): Promise<T> {
  return readThrough(key, fn, options.revalidate)
}

/**
 * Generate cache key from request parameters
 * Example: generateCacheKey('users', { top: 50, filter: 'displayName' })
 * Returns: 'users:top=50:filter=displayName'
 *
 * On its own this produces an UNSCOPED key, which is never cached. Wrap it with
 * `scopeCacheKey()` to opt a route into caching.
 */
export function generateCacheKey(
  prefix: string,
  params?: Record<string, string | number | boolean | null | undefined>
): string {
  if (!params || Object.keys(params).length === 0) {
    return prefix
  }

  const sortedParams = Object.keys(params)
    .filter(key => params[key] !== undefined && params[key] !== null)
    .sort()
    .map(key => `${encodeURIComponent(key)}=${encodeURIComponent(String(params[key]))}`)
    .join(':')

  return `${prefix}:${sortedParams}`
}

/**
 * Resolve the tenant this deployment authenticates against. Delegated calls all
 * run in the home tenant, so this qualifies keys without needing a `tenantId`
 * claim on the session (which `Session['user']` does not currently carry).
 *
 * Read from env directly rather than importing the tenant registry, which does
 * file-backed IO and locking that has no place on a cache-key hot path.
 */
function homeTenantId(): string {
  return (
    process.env.HOME_TENANT_ID ||
    process.env.AUTH_AZURE_AD_TENANT_ID ||
    process.env.AZURE_TENANT_ID ||
    ''
  )
}

/**
 * Derive the caller-binding component of a scoped key. Returns `null` when the
 * caller cannot be identified, which is what makes the key unscoped (and so
 * uncacheable).
 */
function scopeDigest(
  session: { user?: { id?: string | null; objectId?: string | null; email?: string | null; tenantId?: string | null; resourceTenantId?: string | null } } | null
): string | null {
  // The verified object ID identifies the caller; an email is only a fallback label.
  const caller = session?.user?.id || session?.user?.objectId || session?.user?.email || ''
  if (!caller) return null

  const tenant = session?.user?.tenantId || homeTenantId()
  const resourceTenant = session?.user?.resourceTenantId || tenant
  // NUL separator: cannot appear in an oid or UPN, so distinct (tenant, caller)
  // pairs can never collapse into the same digest.
  return createHash('sha256')
    .update(`${tenant}\u0000${resourceTenant}\u0000${caller}`)
    .digest('hex')
    .slice(0, 32)
}

/**
 * Bind a cache key to the calling admin. **This is the only way to enable
 * caching** — the `cache*()` helpers pass through any key this did not produce.
 *
 *   const key = scopeCacheKey('users:groups', session, { userId })
 *   const data = await cache5min(key, () => graph.api(...).get())
 *
 * The tenant and caller are hashed into the key rather than embedded verbatim,
 * so admin email addresses never appear in Redis keys (they would otherwise be
 * exposed through `KEYS`, `SLOWLOG`, and cache monitoring).
 *
 * If the caller cannot be identified — no session, or a session with neither an
 * id nor an email — this deliberately returns an UNSCOPED key. The result still
 * works as an identifier but will never be cached, so an unauthenticated or
 * unidentifiable request can neither read nor poison another admin's entry.
 */
export function scopeCacheKey(
  prefix: string,
  session: { user?: { id?: string | null; objectId?: string | null; email?: string | null; tenantId?: string | null; resourceTenantId?: string | null } } | null,
  params?: Record<string, string | number | boolean | null | undefined>
): string {
  const digest = scopeDigest(session)
  if (!digest) {
    // Fail safe: unidentifiable caller ⇒ unscoped key ⇒ never cached.
    return generateCacheKey(prefix, params)
  }

  // Length-prefix the resource name so untrusted filter text cannot masquerade
  // as scope metadata or make one caller's invalidation affect another caller.
  return generateCacheKey(`${SCOPED_PREFIX}${digest}|${prefix.length}:${prefix}`, params)
}

/**
 * Bind a cache key to **public, tenant-independent** data so it can be shared
 * across every caller.
 *
 * This is the one sanctioned way to cache without `scopeCacheKey()`, and it is
 * deliberately narrow. Use it **only** when the upstream response cannot vary by
 * tenant, by caller, or by any delegated permission — that is, when the route
 * fetches a public internet endpoint using no tenant or user input.
 *
 * Qualifying examples, all currently in use:
 *   - `services.nvd.nist.gov` CVE lookups, keyed by CVE ID
 *   - `api.msrc.microsoft.com` security update / CVRF documents, keyed by ID
 *   - `microsoft.com/releasecommunications` Azure and Microsoft 365 RSS feeds
 *
 * These routes still authenticate before calling out — only a signed-in admin
 * can trigger the fetch — but the *response* is identical for everyone, so a
 * shared entry cannot disclose anything the caller was not entitled to.
 *
 * **Do not reach for this to "make caching work".** If a response depends on the
 * caller's token, their RBAC, or the tenant, it must use `scopeCacheKey()`. A
 * flat key that passes through uncached is a latency problem; a globally shared
 * key holding tenant data is a cross-tenant disclosure. The `sc1|` marker is
 * emitted here as well, so anything wrongly routed through this function *will*
 * be cached and shared — which is exactly why the bar is "no tenant dimension
 * anywhere in the request", not "no tenant dimension in the key".
 *
 * The `reason` argument is required and is not used at runtime. It exists so the
 * justification lives at the call site, where a reviewer sees it.
 */
export function globalCacheKey(
  prefix: string,
  reason: string,
  params?: Record<string, string | number | boolean | null | undefined>
): string {
  if (!reason) {
    throw new Error('globalCacheKey: a reason is required to document why this data is tenant-independent')
  }
  return generateCacheKey(`${SCOPED_PREFIX}public|${prefix.length}:${prefix}`, params)
}

/**
 * Report whether a key would actually be cached. Exported so route tests can
 * assert a key is caller-scoped without reaching into module internals.
 */
export function isCacheableKey(key: string): boolean {
  return !cacheDisabled() && isScopedKey(key)
}

/**
 * Invalidate an entry and its prefix's query variants immediately.
 *
 * Call this from a write handler after a successful mutation, passing the exact
 * key its read handler uses — `scopeCacheKey()` is deterministic, so recomputing
 * it with the same prefix, session, and params yields the same key.
 *
 *   const key = scopeCacheKey('admin:sharepoint:settings', session)
 *   await invalidateCache(key)   // after a successful PATCH
 *
 * Returns false when shared invalidation could not be acknowledged. A confirmed
 * provider write must remain successful, with a separate freshness warning.
 * Revision checks fence old fills across replicas using the same Redis store.
 * Without Redis, the guarantee is per process only. During a Redis outage reads
 * bypass caching; an unacknowledged invalidation is NOT a freshness guarantee.
 *
 * Note this clears entries for the *calling* admin only, which is the correct
 * granularity here — entries are caller-scoped, and another admin's entry simply
 * expires on its own TTL. `revalidateTag()` does NOT work against this store;
 * cache tags are not honored (see `CacheOptions.tags`).
 */
export async function invalidateCache(key: string): Promise<boolean> {
  if (!isScopedKey(key)) return true
  const keys = storeKeys(key)
  try {
    const redis = await getRedis()
    if (redis) {
      await redis.withCommandOptions({ timeout: 5_000 }).set(keys.revision, randomUUID(), { EX: MAX_TTL_SECONDS })
    } else {
      if (redisConfigured()) throw new Error('Shared cache unavailable')
      memorySet(keys.revision, randomUUID(), MAX_TTL_SECONDS)
    }
    return true
  } catch (err) {
    logCacheError('Invalidation failed; freshness is not confirmed', err)
    return false
  }
}

/**
 * Honor a client "Refresh" (`?refresh=true`) for a read-through cache call.
 *
 * Pass the key from `scopeCacheKey()` and wrap the result:
 *
 *   cache10min(await keyForRefresh(scopeCacheKey('intune:x', session), forceRefresh), load)
 *
 * When `forceRefresh` is set, the calling admin's entry is dropped first so the
 * read-through misses, reads the provider, and republishes the fresh result. If
 * the drop is not acknowledged, an empty (unscoped) key is returned so the read
 * bypasses the cache instead of serving a possibly stale entry.
 */
export async function keyForRefresh(key: string, forceRefresh: boolean): Promise<string> {
  if (!forceRefresh) return key
  return (await invalidateCache(key)) ? key : ''
}

/** True when the request carries the `?refresh=true` cache-bypass query parameter. */
export function isRefreshRequest(request: { url: string }): boolean {
  return new URL(request.url).searchParams.get('refresh') === 'true'
}

/**
 * Drop every cached entry for one prefix belonging to the calling admin,
 * regardless of query parameters.
 *
 * Use this after a successful mutation when the read side caches several
 * parameter combinations and the write handler cannot know which are populated
 * — e.g. a DELETE on one resource invalidates both the list and detail reads:
 *
 *   await invalidateCacheScope('azure:deployment-stacks', session)
 *
 * Only the calling admin's entries are removed. Another admin's entries are
 * left to expire on their own TTL, which is intentional: they were produced
 * under different RBAC and there is no safe way to enumerate callers.
 *
 * No-op when the caller is unidentifiable, since nothing was cached for them.
 */
export async function invalidateCacheScope(
  prefix: string,
  session: { user?: { id?: string | null; email?: string | null; tenantId?: string | null; resourceTenantId?: string | null } } | null
): Promise<boolean> {
  const digest = scopeDigest(session)
  if (!digest) return true
  return invalidateCache(scopeCacheKey(prefix, session))
}

/** Invalidate related read models without dropping caller/tenant isolation. */
export async function invalidateCacheScopes(
  prefixes: readonly string[],
  session: Parameters<typeof scopeCacheKey>[1],
): Promise<boolean> {
  const outcomes = await Promise.all(prefixes.map(prefix => invalidateCacheScope(prefix, session)))
  return outcomes.every(Boolean)
}

/** User mutations affect list query variants and user-specific summary reads. */
export function invalidateUserCaches(
  id: string,
  session: Parameters<typeof scopeCacheKey>[1],
): Promise<boolean> {
  return invalidateCacheScopes([
    'users', `users:${id}`, `users:360:${id}`,
    `users:groups:${id}`, `users:licenses:${id}`,
  ], session)
}

/**
 * Bounded in-process TTL cache for routes whose payload is too large for the
 * shared store. It only accepts keys produced by `scopeCacheKey()`: an unscoped
 * key (for example a session with no identifiable caller) is never stored and
 * never served, so a hit can only come from the same caller and tenant.
 */
export function createScopedMemoryCache<T>(ttlMs: number, maxEntries = 100) {
  const entries = new Map<string, { value: T; expiresAt: number }>()
  return {
    get(key: string): T | undefined {
      if (!isCacheableKey(key)) return undefined
      const entry = entries.get(key)
      if (!entry) return undefined
      if (entry.expiresAt <= Date.now()) {
        entries.delete(key)
        return undefined
      }
      return entry.value
    },
    set(key: string, value: T): void {
      if (!isCacheableKey(key)) return
      entries.delete(key)
      entries.set(key, { value, expiresAt: Date.now() + ttlMs })
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value
        if (oldest === undefined) break
        entries.delete(oldest)
      }
    },
    delete(key: string): void {
      entries.delete(key)
    },
    clear(): void {
      entries.clear()
    },
  }
}
/**
 * Cache recommendations by data type
 *
 * | Data Type                | TTL      | Function     |
 * |--------------------------|----------|--------------|
 * | Security alerts          | 1 min    | cache1min    |
 * | Service health           | 2 min    | cache2min    |
 * | Sign-in logs             | 2 min    | cache2min    |
 * | Users/Groups/Devices     | 5 min    | cache5min    |
 * | Azure resources          | 10 min   | cache10min   |
 * | Power Platform envs      | 10 min   | cache10min   |
 * | Licensing                | 1 hour   | cache1hour   |
 * | Service principals       | 1 hour   | cache1hour   |
 * | Application registrations| 1 hour   | cache1hour   |
 */
