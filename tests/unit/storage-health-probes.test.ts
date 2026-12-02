import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeRedisClient, FakeRedisServer } from '../support/fakeRedis'

vi.mock('server-only', () => ({}))

import { probeAppData, probeCosmos, probeRedis, probeStorageHistory, type CosmosProbeClient } from '@/lib/storageHealth/probes'
import { STORAGE_REASONS, STORAGE_STATUSES } from '@/lib/storageHealth/types'

const SECRET_HOST = 'myaccount.documents.azure.com'
const SECRET_REDIS = 'redis://:s3cret-password@cache.redis.cache.windows.net:6380'
const TENANT = '11111111-1111-4111-8111-111111111111'

function expectClosedVocabulary(report: { status: string; reason: string; details?: Array<{ status: string; reason: string }> }) {
  expect(STORAGE_STATUSES).toContain(report.status)
  expect(STORAGE_REASONS).toContain(report.reason)
  for (const detail of report.details ?? []) {
    expect(STORAGE_STATUSES).toContain(detail.status)
    expect(STORAGE_REASONS).toContain(detail.reason)
  }
}

function leakFree(value: unknown) {
  const text = JSON.stringify(value)
  for (const secret of [SECRET_HOST, 's3cret-password', 'cache.redis.cache.windows.net', TENANT, 'readMetadata', 'AccountKey']) {
    expect(text).not.toContain(secret)
  }
}

describe('Redis probe (against an in-process FAKE client)', () => {
  const productionEnv = { NODE_ENV: 'production', REDIS_URL: SECRET_REDIS } as unknown as NodeJS.ProcessEnv
  let server: FakeRedisServer
  let client: FakeRedisClient
  const deps = (overrides: Record<string, unknown> = {}) => ({
    env: productionEnv,
    getClient: async () => client,
    getLastFailure: () => undefined,
    hasBeenReady: () => false,
    newId: () => 'canary-id',
    ...overrides,
  })

  beforeEach(() => {
    server = new FakeRedisServer()
    client = new FakeRedisClient(server)
  })

  it('writes, reads and deletes an isolated canary key and leaves existing keys alone', async () => {
    await client.setEx('session:existing', 3600, '{"accessToken":"x"}')
    const result = await probeRedis(deps())
    expect(result).toMatchObject({ id: 'redis', status: 'ok', reason: 'ok' })
    expect(result.latencyMs).toEqual(expect.any(Number))
    expect(client.commands).toEqual(['SETEX', 'PING', 'SET', 'GET', 'DEL'])
    expect(server.keys()).toEqual(['session:existing'])
    expectClosedVocabulary(result)
    leakFree(result)
  })

  it('uses only a clearly namespaced key with a short expiry, so an interrupted probe cleans itself up', async () => {
    const set = vi.spyOn(client, 'set')
    await probeRedis(deps())
    expect(set).toHaveBeenCalledTimes(1)
    const [key, , options] = set.mock.calls[0]
    expect(key).toBe('p360:health:canary:canary-id')
    expect(options).toEqual({ expiration: { type: 'EX', value: 30 } })
  })

  it.each([
    ['not configured', {}, 'not-configured', 'not_configured'],
    ['configured but disabled in local development', { NODE_ENV: 'development', REDIS_URL: SECRET_REDIS }, 'not-configured', 'disabled_in_development'],
    ['required but missing', { NODE_ENV: 'production', PORTAL360_REQUIRE_REDIS: '1' }, 'misconfigured', 'required_but_not_configured'],
    ['host set without the Entra flag', { NODE_ENV: 'production', AZURE_REDIS_HOST: 'cache.redis.cache.windows.net' }, 'misconfigured', 'entra_flag_missing'],
    ['a connection string that is not a Redis URL', { NODE_ENV: 'production', REDIS_URL: 'https://cache.redis.cache.windows.net' }, 'misconfigured', 'invalid_url'],
  ])('reports %s without contacting Redis', async (_name, env, status, reason) => {
    const getClient = vi.fn()
    const result = await probeRedis(deps({ env, getClient }))
    expect(result).toMatchObject({ status, reason, latencyMs: null })
    expect(getClient).not.toHaveBeenCalled()
    leakFree(result)
  })

  it('reports an unreachable Redis with the safe category recorded by the shared client', async () => {
    const result = await probeRedis(deps({
      getClient: async () => null,
      getLastFailure: () => ({ status: 'unauthorized', reason: 'auth_failed' }),
    }))
    expect(result).toMatchObject({ status: 'unauthorized', reason: 'auth_failed' })
  })

  it('distinguishes a lost connection from one that never worked', async () => {
    const never = await probeRedis(deps({ getClient: async () => null }))
    expect(never).toMatchObject({ status: 'unreachable', reason: 'connect_failed' })
    const lost = await probeRedis(deps({ getClient: async () => null, hasBeenReady: () => true }))
    expect(lost).toMatchObject({ status: 'unreachable', reason: 'connection_lost' })
  })

  it('reports a refused write as unauthorized, never as healthy', async () => {
    client.faults = {
      write: Object.assign(new Error(`NOPERM this user has no permissions ${SECRET_REDIS}`), { name: 'ErrorReply' }),
    }
    const result = await probeRedis(deps())
    expect(result).toMatchObject({ status: 'unauthorized', reason: 'write_denied' })
    leakFree(result)
  })

  it('reports data that does not read back as degraded', async () => {
    client.get = async () => 'something else'
    const result = await probeRedis(deps())
    expect(result).toMatchObject({ status: 'degraded', reason: 'canary_failed' })
  })

  it('reports a slow but working Redis as degraded', async () => {
    let clock = 0
    const result = await probeRedis(deps({ now: () => (clock += 2_500) }))
    expect(result).toMatchObject({ status: 'degraded', reason: 'slow_response' })
  })

  it('never throws, whatever the client throws', async () => {
    client.faults = { all: new Error(`boom ${SECRET_REDIS}`) }
    const result = await probeRedis(deps())
    expectClosedVocabulary(result)
    leakFree(result)
  })
})

