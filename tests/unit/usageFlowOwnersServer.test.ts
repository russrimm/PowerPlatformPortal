import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  graphPost: vi.fn(),
  getGraphClientForUser: vi.fn(),
  readCachedValue: vi.fn(),
  writeCachedValue: vi.fn(),
  keyForRefresh: vi.fn(),
  sleep: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/graphClient', () => ({ getGraphClientForUser: mocks.getGraphClientForUser }))
vi.mock('@/lib/graphFetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/graphFetch')>()),
  sleep: mocks.sleep,
}))
vi.mock('@/lib/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cache')>()),
  readCachedValue: mocks.readCachedValue,
  writeCachedValue: mocks.writeCachedValue,
  keyForRefresh: mocks.keyForRefresh,
}))

import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import {
  buildFlowOwnerQuery,
  flowIdsFromUsageRows,
  loadUsageFlowOwners,
  lookupFlowOwners,
} from '@/lib/power-platform/usageFlowOwners.server'

const flowA = '11111111-1111-4111-8111-111111111111'
const flowB = '22222222-2222-4222-8222-222222222222'
const flowC = '33333333-3333-4333-8333-333333333333'
const flowD = '44444444-4444-4444-8444-444444444444'
const ownerUser = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ownerApp = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ownerGone = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function inventory(rows: Array<{ flowId: string; ownerId: string | null }>) {
  return json({ data: rows, totalRecords: rows.length })
}

function directory(...principals: Array<Record<string, string>>) {
  return { value: principals }
}

const user = { id: ownerUser, '@odata.type': '#microsoft.graph.user', displayName: 'Avery Stone', userPrincipalName: 'avery@example.test' }
const app = { id: ownerApp, '@odata.type': '#microsoft.graph.servicePrincipal', displayName: 'Contoso Flow App' }

