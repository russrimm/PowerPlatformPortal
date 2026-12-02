import 'server-only'

import { createClient, type RedisClientType } from '@redis/client'
import { EntraIdCredentialsProviderFactory, REDIS_SCOPE_DEFAULT } from '@redis/entraid'

import { logger } from '@/lib/logger'
import { buildRedisCredential } from '@/lib/redis/credential'
import { isRedisEnabledForRuntime } from '@/lib/redisConfig'
import { classifyBackendError } from '@/lib/storageHealth/classify'
import type { StorageReason, StorageStatus } from '@/lib/storageHealth/types'

/**
 * The portal's Redis connection settings and lifecycle, in one place.
 *
 * `createRedisClient()` is the only code that reads Redis env vars and builds a
 * client (Entra ID or connection string). `getRedisClient()` wraps it in a
 * process-wide singleton that recovers on its own: node-redis stops
 * reconnecting after its `reconnectStrategy` gives up and emits `end`, so a
 * cached client would otherwise stay dead for the life of the process. Here the
 * `end` event, or a failed first connect, clears the singleton and the next
 * call builds a fresh client once a short cooldown has passed.
 *
 * Callers must treat `null` as "Redis unavailable right now" and fall back,
 * never as "Redis is not used": a later call can return a live client.
 */

const CONNECT_WAIT_MS = 3_000
const RETRY_COOLDOWN_MS = 10_000
const ERROR_LOG_THROTTLE_MS = 30_000
const MAX_RECONNECT_ATTEMPTS = 10

interface RedisConnectionState {
  client?: RedisClientType
  /** In flight until the first `connect()` settles. */
  attempt?: Promise<void>
  retryAt: number
  everReady: boolean
  lastErrorLog: number
  /** Safe category of the most recent connection failure, cleared once the client is ready. */
  lastFailure?: { reason: StorageReason; status: StorageStatus }
}

declare global {
  var __portal360RedisConnection: RedisConnectionState | undefined
}

function state(): RedisConnectionState {
  return (globalThis.__portal360RedisConnection ??= { retryAt: 0, everReady: false, lastErrorLog: 0 })
}

function logFailure(message: string, err?: unknown): void {
  const s = state()
  if (err !== undefined) s.lastFailure = classifyBackendError(err)
  const now = Date.now()
  if (now - s.lastErrorLog < ERROR_LOG_THROTTLE_MS) return
  s.lastErrorLog = now
  // Connection errors can embed credential-bearing URLs, so log only the code.
  const code = typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined
  logger.warn(`[Redis] ${message}${code ? ` (${code})` : ''}`)
}

export { isRedisEnabledForRuntime }

/**
 * Build an unconnected client from the environment, or null when Redis is not
 * configured for this runtime. Throws if the client cannot be constructed.
 * `disableOfflineQueue` makes commands fail immediately while disconnected so
 * callers can fall back instead of waiting.
 */
export function createRedisClient(options: { disableOfflineQueue?: boolean } = {}): RedisClientType | null {
  if (!isRedisEnabledForRuntime()) return null

  const redisHost = process.env.AZURE_REDIS_HOST
  const redisUrl = process.env.REDIS_URL || process.env.AZURE_REDIS_CONNECTION_STRING
  const reconnectStrategy = (retries: number) =>
    retries > MAX_RECONNECT_ATTEMPTS ? false : Math.min(retries * 200, 2_000)

  if (redisHost && process.env.AZURE_REDIS_USE_ENTRA_ID === 'true') {
    const provider = EntraIdCredentialsProviderFactory.createForDefaultAzureCredential({
      credential: buildRedisCredential(),
      scopes: REDIS_SCOPE_DEFAULT,
      tokenManagerConfig: {
        expirationRefreshRatio: 0.8,
        retry: { maxAttempts: 3, initialDelayMs: 100, maxDelayMs: 2_000, backoffMultiplier: 2 },
      },
    })
    return createClient({
      url: `rediss://${redisHost}:6380`,
      username: process.env.AZURE_REDIS_USERNAME || 'default',
      pingInterval: 60_000,
      ...(options.disableOfflineQueue ? { disableOfflineQueue: true } : {}),
      socket: { tls: true, connectTimeout: 5_000, reconnectStrategy },
      credentialsProvider: provider,
    }) as RedisClientType
  }

  if (!redisUrl) return null
  return createClient({
    url: redisUrl,
    ...(options.disableOfflineQueue ? { disableOfflineQueue: true } : {}),
    socket: { connectTimeout: 5_000, reconnectStrategy },
  }) as RedisClientType
}

function dropClient(client: RedisClientType): void {
  const s = state()
  if (s.client !== client) return
  s.client = undefined
  s.attempt = undefined
  s.retryAt = Date.now() + RETRY_COOLDOWN_MS
}

function startClient(): void {
  const s = state()
  let client: RedisClientType | null
  try {
    client = createRedisClient({ disableOfflineQueue: true })
  } catch (err) {
    s.retryAt = Date.now() + RETRY_COOLDOWN_MS
    logFailure('Could not create the client; using the in-memory fallback', err)
    return
  }
  if (!client) return

  s.client = client
  client.on('error', (err) => logFailure('Connection error; using the in-memory fallback', err))
  client.on('ready', () => {
    s.everReady = true
    s.lastFailure = undefined
  })
  // `end` means node-redis gave up reconnecting. Without dropping the client,
  // every later call would reuse a connection that can never recover.
  client.on('end', () => dropClient(client))

  s.attempt = client.connect().then(
    () => {
      if (s.client === client) s.attempt = undefined
    },
    (err) => {
      logFailure('Could not connect; using the in-memory fallback', err)
      try {
        if (client.isOpen) client.destroy()
      } catch {
        // The client is being discarded.
      }
      dropClient(client)
    },
  )
}

/**
 * The shared client when it is connected, otherwise null. Never throws. The
 * first call after startup waits up to a few seconds for the initial
 * connection; after that an unavailable Redis returns immediately.
 */
export async function getRedisClient(): Promise<RedisClientType | null> {
  if (!isRedisEnabledForRuntime()) return null
  const s = state()

  if (s.client?.isReady) return s.client

  if (!s.client && Date.now() >= s.retryAt) startClient()

  const pending = s.attempt
  if (pending) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      pending,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CONNECT_WAIT_MS)
      }),
    ])
    clearTimeout(timer)
  }

  return s.client?.isReady ? s.client : null
}

/** Synchronous readiness for diagnostics; does not start a connection. */
export function isRedisClientReady(): boolean {
  return globalThis.__portal360RedisConnection?.client?.isReady === true
}

/** True once this process has held a working connection. */
export function hasRedisBeenReady(): boolean {
  return globalThis.__portal360RedisConnection?.everReady === true
}

/** Safe category of the latest connection failure, for health reports. Never carries error text. */
export function getRedisLastFailure(): { reason: StorageReason; status: StorageStatus } | undefined {
  return globalThis.__portal360RedisConnection?.lastFailure
}

/** Exposed for tests. */
export function _resetRedisClientForTests(): void {
  globalThis.__portal360RedisConnection = undefined
}