/**
 * FIXTURE: a stand-in for the @azure/cosmos client at the SDK boundary
 * (database -> container -> item). No Cosmos account is contacted and nothing
 * is provisioned. It only proves how the portal classifies the responses the
 * SDK is known to produce; live Cosmos durability stays an operator acceptance step.
 */
describe('Cosmos DB probe (against a FIXTURE at the SDK boundary)', () => {
  const env = { COSMOS_DB_ENDPOINT: `https://${SECRET_HOST}:443/` } as unknown as NodeJS.ProcessEnv
  const targets = {
    databaseId: 'portal-db',
    containers: { audit: 'audit-logs', 'user-settings': 'user-settings', 'drift-snapshots': 'drift', 'payg-guardrails': 'payg' },
  }
  const calls: string[] = []

  function fixture(behavior: {
    database?: () => unknown
    container?: (id: string) => unknown
    item?: (container: string) => unknown
  } = {}): CosmosProbeClient {
    return {
      database: id => ({
        read: async () => { calls.push(`database:${id}`); return behavior.database?.() ?? {} },
        container: containerId => ({
          read: async () => { calls.push(`container:${containerId}`); return behavior.container?.(containerId) ?? {} },
          item: (itemId, partitionKey) => ({
            read: async () => {
              calls.push(`item:${containerId}:${itemId}:${partitionKey}`)
              return behavior.item?.(containerId) ?? { statusCode: 404 }
            },
          }),
        }),
      }),
    }
  }
  const run = (client: CosmosProbeClient | (() => CosmosProbeClient), overrides: Record<string, unknown> = {}) =>
    probeCosmos({ env, getClient: typeof client === 'function' ? client : () => client, getTargets: () => targets, ...overrides })
  const forbidden = () => {
    throw Object.assign(
      new Error(`Request blocked by Auth ${SECRET_HOST}: principal ${TENANT} lacks Microsoft.DocumentDB/databaseAccounts/readMetadata`),
      { code: 403, substatus: 5301 },
    )
  }

  beforeEach(() => { calls.length = 0 })

  it('reads the database and each used container, then point-reads a missing canary item; it never writes', async () => {
    const result = await run(fixture())
    expect(result).toMatchObject({ id: 'cosmos', status: 'ok', reason: 'ok' })
    expect(result.details?.map(d => [d.name, d.status])).toEqual([
      ['database', 'ok'], ['audit', 'ok'], ['user-settings', 'ok'], ['drift-snapshots', 'ok'], ['payg-guardrails', 'ok'],
    ])
    expect(calls.filter(c => c.startsWith('item:')).every(c => c.endsWith(':p360-health-canary:p360-health-canary'))).toBe(true)
    expectClosedVocabulary(result)
    leakFree(result)
  })

  it('reports the readMetadata 403 as unauthorized, with no principal, tenant or account in the response', async () => {
    const result = await run(fixture({ database: forbidden }))
    expect(result).toMatchObject({ status: 'unauthorized', reason: 'forbidden' })
    expect(result.details).toEqual([{ name: 'database', status: 'unauthorized', reason: 'forbidden' }])
    expect(calls).toEqual(['database:portal-db'])
    leakFree(result)
  })

  it('reports a missing database and a missing container as misconfigured', async () => {
    const notFound = () => { throw Object.assign(new Error('NotFound'), { code: 404 }) }
    expect(await run(fixture({ database: notFound }))).toMatchObject({ status: 'misconfigured', reason: 'database_not_found' })
    const missing = await run(fixture({ container: id => (id === 'user-settings' ? notFound() : {}) }))
    expect(missing.status).toBe('misconfigured')
    expect(missing.details?.find(d => d.name === 'user-settings')).toMatchObject({ status: 'misconfigured', reason: 'container_not_found' })
    expect(missing.details?.find(d => d.name === 'audit')).toMatchObject({ status: 'ok' })
  })

  it('reports a denied data read as unauthorized even though metadata reads succeed', async () => {
    const result = await run(fixture({ item: id => { if (id === 'audit-logs') throw Object.assign(new Error('403'), { code: 403 }); return { statusCode: 404 } } }))
    expect(result.status).toBe('unauthorized')
    expect(result.details?.find(d => d.name === 'audit')).toMatchObject({ status: 'unauthorized', reason: 'data_read_denied' })
  })

  it('treats a resolved 404 point read as the expected "no such canary item"', async () => {
    expect((await run(fixture({ item: () => ({ statusCode: 404 }) }))).status).toBe('ok')
  })

  it('reports throttling as degraded and a service outage as unreachable', async () => {
    const tooMany = () => { throw Object.assign(new Error('429'), { code: 429 }) }
    expect(await run(fixture({ database: tooMany }))).toMatchObject({ status: 'degraded', reason: 'throttled' })
    const down = () => { throw Object.assign(new Error(SECRET_HOST), { code: 'ENOTFOUND' }) }
    const result = await run(fixture({ database: down }))
    expect(result).toMatchObject({ status: 'unreachable', reason: 'dns_failure' })
    leakFree(result)
  })

  it('reports a credential that cannot be built or used as unauthorized', async () => {
    const result = await run(() => {
      throw Object.assign(new Error(`ManagedIdentityCredential: ${SECRET_HOST} ${TENANT}`), { name: 'CredentialUnavailableError' })
    })
    expect(result).toMatchObject({ status: 'unauthorized', reason: 'credential_unavailable' })
    leakFree(result)
  })

  it.each([
    ['not configured', {}, 'not-configured', 'not_configured'],
    ['required but missing', { PORTAL360_REQUIRE_COSMOS: '1' }, 'misconfigured', 'required_but_not_configured'],
    ['not an https endpoint', { COSMOS_DB_ENDPOINT: 'http://cosmos.example.test' }, 'misconfigured', 'invalid_endpoint'],
    ['not a URL', { COSMOS_DB_ENDPOINT: 'AccountEndpoint=abc;AccountKey=abc123==' }, 'misconfigured', 'invalid_endpoint'],
  ])('reports %s without contacting Cosmos', async (_name, values, status, reason) => {
    const getClient = vi.fn()
    const result = await probeCosmos({ env: values as unknown as NodeJS.ProcessEnv, getClient, getTargets: () => targets })
    expect(result).toMatchObject({ status, reason, latencyMs: null })
    expect(getClient).not.toHaveBeenCalled()
    leakFree(result)
  })
})