describe('flow owner lookup', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', mocks.fetch)
    mocks.getGraphClientForUser.mockResolvedValue({
      api: () => ({ timeout: () => ({ retryBudget: () => ({ post: mocks.graphPost }) }) }),
    })
    mocks.keyForRefresh.mockImplementation(async (key: string) => key)
    mocks.readCachedValue.mockResolvedValue(undefined)
    mocks.writeCachedValue.mockResolvedValue(true)
    mocks.sleep.mockResolvedValue(undefined)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    vi.restoreAllMocks()
  })

  it('resolves a user owner and a service principal owner to display names', async () => {
    mocks.fetch.mockResolvedValueOnce(inventory([
      { flowId: flowA, ownerId: ownerUser.toUpperCase() },
      { flowId: flowB, ownerId: ownerApp },
    ]))
    mocks.graphPost.mockResolvedValueOnce(directory(user, app))

    const lookup = await lookupFlowOwners([flowA, flowB], { powerPlatformToken: 'pp-token' })

    expect(lookup.status).toBe('complete')
    expect(lookup.owners[flowA]).toMatchObject({ state: 'resolved', displayName: 'Avery Stone', userPrincipalName: 'avery@example.test', principalType: 'user' })
    expect(lookup.owners[flowB]).toMatchObject({ state: 'resolved', displayName: 'Contoso Flow App', principalType: 'servicePrincipal' })
    expect(mocks.graphPost).toHaveBeenCalledWith({ ids: [ownerUser, ownerApp], types: ['user', 'servicePrincipal'] })
  })

  it('labels a deleted owner, an ownerless flow and a flow missing from inventory instead of leaving them blank', async () => {
    mocks.fetch.mockResolvedValueOnce(inventory([
      { flowId: flowA, ownerId: ownerGone },
      { flowId: flowB, ownerId: '' },
      { flowId: flowC, ownerId: null },
    ]))
    mocks.graphPost.mockResolvedValueOnce(directory())

    const lookup = await lookupFlowOwners([flowA, flowB, flowC, flowD], { powerPlatformToken: 'pp-token' })

    expect(lookup.status).toBe('complete')
    expect(lookup.owners[flowA]).toEqual({ state: 'account-not-found', ownerId: ownerGone })
    expect(lookup.owners[flowB]).toEqual({ state: 'no-owner' })
    expect(lookup.owners[flowC]).toEqual({ state: 'no-owner' })
    expect(lookup.owners[flowD]).toEqual({ state: 'flow-not-found' })
  })

  it('reports every flow as lookup-failed when inventory denies access, without calling Graph', async () => {
    mocks.fetch.mockResolvedValueOnce(json({ error: { message: 'tenant contoso detail' } }, 403))

    const lookup = await lookupFlowOwners([flowA, flowB], { powerPlatformToken: 'pp-token' })

    expect(lookup).toMatchObject({ status: 'unavailable', reason: 'inventory-denied' })
    expect(Object.values(lookup.owners).map((owner) => owner.state)).toEqual(['lookup-failed', 'lookup-failed'])
    expect(JSON.stringify(lookup)).not.toContain('contoso')
    expect(mocks.getGraphClientForUser).not.toHaveBeenCalled()
  })

  it('treats a partial inventory page as unknown rather than as missing flows', async () => {
    mocks.fetch.mockResolvedValueOnce(json({ data: [{ flowId: flowA, ownerId: ownerUser }], totalRecords: 5, skipToken: 'next' }))

    const lookup = await lookupFlowOwners([flowA, flowB], { powerPlatformToken: 'pp-token' })

    expect(lookup).toMatchObject({ status: 'unavailable', reason: 'inventory-failed' })
    expect(lookup.owners[flowB]).toEqual({ state: 'lookup-failed' })
  })

  it('keeps the resolved owners and reports partial when one inventory chunk fails', async () => {
    const ids = Array.from({ length: 201 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`)
    mocks.fetch
      .mockResolvedValueOnce(inventory(ids.slice(0, 200).map((flowId) => ({ flowId, ownerId: ownerUser }))))
      .mockResolvedValueOnce(json({}, 500))
    mocks.graphPost.mockResolvedValueOnce(directory(user))

    const lookup = await lookupFlowOwners(ids, { powerPlatformToken: 'pp-token' })

    expect(mocks.fetch).toHaveBeenCalledTimes(2)
    expect(lookup).toMatchObject({ status: 'partial', reason: 'inventory-failed' })
    expect(lookup.owners[ids[0]].state).toBe('resolved')
    expect(lookup.owners[ids[200]]).toEqual({ state: 'lookup-failed' })
  })

  it('shows the owner ID and says so when Microsoft Graph cannot be read', async () => {
    mocks.fetch.mockResolvedValueOnce(inventory([{ flowId: flowA, ownerId: ownerUser }]))
    mocks.graphPost.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }))

    const lookup = await lookupFlowOwners([flowA], { powerPlatformToken: 'pp-token' })

    expect(lookup).toMatchObject({ status: 'partial', reason: 'directory-denied' })
    expect(lookup.owners[flowA]).toEqual({ state: 'name-lookup-failed', ownerId: ownerUser })
  })

  it('preserves the consent signal when delegated Graph access is missing', async () => {
    mocks.fetch.mockResolvedValueOnce(inventory([{ flowId: flowA, ownerId: ownerUser }]))
    mocks.getGraphClientForUser.mockRejectedValueOnce(new DelegatedAuthRequiredError('consent_required'))

    const lookup = await lookupFlowOwners([flowA], { powerPlatformToken: 'pp-token' })

    expect(lookup).toMatchObject({ status: 'partial', reason: 'directory-reauth-required', consentRequired: true })
    expect(lookup.owners[flowA].state).toBe('name-lookup-failed')
  })

  it('does not claim an account is deleted when its directory batch failed', async () => {
    mocks.fetch.mockResolvedValueOnce(inventory([{ flowId: flowA, ownerId: ownerGone }]))
    mocks.graphPost.mockResolvedValueOnce({ unexpected: true })

    const lookup = await lookupFlowOwners([flowA], { powerPlatformToken: 'pp-token' })

    expect(lookup.status).toBe('partial')
    expect(lookup.owners[flowA].state).toBe('name-lookup-failed')
  })

  it('retries a throttled inventory query after the Retry-After delay', async () => {
    mocks.fetch
      .mockResolvedValueOnce(json({}, 429, { 'Retry-After': '2' }))
      .mockResolvedValueOnce(inventory([{ flowId: flowA, ownerId: '' }]))

    const lookup = await lookupFlowOwners([flowA], { powerPlatformToken: 'pp-token' })

    expect(mocks.sleep).toHaveBeenCalledWith(2000)
    expect(lookup.owners[flowA]).toEqual({ state: 'no-owner' })
  })

  it('sends only validated, de-duplicated flow IDs and the caller token to inventory', async () => {
    mocks.fetch.mockResolvedValueOnce(inventory([{ flowId: flowA, ownerId: '' }]))

    await lookupFlowOwners([flowA, flowA.toUpperCase()], { powerPlatformToken: 'pp-token' })

    const [url, init] = mocks.fetch.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('/resourcequery/resources/query')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer pp-token')
    expect(buildFlowOwnerQuery([flowA]).Clauses[1]).toMatchObject({ FieldName: 'name', Values: [`'${flowA}'`] })
    expect(JSON.parse(String(init.body)).Clauses[1].Values).toEqual([`'${flowA}'`])
  })

  describe('usage rows', () => {
    it('collects distinct flow IDs from the ResourceId column and ignores values that are not GUIDs', () => {
      const result = flowIdsFromUsageRows([
        { ResourceId: flowA, TotalActions: 3 },
        { ResourceId: flowA.toUpperCase() },
        { ResourceId: "x' or 1==1 //" },
        { ResourceId: null },
      ])

      expect(result).toEqual({ column: 'ResourceId', ids: [flowA] })
    })

    it('reports a missing flow ID column instead of an empty lookup', async () => {
      const lookup = await loadUsageFlowOwners({
        rows: [{ Name: 'x' }],
        powerPlatformToken: 'pp-token',
        session: { user: { email: 'admin@example.test' } },
        forceRefresh: false,
      })

      expect(lookup).toMatchObject({ status: 'unavailable', reason: 'resource-id-missing' })
      expect(mocks.fetch).not.toHaveBeenCalled()
    })

    it('returns nothing for an empty page', async () => {
      expect(await loadUsageFlowOwners({ rows: [], powerPlatformToken: 't', session: null, forceRefresh: false })).toBeNull()
    })

    it('serves a cached complete lookup without calling Power Platform or Graph', async () => {
      const cached = { status: 'complete', requested: 1, owners: { [flowA]: { state: 'no-owner' } } }
      mocks.readCachedValue.mockResolvedValueOnce(cached)

      const lookup = await loadUsageFlowOwners({
        rows: [{ ResourceId: flowA }],
        powerPlatformToken: 'pp-token',
        session: { user: { email: 'admin@example.test' } },
        forceRefresh: false,
      })

      expect(lookup).toBe(cached)
      expect(mocks.fetch).not.toHaveBeenCalled()
    })

    it('caches only complete lookups and honors refresh', async () => {
      mocks.fetch.mockResolvedValue(inventory([{ flowId: flowA, ownerId: '' }]))
      const params = {
        rows: [{ ResourceId: flowA }],
        powerPlatformToken: 'pp-token',
        session: { user: { email: 'admin@example.test' } },
      }

      await loadUsageFlowOwners({ ...params, forceRefresh: true })
      expect(mocks.keyForRefresh).toHaveBeenCalledWith(expect.any(String), true)
      expect(mocks.writeCachedValue).toHaveBeenCalledTimes(1)

      mocks.fetch.mockReset()
      mocks.fetch.mockResolvedValue(json({}, 500))
      const failed = await loadUsageFlowOwners({ ...params, forceRefresh: false })
      expect(failed?.status).toBe('unavailable')
      expect(mocks.writeCachedValue).toHaveBeenCalledTimes(1)
    })
  })
})
