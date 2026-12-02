/**
 * Token store contract and restart behavior, using the real TokenStore.
 *
 * Redis is replaced by an in-process FAKE at the client boundary (see
 * tests/support/fakeRedis.ts). The store itself, its key names, TTLs and
 * fail-closed rules are the real implementation. A "restart" discards the
 * module and its global in-memory map while the fake server keeps its data,
 * which is how a separate Redis outlives a portal restart.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeRedisClient, FakeRedisServer } from '../support/fakeRedis'

const logs = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }))
const redis = vi.hoisted(() => ({ client: null as unknown }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({ logger: logs }))
vi.mock('@/lib/redis/client', async () => {
  const config = await vi.importActual<typeof import('@/lib/redisConfig')>('@/lib/redisConfig')
  return {
    getRedisClient: async () => redis.client,
    isRedisClientReady: () => redis.client !== null,
    isRedisEnabledForRuntime: config.isRedisEnabledForRuntime,
  }
})

const tokens = { accessToken: 'access-token-value', refreshToken: 'refresh-token-value', authProvider: 'azure-ad' }

async function freshTokenStore() {
  vi.resetModules()
  globalThis.__tokenStore_instance = undefined
  globalThis.__tokenStore_memoryMap = undefined
  const { tokenStore } = await import('@/lib/tokenStore')
  const tracker = await import('@/lib/storageHealth/stateTracker')
  tracker._resetStorageStateForTests()
  return { tokenStore, tracker }
}

beforeEach(() => {
  logs.warn.mockClear()
  logs.info.mockClear()
  redis.client = null
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('REDIS_URL', 'redis://cache.example.test:6379')
  vi.stubEnv('AZURE_REDIS_CONNECTION_STRING', '')
  vi.stubEnv('AZURE_REDIS_HOST', '')
})

afterEach(() => {
  globalThis.__tokenStore_instance = undefined
  globalThis.__tokenStore_memoryMap = undefined
})

describe('token store with a shared Redis', () => {
  it('keeps a session across a portal restart under the namespaced key with a 24 hour TTL', async () => {
    const server = new FakeRedisServer()
    redis.client = new FakeRedisClient(server)
    let { tokenStore } = await freshTokenStore()
    await tokenStore.set('session-1', tokens)
    expect(server.keys()).toEqual(['session:session-1'])
    const ttlMs = server.data.get('session:session-1')!.expiresAt! - Date.now()
    expect(ttlMs).toBeGreaterThan(23.9 * 3600_000)
    expect(ttlMs).toBeLessThanOrEqual(24 * 3600_000)

    redis.client = new FakeRedisClient(server)
    ;({ tokenStore } = await freshTokenStore())
    expect(await tokenStore.get('session-1')).toMatchObject(tokens)
    expect(await tokenStore.get('another-session')).toBeNull()
  })

  it('removes a session everywhere on sign-out', async () => {
    const server = new FakeRedisServer()
    redis.client = new FakeRedisClient(server)
    const { tokenStore } = await freshTokenStore()
    await tokenStore.set('session-1', tokens)
    await tokenStore.delete('session-1')
    expect(server.keys()).toEqual([])
    expect(await tokenStore.get('session-1')).toBeNull()
  })

  it('fails closed in production when Redis errors on a read, rather than serving a stale in-memory copy', async () => {
    const client = new FakeRedisClient()
    redis.client = client
    const { tokenStore } = await freshTokenStore()
    await tokenStore.set('session-1', tokens)
    client.faults = { read: Object.assign(new Error('boom'), { code: 'ECONNRESET' }) }
    expect(await tokenStore.get('session-1')).toBeNull()
  })

  it('does not bring a signed-out session back after an outage ends', async () => {
    const server = new FakeRedisServer()
    const client = new FakeRedisClient(server)
    redis.client = client
    const { tokenStore } = await freshTokenStore()
    await tokenStore.set('session-1', tokens)

    client.faults = { all: Object.assign(new Error('down'), { code: 'ECONNREFUSED' }) }
    await tokenStore.delete('session-1')
    client.faults = {}
    expect(await tokenStore.get('session-1')).toBeNull()
    expect(server.keys()).toEqual([])
  })
})

describe('token store without a usable shared Redis', () => {
  it('loses every session on restart when Redis is not configured', async () => {
    vi.stubEnv('REDIS_URL', '')
    let { tokenStore } = await freshTokenStore()
    await tokenStore.set('session-1', tokens)
    expect(await tokenStore.get('session-1')).toMatchObject(tokens)
    ;({ tokenStore } = await freshTokenStore())
    expect(await tokenStore.get('session-1')).toBeNull()
  })

  it('makes a runtime fallback visible once, with a safe reason, and clears it on recovery', async () => {
    const server = new FakeRedisServer()
    redis.client = null
    const { tokenStore, tracker } = await freshTokenStore()
    for (let i = 0; i < 25; i += 1) await tokenStore.set(`session-${i}`, tokens)

    const warnings = logs.warn.mock.calls.map(call => String(call[0])).filter(line => line.includes('[Storage]'))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('Sessions')
    expect(warnings[0]).toContain('lost on restart')
    expect(warnings[0]).not.toContain('cache.example.test')
    expect(tracker.getObservedStates()).toEqual([
      expect.objectContaining({ component: 'sessions', mode: 'fallback', reason: 'backend_unavailable' }),
    ])

    redis.client = new FakeRedisClient(server)
    await tokenStore.set('session-recovered', tokens)
    expect(tracker.getObservedStates()[0]).toMatchObject({ component: 'sessions', mode: 'primary' })
    expect(server.keys()).toContain('session:session-recovered')
  })

  it('records a write that Redis refuses, with only a reason code', async () => {
    const client = new FakeRedisClient()
    client.faults = { write: Object.assign(new Error('NOPERM user has no permissions on key redis://:pw@host'), { name: 'ErrorReply' }) }
    redis.client = client
    const { tokenStore, tracker } = await freshTokenStore()
    await tokenStore.set('session-1', tokens)
    expect(tracker.getObservedStates()[0]).toMatchObject({ component: 'sessions', failing: true, lastFailureReason: 'write_denied' })
    expect(JSON.stringify(logs.warn.mock.calls)).not.toContain('redis://')
  })
})
