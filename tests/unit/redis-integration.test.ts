/**
 * Redis integration test: the portal's Redis code paths over the real Redis
 * protocol, against a REAL redis-server.
 *
 * It is skipped unless PORTAL360_TEST_REDIS_URL is set, so `pnpm test` stays
 * green on machines without Redis. CI runs it against a `redis` service
 * container (.github/workflows/redis-integration.yml). It deliberately does not
 * read REDIS_URL, and it refuses any host other than loopback, so it can never
 * be pointed at a developer's or an operator's real cache by accident.
 *
 * What it proves against a real server: the real client connects, the health
 * probe's canary round trip works and cleans up after itself, a session stored
 * by one "process" is readable by the next after a simulated restart and
 * carries a 24 hour TTL, sign-out deletes it, an unreachable server and a
 * server that demands a password are reported with the right safe category.
 * What it does not prove: Entra ID token authentication, TLS to Azure Cache for
 * Redis, or the Redis server's own persistence across its restarts.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const url = process.env.PORTAL360_TEST_REDIS_URL?.trim() ?? ''
const loopback = (() => {
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)
  } catch {
    return false
  }
})()
const enabled = url !== '' && loopback

const TOKENS = { accessToken: 'integration-access', refreshToken: 'integration-refresh', authProvider: 'azure-ad' }
const THROWAWAY_PASSWORD = 'ci-only-throwaway-password'
const SLOW = 20_000

type Modules = Awaited<ReturnType<typeof freshModules>>

async function freshModules() {
  vi.resetModules()
  globalThis.__tokenStore_instance = undefined
  globalThis.__tokenStore_memoryMap = undefined
  const client = await import('@/lib/redis/client')
  client._resetRedisClientForTests()
  return {
    client,
    probes: await import('@/lib/storageHealth/probes'),
    tokenStore: (await import('@/lib/tokenStore')).tokenStore,
  }
}

async function direct(password?: string) {
  const { createClient } = await import('@redis/client')
  const connection = createClient({ url, ...(password ? { password } : {}) })
  await connection.connect()
  return connection
}

/** Ends the portal's own shared connection, including one that is still retrying. */
async function closeSharedClient(modules: Modules) {
  const shared = (globalThis as { __portal360RedisConnection?: { client?: { isReady: boolean; isOpen: boolean; quit(): Promise<unknown>; destroy(): void } } })
    .__portal360RedisConnection?.client
  if (shared?.isReady) await shared.quit().catch(() => undefined)
  else if (shared?.isOpen) shared.destroy()
  modules.client._resetRedisClientForTests()
}

describe('Redis integration configuration', () => {
  it('refuses to run against anything but loopback', () => {
    if (url) expect(loopback, 'PORTAL360_TEST_REDIS_URL must point at localhost').toBe(true)
  })

  // CI sets this so a missing service container fails the job instead of skipping every test.
  it.runIf(process.env.PORTAL360_REQUIRE_REDIS_INTEGRATION === '1')('is not skipped when the job requires it', () => {
    expect(enabled).toBe(true)
  })
})

describe.skipIf(!enabled)('against a real redis-server', () => {
  beforeAll(() => {
    vi.stubEnv('NODE_ENV', 'test')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.stubEnv('NODE_ENV', 'test')
  })

  it('passes the health probe and leaves no canary key behind', async () => {
    vi.stubEnv('REDIS_URL', url)
    const modules = await freshModules()
    const result = await modules.probes.probeRedis()
    expect(result).toMatchObject({ id: 'redis', status: 'ok', reason: 'ok' })
    expect(result.latencyMs).toEqual(expect.any(Number))

    const connection = await direct()
    expect(await connection.keys('p360:health:canary:*')).toEqual([])
    await connection.quit()
    await closeSharedClient(modules)
  }, SLOW)

  it('keeps a session across a simulated portal restart, with a 24 hour TTL, and removes it on sign-out', async () => {
    vi.stubEnv('REDIS_URL', url)
    let modules = await freshModules()
    const sessionId = `integration-${Date.now()}`
    await modules.tokenStore.set(sessionId, TOKENS)
    await closeSharedClient(modules)

    modules = await freshModules()
    expect(await modules.tokenStore.get(sessionId)).toMatchObject(TOKENS)
    const connection = await direct()
    const ttl = await connection.ttl(`session:${sessionId}`)
    expect(ttl).toBeGreaterThan(23 * 3600)
    expect(ttl).toBeLessThanOrEqual(24 * 3600)

    await modules.tokenStore.delete(sessionId)
    expect(await connection.exists(`session:${sessionId}`)).toBe(0)
    await connection.quit()
    await closeSharedClient(modules)
  }, SLOW)

  it('reports a server that is not listening as unreachable', async () => {
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1')
    const modules = await freshModules()
    const result = await modules.probes.probeRedis()
    expect(result.status).toBe('unreachable')
    expect(JSON.stringify(result)).not.toContain('127.0.0.1')
    await closeSharedClient(modules)
  }, SLOW)

  it('reports a server that demands a password as unauthorized', async () => {
    const admin = await direct()
    await admin.sendCommand(['CONFIG', 'SET', 'requirepass', THROWAWAY_PASSWORD])
    await admin.quit().catch(() => undefined)
    try {
      vi.stubEnv('REDIS_URL', url)
      const modules = await freshModules()
      const result = await modules.probes.probeRedis()
      expect(result).toMatchObject({ status: 'unauthorized', reason: 'auth_failed' })
      expect(JSON.stringify(result)).not.toContain(THROWAWAY_PASSWORD)
      await closeSharedClient(modules)
    } finally {
      const authed = await direct(THROWAWAY_PASSWORD)
      await authed.sendCommand(['CONFIG', 'SET', 'requirepass', ''])
      await authed.quit()
    }
  }, SLOW)
})
