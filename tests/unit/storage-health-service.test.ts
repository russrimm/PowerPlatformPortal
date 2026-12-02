import { beforeEach, describe, expect, it, vi } from 'vitest'

const logs = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({ logger: logs }))

import { buildStoreHealth, STORE_CATALOG } from '@/lib/storageHealth/stores'
import { createStorageHealthService } from '@/lib/storageHealth/service'
import { _resetStorageStateForTests, recordStorageMode } from '@/lib/storageHealth/stateTracker'
import type { BackendHealth, BackendId, StorageStatus, StorageReason } from '@/lib/storageHealth/types'

const SECRET_ENV = {
  NODE_ENV: 'production',
  REDIS_URL: 'redis://:s3cret-password@cache.redis.cache.windows.net:6380',
  COSMOS_DB_ENDPOINT: 'https://myaccount.documents.azure.com:443/',
} as unknown as NodeJS.ProcessEnv

function backend(id: BackendId, status: StorageStatus, reason: StorageReason = status === 'ok' ? 'ok' : 'unexpected_error'): BackendHealth {
  return { id, label: id, status, reason, latencyMs: 5, checkedAt: new Date().toISOString() }
}

const allOk = (): Record<BackendId, BackendHealth> => ({
  redis: backend('redis', 'ok'),
  cosmos: backend('cosmos', 'ok'),
  'app-data': backend('app-data', 'ok'),
  'storage-history': backend('storage-history', 'ok'),
})

const describe_ = (backends: Record<BackendId, BackendHealth>, env: NodeJS.ProcessEnv = SECRET_ENV) =>
  Object.fromEntries(buildStoreHealth({ backends, env, observed: [] }).map(store => [store.id, store]))

beforeEach(() => {
  _resetStorageStateForTests()
  logs.warn.mockClear()
  logs.info.mockClear()
})