describe('local file stores (real filesystem, temporary directory)', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'portal-health-')) })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('proves a directory is writable with an isolated canary file and removes it', async () => {
    const dir = path.join(root, 'App_Data')
    mkdirSync(dir)
    writeFileSync(path.join(dir, 'tenant-registry.json'), '{"version":1,"tenants":[]}')
    const before = readdirSync(dir)
    const result = await probeAppData({ dir })
    expect(result).toMatchObject({ id: 'app-data', status: 'ok', reason: 'ok' })
    expect(readdirSync(dir)).toEqual(before)
    leakFree(result)
    expect(JSON.stringify(result)).not.toContain(root)
  })

  it('does not create the directory just to look at it', async () => {
    const dir = path.join(root, 'not-created-yet')
    const result = await probeAppData({ dir })
    expect(result.status).toBe('ok')
    expect(existsSync(dir)).toBe(false)
  })

  it('reports a store file that cannot be parsed, because the store refuses to use it', async () => {
    const dir = path.join(root, 'App_Data')
    mkdirSync(dir)
    writeFileSync(path.join(dir, 'tenant-registry.json'), '{"version":1,"tenants":')
    writeFileSync(path.join(dir, 'tenant-rbac.json'), '{"assignments":{}}')
    const result = await probeAppData({ dir })
    expect(result).toMatchObject({ status: 'degraded', reason: 'store_file_invalid' })
    expect(result.details).toEqual(expect.arrayContaining([
      { name: 'tenant-registry', status: 'degraded', reason: 'store_file_invalid' },
      { name: 'tenant-rbac', status: 'ok', reason: 'ok' },
    ]))
    expect(JSON.stringify(result)).not.toContain(root)
  })

  it('reports a location the host may clear as degraded, not healthy', async () => {
    const dir = path.join(root, 'tmp-history')
    const result = await probeStorageHistory({ dir, ephemeral: true })
    expect(result).toMatchObject({ id: 'storage-history', status: 'degraded', reason: 'ephemeral_location' })
    const durable = await probeStorageHistory({ dir, ephemeral: false })
    expect(durable).toMatchObject({ status: 'ok', reason: 'ok' })
  })

  it('reports a path that is not a directory as unwritable', async () => {
    const file = path.join(root, 'a-file')
    writeFileSync(file, 'x')
    const result = await probeAppData({ dir: path.join(file, 'App_Data') })
    expect(result).toMatchObject({ status: 'unauthorized', reason: 'directory_not_writable' })
  })
})
