/**
 * Token Store - Abstraction for storing OAuth tokens
 * Uses the shared Redis client (src/lib/redis/client.ts) when configured and an
 * in-memory Map otherwise. The Redis connection recovers on its own after an
 * outage; this store never switches itself off permanently.
 */

import type { RedisClientType } from '@redis/client'

import { logger } from '@/lib/logger'
import { getRedisClient, isRedisClientReady, isRedisEnabledForRuntime } from '@/lib/redis/client'
import { clearSessionRevocation, markSessionRevoked } from '@/lib/sessionCookieIdentity'
import { noteRedisBackedMode, recordStorageFailure, recordStorageSuccess } from '@/lib/storageHealth/stateTracker'
import { classifyBackendError } from '@/lib/storageHealth/classify'
import type { SessionAuthBinding } from './sessionAuthBinding'

export interface TokenData {
  accessToken?: string
  idToken?: string
  refreshToken?: string
  expiresAt?: number
  authProvider?: string
  authBinding?: SessionAuthBinding
}

// Store in globalThis to survive Next.js Turbopack module reloads
// This is critical for dev mode where modules are frequently hot-reloaded
declare global {
  var __tokenStore_memoryMap: Map<string, TokenData> | undefined
  var __tokenStore_instance: TokenStore | undefined
}

// Initialize global store if it doesn't exist
if (!globalThis.__tokenStore_memoryMap) {
  globalThis.__tokenStore_memoryMap = new Map<string, TokenData>()
}

// Use the global store
const globalMemoryStore = globalThis.__tokenStore_memoryMap

// Maximum number of entries in the in-memory store before the oldest is evicted.
// Override via MAX_MEMORY_STORE_SIZE env var.
const MAX_MEMORY_STORE_SIZE = parseInt(process.env.MAX_MEMORY_STORE_SIZE ?? '500', 10)
const MAX_PENDING_DELETES = 1000

function cloneTokens(tokens: TokenData | null): TokenData | null {
  return tokens ? { ...tokens } : null
}

class TokenStore {
  private memoryStore: Map<string, TokenData> = globalMemoryStore // Use global store
  // Sessions deleted while Redis was unreachable. Without this, a sign-out during
  // an outage would leave the Redis entry behind and the session would be
  // readable again once Redis recovered.
  private pendingDeletes = new Map<string, number>()
  private inflightGets = new Map<string, Promise<TokenData | null>>()
  private lastErrorLog = 0
  private errorLogThrottle = 30000 // Only log errors every 30 seconds

  constructor() {
    // Start connecting early so the first sign-in doesn't wait on the handshake.
    // getRedisClient() never throws and returns null when Redis is not
    // configured or this is local development.
    void getRedisClient()
  }

  private async redis(): Promise<RedisClientType | null> {
    const client = await getRedisClient()
    // Makes a silent switch to process memory visible in diagnostics and logs, once per change.
    noteRedisBackedMode('sessions', client !== null)
    return client
  }

  private warn(message: string, error: unknown): void {
    if (Date.now() - this.lastErrorLog <= this.errorLogThrottle) return
    this.lastErrorLog = Date.now()
    // Redis errors can embed credential-bearing URLs and host names, so only a reason code is logged.
    logger.warn(`[TokenStore] ${message} (${classifyBackendError(error).reason})`)
  }

  /** Retries deletes that could not reach Redis. Returns true when none remain for the session. */
  private async flushPendingDelete(sessionId: string, redis: RedisClientType | null): Promise<boolean> {
    if (!this.pendingDeletes.has(sessionId)) return true
    if (!redis) return false
    try {
      await redis.del(`session:${sessionId}`)
      this.pendingDeletes.delete(sessionId)
      return true
    } catch (error) {
      this.warn('Could not complete a pending sign-out delete', error)
      return false
    }
  }

  async set(sessionId: string, tokens: TokenData): Promise<void> {
    // Default expiresAt to 24 hours from now when not provided
    const tokensWithExpiry: TokenData = {
      ...tokens,
      expiresAt: tokens.expiresAt ?? Date.now() + 24 * 60 * 60 * 1000,
    }

    // Always set in memory store as fallback
    this.memoryStore.set(sessionId, tokensWithExpiry)
    this.inflightGets.delete(sessionId)
    clearSessionRevocation(sessionId)

    // Insertion-order eviction: remove the oldest entry when the store exceeds its max size
    if (this.memoryStore.size > MAX_MEMORY_STORE_SIZE) {
      const oldestKey = this.memoryStore.keys().next().value
      if (oldestKey !== undefined) {
        this.memoryStore.delete(oldestKey)
      }
    }

    const redis = await this.redis()
    if (!redis) return
    try {
      // Also store in Redis with 24-hour TTL
      await redis.setEx(`session:${sessionId}`, 24 * 60 * 60, JSON.stringify(tokensWithExpiry))
      recordStorageSuccess('sessions')
    } catch (error) {
      // One failed write must not disable Redis; the next call tries again.
      recordStorageFailure('sessions', error)
      this.warn('Error storing tokens in Redis (using memory fallback)', error)
    }
  }

  async get(sessionId: string): Promise<TokenData | null> {
    // Parallel requests from one session (a page fans out into many API calls, and
    // each runs auth() plus a token lookup) share a single store read. The entry is
    // dropped on set/delete so a read that started before a sign-out or rotation is
    // never joined by a read issued after it.
    const pending = this.inflightGets.get(sessionId)
    if (pending) return cloneTokens(await pending)

    const read = this.read(sessionId)
    this.inflightGets.set(sessionId, read)
    try {
      return cloneTokens(await read)
    } finally {
      if (this.inflightGets.get(sessionId) === read) this.inflightGets.delete(sessionId)
    }
  }