describe('store durability descriptions', () => {
  it('says plainly when sessions are durable', () => {
    const stores = describe_(allOk())
    expect(stores.sessions).toMatchObject({ backend: 'redis', durability: 'durable', status: 'ok', headline: 'Redis, healthy' })
    expect(stores['user-settings']).toMatchObject({ backend: 'cosmos', durability: 'durable', headline: 'Cosmos DB, healthy' })
    expect(stores.audit).toMatchObject({ backend: 'cosmos', durability: 'durable' })
    expect(stores['tenant-registry']).toMatchObject({ backend: 'file', durability: 'single-writer-file', status: 'ok' })
  })

  it('says plainly when sessions are only in memory', () => {
    const backends = { ...allOk(), redis: backend('redis', 'not-configured', 'not_configured') }
    const sessions = describe_(backends, { NODE_ENV: 'production' } as NodeJS.ProcessEnv).sessions
    expect(sessions).toMatchObject({ backend: 'memory', durability: 'memory-only', status: 'not-configured' })
    expect(sessions.headline).toBe('In memory only, lost on restart')
    expect(sessions.consequence).toMatch(/sign in again/i)
  })

  it.each<[StorageStatus, StorageReason]>([
    ['unreachable', 'connect_failed'],
    ['unauthorized', 'auth_failed'],
    ['misconfigured', 'invalid_url'],
    ['degraded', 'write_denied'],
  ])('never shows a %s Redis as healthy', (status, reason) => {
    const stores = describe_({ ...allOk(), redis: backend('redis', status, reason) })
    expect(stores.sessions.durability).toBe('memory-only')
    expect(stores.sessions.status).toBe(status)
    expect(stores.sessions.headline).toMatch(/memory/i)
    expect(stores.sessions.headline).not.toBe('Redis, healthy')
    expect(stores['rate-limits'].durability).toBe('memory-only')
  })

  it('keeps a slow but working Redis durable, and says it is slow', () => {
    const stores = describe_({ ...allOk(), redis: backend('redis', 'degraded', 'slow_response') })
    expect(stores.sessions).toMatchObject({ durability: 'durable', status: 'degraded', headline: 'Redis, slow' })
  })

  it('shows human review as unavailable, not memory-backed, when production Redis is down', () => {
    const stores = describe_({ ...allOk(), redis: backend('redis', 'unreachable', 'connect_failed') })
    expect(stores['human-review']).toMatchObject({ durability: 'unavailable', status: 'unreachable' })
  })

  it('shows the Cosmos 403 as saved settings and audit records that cannot be kept', () => {
    const stores = describe_({ ...allOk(), cosmos: backend('cosmos', 'unauthorized', 'forbidden') })
    expect(stores['user-settings']).toMatchObject({ durability: 'unavailable', status: 'unauthorized', reason: 'forbidden' })
    expect(stores['user-settings'].headline).toMatch(/cannot be (read|saved)/i)
    expect(stores.audit).toMatchObject({ durability: 'unavailable', status: 'unauthorized' })
    expect(stores.audit.consequence).toMatch(/still succeed/i)
  })

  it('uses the local file fallback for drift, guardrails and alerts only while Cosmos is not configured', () => {
    const noCosmos = { ...allOk(), cosmos: backend('cosmos', 'not-configured', 'not_configured') }
    expect(describe_(noCosmos, { NODE_ENV: 'production' } as NodeJS.ProcessEnv)['governance-data']).toMatchObject({
      backend: 'file', durability: 'single-writer-file',
    })
    const broken = { ...allOk(), cosmos: backend('cosmos', 'unauthorized', 'forbidden') }
    expect(describe_(broken)['governance-data']).toMatchObject({ backend: 'cosmos', durability: 'unavailable' })
  })

  it('reports memory-only change-freeze windows and audit when Cosmos is not configured', () => {
    const stores = describe_({ ...allOk(), cosmos: backend('cosmos', 'not-configured', 'not_configured') }, { NODE_ENV: 'production' } as NodeJS.ProcessEnv)
    expect(stores['change-freeze']).toMatchObject({ durability: 'memory-only' })
    expect(stores.audit).toMatchObject({ durability: 'unavailable', status: 'not-configured' })
    expect(stores['user-settings']).toMatchObject({ durability: 'unavailable', status: 'not-configured' })
  })

  it('marks storage history in a temporary directory as ephemeral and a corrupt registry as unavailable', () => {
    const stores = describe_({
      ...allOk(),
      'storage-history': backend('storage-history', 'degraded', 'ephemeral_location'),
      'app-data': backend('app-data', 'degraded', 'store_file_invalid'),
    })
    expect(stores['storage-history']).toMatchObject({ durability: 'ephemeral-file', status: 'degraded' })
    expect(stores['tenant-registry']).toMatchObject({ durability: 'unavailable', reason: 'store_file_invalid' })
  })

  it('covers every store in the catalog exactly once', () => {
    const ids = buildStoreHealth({ backends: allOk(), env: SECRET_ENV, observed: [] }).map(store => store.id)
    expect(ids).toEqual(STORE_CATALOG.map(entry => entry.id))
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('turns an observed runtime fallback into a non-durable verdict even when the probe looked healthy', () => {
    const stores = Object.fromEntries(buildStoreHealth({
      backends: allOk(),
      env: SECRET_ENV,
      observed: [{ component: 'sessions', mode: 'fallback', since: new Date().toISOString(), reason: 'backend_unavailable', failing: false, lastFailureAt: null, lastFailureReason: null }],
    }).map(store => [store.id, store]))
    expect(stores.sessions.durability).toBe('memory-only')
    expect(stores.sessions.status).toBe('degraded')
  })

  it('carries no connection detail in any headline or consequence', () => {
    const text = JSON.stringify(buildStoreHealth({ backends: allOk(), env: SECRET_ENV, observed: [] }))
    for (const secret of ['s3cret-password', 'cache.redis.cache.windows.net', 'myaccount.documents']) expect(text).not.toContain(secret)
  })
})

describe('storage health service', () => {
  const probesFor = (overrides: Partial<Record<BackendId, () => Promise<BackendHealth>>> = {}) => ({
    redis: vi.fn(overrides.redis ?? (async () => backend('redis', 'ok'))),
    cosmos: vi.fn(overrides.cosmos ?? (async () => backend('cosmos', 'ok'))),
    appData: vi.fn(overrides['app-data'] ?? (async () => backend('app-data', 'ok'))),
    storageHistory: vi.fn(overrides['storage-history'] ?? (async () => backend('storage-history', 'ok'))),
  })
  const total = (probes: ReturnType<typeof probesFor>) =>
    probes.redis.mock.calls.length + probes.cosmos.mock.calls.length + probes.appData.mock.calls.length + probes.storageHistory.mock.calls.length

  it('reuses a recent result so repeated requests cannot hammer the backends', async () => {
    const probes = probesFor()
    let clock = 1_000_000
    const service = createStorageHealthService({ probes, env: SECRET_ENV, now: () => clock })

    const first = await service.getReport()
    expect(first.cached).toBe(false)
    for (let i = 0; i < 100; i += 1) clock += 10
    const again = await Promise.all(Array.from({ length: 50 }, () => service.getReport()))
    expect(again.every(report => report.cached)).toBe(true)
    expect(again[0].ageSeconds).toBeGreaterThanOrEqual(0)
    expect(probes.redis).toHaveBeenCalledTimes(1)
    expect(probes.cosmos).toHaveBeenCalledTimes(1)
    expect(total(probes)).toBe(4)
  })

  it('shares one in-flight probe between simultaneous callers', async () => {
    let release: (value: BackendHealth) => void = () => {}
    const probes = probesFor({ redis: () => new Promise<BackendHealth>(resolve => { release = resolve }) })
    const service = createStorageHealthService({ probes, env: SECRET_ENV })
    const pending = Promise.all([service.getReport(), service.getReport(), service.getReport({ refresh: true })])
    await vi.waitFor(() => expect(probes.redis).toHaveBeenCalled())
    release(backend('redis', 'ok'))
    await pending
    expect(probes.redis).toHaveBeenCalledTimes(1)
  })

  it('honors a refresh request only after a minimum interval, and ignores it before then', async () => {
    const probes = probesFor()
    let clock = 5_000_000
    const service = createStorageHealthService({ probes, env: SECRET_ENV, now: () => clock, cacheTtlMs: 30_000, minRefreshMs: 10_000 })
    await service.getReport()
    clock += 3_000
    expect((await service.getReport({ refresh: true })).cached).toBe(true)
    expect(probes.redis).toHaveBeenCalledTimes(1)

    clock += 8_000
    expect((await service.getReport({ refresh: true })).cached).toBe(false)
    expect(probes.redis).toHaveBeenCalledTimes(2)

    clock += 31_000
    expect((await service.getReport()).cached).toBe(false)
    expect(probes.redis).toHaveBeenCalledTimes(3)
  })

  it('bounds a probe that never answers and reports it as a timeout instead of hanging', async () => {
    const probes = probesFor({ cosmos: () => new Promise<BackendHealth>(() => {}) })
    const service = createStorageHealthService({ probes, env: SECRET_ENV, probeTimeoutMs: 20 })
    const report = await service.getReport()
    expect(report.backends.find(b => b.id === 'cosmos')).toMatchObject({ status: 'unreachable', reason: 'timeout' })
    expect(report.overall.status).toBe('failing')
  })

  it('turns a probe that throws into a safe status, never a failed request', async () => {
    const probes = probesFor({ redis: async () => { throw new Error('connect to redis://:s3cret-password@cache.redis.cache.windows.net failed') } })
    const report = await createStorageHealthService({ probes, env: SECRET_ENV }).getReport()
    expect(report.backends.find(b => b.id === 'redis')).toMatchObject({ status: 'degraded', reason: 'unexpected_error' })
    expect(JSON.stringify(report)).not.toContain('s3cret-password')
  })

  it('summarizes: healthy, needs attention, failing', async () => {
    const healthy = await createStorageHealthService({ probes: probesFor(), env: SECRET_ENV }).getReport()
    expect(healthy.overall.status).toBe('ok')

    const dev = await createStorageHealthService({
      probes: probesFor({ redis: async () => backend('redis', 'not-configured', 'not_configured'), cosmos: async () => backend('cosmos', 'not-configured', 'not_configured') }),
      env: { NODE_ENV: 'production' } as NodeJS.ProcessEnv,
    }).getReport()
    expect(dev.overall.status).toBe('attention')
    expect(dev.overall.summary).toMatch(/lost on restart|not durable|not kept/i)

    const failing = await createStorageHealthService({
      probes: probesFor({ cosmos: async () => backend('cosmos', 'unauthorized', 'forbidden') }),
      env: SECRET_ENV,
    }).getReport()
    expect(failing.overall.status).toBe('failing')
  })

  it('includes runtime fallbacks the process has already observed', async () => {
    recordStorageMode('sessions', 'fallback', 'backend_unavailable')
    const report = await createStorageHealthService({ probes: probesFor(), env: SECRET_ENV }).getReport()
    expect(report.observed).toEqual([expect.objectContaining({ component: 'sessions', mode: 'fallback' })])
    expect(report.stores.find(store => store.id === 'sessions')?.durability).toBe('memory-only')
  })

  it('says what a probe cannot prove', async () => {
    const report = await createStorageHealthService({ probes: probesFor(), env: SECRET_ENV }).getReport()
    expect(report.limits.join(' ')).toMatch(/restart/i)
    expect(report.limits.join(' ')).toMatch(/single/i)
    expect(report.limits.join(' ')).toMatch(/write/i)
  })

  it('logs a status change once, with reason codes only, and a recovery once', async () => {
    let cosmos = backend('cosmos', 'ok')
    const probes = probesFor({ cosmos: async () => cosmos })
    let clock = 9_000_000
    const service = createStorageHealthService({ probes, env: SECRET_ENV, now: () => clock, minRefreshMs: 0 })

    await service.getReport()
    expect(logs.warn).not.toHaveBeenCalled()

    cosmos = backend('cosmos', 'unauthorized', 'forbidden')
    for (let i = 0; i < 5; i += 1) { clock += 60_000; await service.getReport() }
    const changes = logs.warn.mock.calls.map(call => String(call[0])).filter(line => line.includes('[StorageHealth]'))
    expect(changes).toHaveLength(1)
    expect(changes[0]).toContain('unauthorized')
    expect(changes[0]).toContain('forbidden')

    cosmos = backend('cosmos', 'ok')
    clock += 60_000
    await service.getReport()
    expect(logs.info).toHaveBeenCalledTimes(1)
  })

  it('logs a backend that is already failing on the first check, but not one that is merely not configured', async () => {
    await createStorageHealthService({
      probes: probesFor({ redis: async () => backend('redis', 'not-configured', 'not_configured'), cosmos: async () => backend('cosmos', 'unreachable', 'timeout') }),
      env: SECRET_ENV,
    }).getReport()
    const lines = logs.warn.mock.calls.map(call => String(call[0])).filter(line => line.includes('[StorageHealth]'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('cosmos')
  })
})
