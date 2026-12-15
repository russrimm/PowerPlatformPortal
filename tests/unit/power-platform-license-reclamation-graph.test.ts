import { beforeEach, describe, expect, it, vi } from 'vitest'

interface Call {
  path: string
  query: Record<string, string | number | boolean>
  select: string | null
  filter: string | null
  top: number | null
  headers: Record<string, string>
  method: 'get' | 'post'
  body?: unknown
}

const state = vi.hoisted(() => ({
  calls: [] as Call[],
  handler: (async () => ({})) as (call: Call) => Promise<unknown>,
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))
vi.mock('@/lib/graphClient', () => ({
  nextLinkToClientPath: (link: string) => {
    const url = new URL(link)
    return (url.pathname + url.search).replace(/^\/(?:beta|v1\.0)(?=\/|$)/, '')
  },
  getGraphClientForUser: async () => ({
    api(path: string) {
      const call: Call = { path, query: {}, select: null, filter: null, top: null, headers: {}, method: 'get' }
      const builder = {
        query(params: Record<string, string | number | boolean>) { call.query = params; return builder },
        select(value: string) { call.select = value; return builder },
        filter(value: string) { call.filter = value; return builder },
        top(value: number) { call.top = value; return builder },
        header(name: string, value: string) { call.headers[name] = value; return builder },
        timeout() { return builder },
        retryBudget() { return builder },
        async get() { state.calls.push(call); return state.handler(call) },
        async post(body: unknown) { call.method = 'post'; call.body = body; state.calls.push(call); return state.handler(call) },
      }
      return builder
    },
  }),
}))

import { loadReclamationBase } from '@/lib/power-platform/license-reclamation/base.server'

const APPS = 'b30411f5-fea1-4a59-9ad9-3db7c7ead579'
const FLOW = 'eda1941c-3c4f-4995-b5eb-e85a42175ab9'
const DYNAMICS = '77777777-7777-4777-8777-777777777777'
const M365 = '88888888-8888-4888-8888-888888888888'
const GROUP = '99999999-9999-4999-8999-999999999999'
const NOW = new Date('2026-12-08T12:00:00Z')

const skus = {
  value: [
    { skuId: APPS, skuPartNumber: 'POWERAPPS_PER_USER', consumedUnits: 2, prepaidUnits: { enabled: 5 }, servicePlans: [{ servicePlanName: 'POWERAPPS_PER_USER' }] },
    { skuId: FLOW, skuPartNumber: 'POWERAUTOMATE_ATTENDED_RPA', consumedUnits: 1, prepaidUnits: { enabled: 1 }, servicePlans: [] },
    { skuId: DYNAMICS, skuPartNumber: 'Dynamics_365_Finance_Premium', consumedUnits: 16, prepaidUnits: { enabled: 16 }, servicePlans: [{ servicePlanName: 'POWERAPPS_DYN_APPS' }] },
    { skuId: M365, skuPartNumber: 'SPE_E5', consumedUnits: 50, prepaidUnits: { enabled: 50 }, servicePlans: [{ servicePlanName: 'POWERAPPS_O365_P3' }] },
    { skuId: '00000000-0000-4000-8000-000000000001', skuPartNumber: 'MCOEV', consumedUnits: 34, prepaidUnits: { enabled: 34 }, servicePlans: [{ servicePlanName: 'MCOEV' }] },
  ],
}

function user(id: string, states: Array<{ skuId: string; assignedByGroup?: string | null; state?: string }>, extra: Record<string, unknown> = {}) {
  return {
    id,
    displayName: `Synthetic ${id}`,
    userPrincipalName: `${id}@contoso.example`,
    department: null,
    jobTitle: null,
    accountEnabled: true,
    userType: 'Member',
    createdDateTime: '2020-01-01T00:00:00Z',
    licenseAssignmentStates: states.map((entry) => ({ state: 'Active', ...entry })),
    signInActivity: { lastSignInDateTime: '2026-11-01T00:00:00Z', lastNonInteractiveSignInDateTime: null, lastSuccessfulSignInDateTime: null },
    ...extra,
  }
}

function respond(handler: (call: Call) => unknown) {
  state.handler = async (call) => {
    if (call.path === '/subscribedSkus') return skus
    return handler(call)
  }
}

beforeEach(() => {
  state.calls = []
})

describe('license reclamation: Graph reads', () => {
  it('reads subscribedSkus without paging parameters and queries holders only for premium SKUs', async () => {
    respond((call) => {
      if (call.path === '/users') {
        return call.filter?.includes(APPS)
          ? { value: [user('a1', [{ skuId: APPS }])] }
          : { value: [user('f1', [{ skuId: FLOW }])] }
      }
      return { value: [] }
    })
    const { dataset, cacheable } = await loadReclamationBase({ now: NOW })

    const skuCall = state.calls.find((call) => call.path === '/subscribedSkus')!
    expect(skuCall.top).toBeNull()
    expect(skuCall.query).not.toHaveProperty('$top')

    const filters = state.calls.filter((call) => call.path === '/users').map((call) => call.filter)
    expect(filters).toEqual([`assignedLicenses/any(s:s/skuId eq ${APPS})`, `assignedLicenses/any(s:s/skuId eq ${FLOW})`])
    for (const call of state.calls.filter((entry) => entry.path === '/users')) {
      expect(call.headers.ConsistencyLevel).toBe('eventual')
      expect(call.query).toMatchObject({ $count: 'true' })
      expect(call.select).toContain('licenseAssignmentStates')
      expect(call.select).toContain('signInActivity')
    }

    expect(dataset.skus.map((sku) => [sku.skuPartNumber, sku.assigned, sku.purchased, sku.holdersRead])).toEqual([
      ['POWERAPPS_PER_USER', 2, 5, 1],
      ['POWERAUTOMATE_ATTENDED_RPA', 1, 1, 1],
    ])
    expect(dataset.dynamicsIncludedSeats).toBe(16)
    expect(dataset.holders).toHaveLength(2)
    expect(dataset.holdersComplete).toBe(true)
    expect(cacheable).toBe(true)
    expect(dataset.generatedAt).toBe(NOW.toISOString())
  })

  it('merges a user who holds two premium licenses into one holder', async () => {
    respond((call) => (call.path === '/users' ? { value: [user('both', [{ skuId: APPS }, { skuId: FLOW }])] } : { value: [] }))
    const { dataset } = await loadReclamationBase({ now: NOW })
    expect(dataset.holders).toHaveLength(1)
    expect(dataset.holders[0].licenses.map((license) => license.skuPartNumber).sort()).toEqual(['POWERAPPS_PER_USER', 'POWERAUTOMATE_ATTENDED_RPA'])
  })

  it('tells direct, group, and direct-plus-group assignments apart and resolves the group name', async () => {
    respond((call) => {
      if (call.path === '/users') {
        return call.filter?.includes(APPS)
          ? {
              value: [
                user('direct', [{ skuId: APPS, assignedByGroup: null }]),
                user('viagroup', [{ skuId: APPS, assignedByGroup: GROUP }]),
                user('mixed', [{ skuId: APPS, assignedByGroup: null }, { skuId: APPS, assignedByGroup: GROUP }]),
                user('errored', [{ skuId: APPS, assignedByGroup: GROUP, state: 'Error' }]),
              ],
            }
          : { value: [] }
      }
      if (call.path === '/directoryObjects/getByIds') return { value: [{ id: GROUP, displayName: 'Power Apps licensing' }] }
      return { value: [] }
    })
    const { dataset } = await loadReclamationBase({ now: NOW })
    const bySource = Object.fromEntries(dataset.holders.map((holder) => [holder.userId, holder.licenses[0]]))
    expect(bySource.direct.source).toBe('direct')
    expect(bySource.viagroup).toMatchObject({ source: 'group', groups: [{ id: GROUP, displayName: 'Power Apps licensing' }] })
    expect(bySource.mixed.source).toBe('direct-and-group')
    expect(bySource.errored.state).toBe('Error')
    expect(dataset.groupNamesResolved).toBe(true)

    const lookup = state.calls.find((call) => call.path === '/directoryObjects/getByIds')!
    expect(lookup.body).toEqual({ ids: [GROUP], types: ['group'] })
  })

  it('keeps the holders when group names cannot be resolved, and says so', async () => {
    respond((call) => {
      if (call.path === '/users') return call.filter?.includes(APPS) ? { value: [user('viagroup', [{ skuId: APPS, assignedByGroup: GROUP }])] } : { value: [] }
      if (call.path === '/directoryObjects/getByIds') throw Object.assign(new Error('boom'), { statusCode: 500 })
      return { value: [] }
    })
    const { dataset } = await loadReclamationBase({ now: NOW })
    expect(dataset.groupNamesResolved).toBe(false)
    expect(dataset.holders[0].licenses[0].groups).toEqual([{ id: GROUP, displayName: null }])
  })

  it('drops sign-in activity, not the report, when it is not readable, and reports the reason', async () => {
    respond((call) => {
      if (call.path !== '/users') return { value: [] }
      if (call.select?.includes('signInActivity')) {
        throw Object.assign(new Error('denied'), { statusCode: 403, body: '{"error":{"code":"Authorization_RequestDenied"}}' })
      }
      return call.filter?.includes(APPS) ? { value: [user('a1', [{ skuId: APPS }], { signInActivity: undefined })] } : { value: [] }
    })
    const { dataset } = await loadReclamationBase({ now: NOW })
    expect(dataset.signIn).toEqual({ status: 'unavailable', reason: 'permission' })
    expect(dataset.holders).toHaveLength(1)
    expect(dataset.holders[0].signIn).toBeNull()
  })

  it('names a missing Entra ID P1 license separately from a missing permission', async () => {
    respond((call) => {
      if (call.path !== '/users') return { value: [] }
      if (call.select?.includes('signInActivity')) {
        throw Object.assign(new Error('denied'), { statusCode: 403, body: '{"error":{"code":"Authentication_RequestFromNonPremiumTenantOrB2CTenant"}}' })
      }
      return { value: [] }
    })
    expect((await loadReclamationBase({ now: NOW })).dataset.signIn).toEqual({ status: 'unavailable', reason: 'license' })
  })

  it('fails the whole read when the holders cannot be read even without sign-in activity', async () => {
    respond((call) => {
      if (call.path === '/users') throw Object.assign(new Error('denied'), { statusCode: 403 })
      return { value: [] }
    })
    await expect(loadReclamationBase({ now: NOW })).rejects.toMatchObject({ statusCode: 403 })
  })

  it('propagates a first-page failure instead of returning an empty report', async () => {
    respond((call) => {
      if (call.path === '/users') throw Object.assign(new Error('upstream'), { statusCode: 500 })
      return { value: [] }
    })
    await expect(loadReclamationBase({ now: NOW })).rejects.toMatchObject({ statusCode: 500 })
  })

  it('follows continuation links and reports a later-page failure as an incomplete, uncacheable result', async () => {
    let page = 0
    respond((call) => {
      if (call.path.startsWith('/users') && call.filter?.includes(APPS)) {
        return { value: [user('p1', [{ skuId: APPS }])], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/users?$skiptoken=abc' }
      }
      if (call.path === '/users?$skiptoken=abc') {
        page += 1
        throw Object.assign(new Error('later page'), { statusCode: 503 })
      }
      return { value: [] }
    })
    const { dataset, cacheable } = await loadReclamationBase({ now: NOW })
    expect(page).toBe(1)
    expect(dataset.holders).toHaveLength(1)
    expect(dataset.holdersComplete).toBe(false)
    expect(cacheable).toBe(false)
  })

  it('rejects a malformed Graph response rather than treating it as no holders', async () => {
    respond((call) => (call.path === '/users' ? { value: [{ nope: true }] } : { value: [] }))
    await expect(loadReclamationBase({ now: NOW })).rejects.toMatchObject({ status: 502 })
  })
})