  private async read(sessionId: string): Promise<TokenData | null> {
    const redis = await this.redis()

    if (this.pendingDeletes.has(sessionId)) {
      this.memoryStore.delete(sessionId)
      if (!(await this.flushPendingDelete(sessionId, redis))) return null
    }

    try {
      if (redis) {
        const data = await redis.get(`session:${sessionId}`)
        if (data) {
          const parsed = JSON.parse(data) as TokenData
          // Enforce TTL on read so an expired entry can't be served.
          if (parsed.expiresAt && parsed.expiresAt < Date.now()) {
            await this.delete(sessionId)
            return null
          }
          // Also update memory store for future fallback
          this.memoryStore.set(sessionId, parsed)
          return parsed
        }
        // Not in Redis, check memory store as fallback
      }

      // Use memory store (either Redis not available or token not in Redis)
      const memResult = this.memoryStore.get(sessionId) || null
      if (memResult && memResult.expiresAt && memResult.expiresAt < Date.now()) {
        this.memoryStore.delete(sessionId)
        return null
      }
      return memResult
    } catch (error) {
      this.warn('Error retrieving tokens', error)
      // In production, fail closed when a connected Redis errors on a read:
      // serving stale in-memory tokens from a single instance breaks logout
      // semantics and risks token reuse after explicit sign-out elsewhere.
      if (process.env.NODE_ENV === 'production' && redis) {
        return null
      }
      return this.memoryStore.get(sessionId) || null
    }
  }

  async delete(sessionId: string): Promise<void> {
    // Always delete from memory store too
    this.memoryStore.delete(sessionId)
    this.inflightGets.delete(sessionId)
    // Let the proxy stop granting this session the authenticated rate limit now.
    markSessionRevoked(sessionId)

    const redis = await this.redis()
    let removedFromRedis = false
    if (redis) {
      try {
        await redis.del(`session:${sessionId}`)
        removedFromRedis = true
      } catch (error) {
        this.warn('Error deleting tokens from Redis', error)
      }
    }

    if (removedFromRedis) {
      this.pendingDeletes.delete(sessionId)
    } else if (isRedisEnabledForRuntime()) {
      if (this.pendingDeletes.size >= MAX_PENDING_DELETES) {
        const oldest = this.pendingDeletes.keys().next().value
        if (oldest !== undefined) this.pendingDeletes.delete(oldest)
      }
      this.pendingDeletes.set(sessionId, Date.now() + 24 * 60 * 60 * 1000)
    }
  }

  /**
   * Cheap liveness probe for request throttling. Returns null when the shared
   * store cannot answer (Redis not configured or unreachable) so the caller can
   * keep its existing verdict instead of treating an outage as a sign-out.
   */
  async isSessionLive(sessionId: string): Promise<boolean | null> {
    if (this.pendingDeletes.has(sessionId)) return false
    const redis = await this.redis()
    if (!redis) return null
    try {
      return (await redis.exists(`session:${sessionId}`)) === 1
    } catch (error) {
      this.warn('Error checking session liveness', error)
      return null
    }
  }

  async has(sessionId: string): Promise<boolean> {
    const redis = await this.redis()
    if (this.pendingDeletes.has(sessionId)) {
      this.memoryStore.delete(sessionId)
      if (!(await this.flushPendingDelete(sessionId, redis))) return false
    }
    try {
      if (redis) {
        const exists = await redis.exists(`session:${sessionId}`)
        return exists === 1
      }
      return this.memoryStore.has(sessionId)
    } catch (error) {
      this.warn('Error checking token existence', error)
      return this.memoryStore.has(sessionId)
    }
  }

  /**
   * Aggregate diagnostics for the admin-only debug endpoint.
   *
   * Returns counts only — never session IDs (jti) or token material, since
   * enumerating active sessions is a recon primitive for impersonation.
   *
   * `memoryStore` is private and is always initialized to the global map, so
   * callers cannot infer the active backend from its presence; that is what
   * `backend` is for.
   */
  stats(): { backend: 'redis' | 'memory'; memoryKeyCount: number } {
    return {
      backend: isRedisClientReady() ? 'redis' : 'memory',
      memoryKeyCount: this.memoryStore.size,
    }
  }

  // Sweep expired entries from the memory store. It also holds a copy of
  // sessions when Redis is configured, so this runs in every mode.
  startCleanupInterval() {
    const timer = setInterval(() => {
      const now = Date.now()
      for (const [key, value] of this.memoryStore.entries()) {
        // Treat missing expiresAt as already expired (shouldn't occur after the
        // set() change, but guard against entries created before this fix)
        const expiry = value.expiresAt ?? 0
        if (expiry < now) {
          this.memoryStore.delete(key)
        }
      }
      for (const [key, expiry] of this.pendingDeletes.entries()) {
        if (expiry < now) this.pendingDeletes.delete(key)
      }
    }, 60 * 60 * 1000) // Clean every hour
    timer.unref?.()
  }
}

// Singleton instance stored globally to survive module reloads
if (!globalThis.__tokenStore_instance) {
  globalThis.__tokenStore_instance = new TokenStore()
  // Start cleanup for in-memory mode
  globalThis.__tokenStore_instance.startCleanupInterval()
}

export const tokenStore = globalThis.__tokenStore_instance
