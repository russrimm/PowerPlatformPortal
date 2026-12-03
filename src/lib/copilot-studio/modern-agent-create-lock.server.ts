import 'server-only'

import { getRedisClient } from '@/lib/redis/client'

/**
 * One agent creation in flight per signed-in person and tenant. The lock is
 * taken before anything is uploaded and kept until the import reaches a final
 * state, so a second click, a second tab, or a refresh cannot submit a second
 * import. It holds the operation handle, which lets another tab resume the
 * same import instead of starting a new one.
 *
 * Uses Redis when configured and falls back to process memory, like the shared
 * rate limiter. The lock expires on its own, so a crashed request cannot block
 * a person forever.
 */

export const CREATE_LOCK_TTL_SECONDS = 20 * 60

declare global {
  // eslint-disable-next-line no-var
  var __modernAgentCreateLocks: Map<string, { value: string; expiresAt: number }> | undefined
}

const memory = () => (globalThis.__modernAgentCreateLocks ??= new Map())

export const PENDING_LOCK_VALUE = 'pending'

export function createLockKey(tenantId: string, userId: string): string {
  return `modern-agent-create:${tenantId.toLowerCase()}:${userId.toLowerCase()}`
}

export type LockAttempt = { acquired: true } | { acquired: false; holder: string }

export async function acquireCreateLock(key: string): Promise<LockAttempt> {
  const redis = await getRedisClient()
  if (redis?.isReady) {
    try {
      const result = await redis.set(key, PENDING_LOCK_VALUE, { NX: true, EX: CREATE_LOCK_TTL_SECONDS })
      if (result === 'OK') return { acquired: true }
      return { acquired: false, holder: (await redis.get(key)) ?? PENDING_LOCK_VALUE }
    } catch {
      // Falls through to the per-process lock, which is weaker across replicas.
    }
  }
  const store = memory()
  const now = Date.now()
  const held = store.get(key)
  if (held && held.expiresAt > now) return { acquired: false, holder: held.value }
  store.set(key, { value: PENDING_LOCK_VALUE, expiresAt: now + CREATE_LOCK_TTL_SECONDS * 1000 })
  return { acquired: true }
}

/** Records the operation handle so a refresh or another tab can resume it. */
export async function setCreateLockHolder(key: string, value: string): Promise<void> {
  const redis = await getRedisClient()
  if (redis?.isReady) {
    try {
      await redis.set(key, value, { EX: CREATE_LOCK_TTL_SECONDS })
      return
    } catch {
      // Memory below keeps the in-process guard intact.
    }
  }
  memory().set(key, { value, expiresAt: Date.now() + CREATE_LOCK_TTL_SECONDS * 1000 })
}

export async function releaseCreateLock(key: string): Promise<void> {
  const redis = await getRedisClient()
  if (redis?.isReady) await redis.del(key).catch(() => undefined)
  memory().delete(key)
}

export async function readCreateLockHolder(key: string): Promise<string | null> {
  const redis = await getRedisClient()
  if (redis?.isReady) {
    try {
      const value = await redis.get(key)
      if (value) return value
    } catch {
      // Memory below is the fallback.
    }
  }
  const held = memory().get(key)
  return held && held.expiresAt > Date.now() ? held.value : null
}
