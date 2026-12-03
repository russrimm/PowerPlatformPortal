import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), powerApps: vi.fn(), bap: vi.fn(), fetch: vi.fn(),
  store: new Map<string, unknown>(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.auth,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/graphClient', () => ({
  getPowerAppsTokenForUser: mocks.powerApps,
  getBapTokenForUser: mocks.bap,
}))
vi.mock('@/lib/cache', () => ({
  scopeCacheKey: (prefix: string) => `scoped:${prefix}`,
  keyForRefresh: async (key: string) => key,
  cache10min: async (_key: string, load: () => Promise<unknown>) => load(),
  readCachedValue: async (key: string) => mocks.store.get(key),
  writeCachedValue: async (key: string, value: unknown) => { mocks.store.set(key, value); return true },
}))

import { GET } from '@/app/api/power-platform/connectors/catalog/route'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'

const URL_BASE = 'http://localhost/api/power-platform/connectors/catalog'
const ADMIN_PATH = '/providers/Microsoft.PowerApps/scopes/admin/apis'
const session = { user: { email: 'admin@example.test', tenantId: '11111111-1111-4111-8111-111111111111' } }

const record = (n: number) => ({
  id: `/providers/Microsoft.PowerApps/apis/shared_demo${n}`,
  name: `shared_demo${n}`,
  type: 'Microsoft.PowerApps/apis',
  properties: {
    displayName: `Demo Connector ${n}`,
    iconUri: `https://icons.example.test/demo${n}.png`,
    publisher: 'Contoso Labs',
    tier: n % 2 ? 'Standard' : 'Premium',
    description: `Demo connector ${n}.`,
  },
})

/** Power Apps replies by pathname + page query; everything else (BAP) is `bapReply`. */
let pages: Array<{ status?: number; body?: unknown }>
let bapReply: { status?: number; body?: unknown }
function installFetch() {
  let pageIndex = 0
  mocks.fetch.mockImplementation(async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    if (url.origin === 'https://api.bap.microsoft.com') {
      return Response.json(bapReply.body ?? { value: [] }, { status: bapReply.status ?? 200 })
    }
    const reply = pages[Math.min(pageIndex, pages.length - 1)]!
    pageIndex += 1
    return Response.json(reply.body ?? {}, { status: reply.status ?? 200 })
  })
}
const powerAppsCalls = () => mocks.fetch.mock.calls.filter(([input]) => new URL(String(input)).origin === 'https://api.powerapps.com')

const get = (query = '') => GET(new NextRequest(`${URL_BASE}${query}`))

beforeEach(() => {
  mocks.store.clear()
  Object.values({ auth: mocks.auth, powerApps: mocks.powerApps, bap: mocks.bap, fetch: mocks.fetch }).forEach(mock => mock.mockReset())
  mocks.auth.mockResolvedValue(session)
  mocks.powerApps.mockResolvedValue('powerapps-token')
  mocks.bap.mockResolvedValue('bap-token')
  vi.stubGlobal('fetch', mocks.fetch)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  pages = [{ body: { value: [record(1), record(2)], nextLink: `${ADMIN_PATH}?page=2` } }, { body: { value: [record(3), record(2)] } }]
  bapReply = { body: { value: [{ connectorName: 'shared_demo1', policyType: 'Allowed' }] } }
  installFetch()
})

describe('GET /api/power-platform/connectors/catalog', () => {
  it('requires a signed-in session and an established organization', async () => {
    mocks.auth.mockResolvedValue(null)
    expect((await get()).status).toBe(401)
    mocks.auth.mockResolvedValue({ user: { email: 'admin@example.test' } })
    expect((await get()).status).toBe(401)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('returns every page, de-duplicated, with an honest total and completeness', async () => {
    const response = await get()
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.value.map((item: { name: string }) => item.name)).toEqual(['shared_demo1', 'shared_demo2', 'shared_demo3'])
    expect(body).toMatchObject({ total: 3, complete: true, pagesFetched: 2, source: 'admin' })
    expect(body.partialReason).toBeUndefined()
    expect(powerAppsCalls()).toHaveLength(2)
    // The delegated Power Apps token is what reaches Power Apps.
    expect(new Headers((powerAppsCalls()[0]![1] as RequestInit).headers).get('authorization')).toBe('Bearer powerapps-token')
  })

  it('merges policy status and shows only a generic message when policies cannot be read', async () => {
    const withPolicies = await (await get()).json()
    expect(withPolicies.value[0].acpStatus).toBe('Allowed')
    expect(withPolicies.value[1].acpStatus).toBe('NotConfigured')

    mocks.store.clear()
    bapReply = { status: 500, body: { error: 'detail that must not leak' } }
    const withoutPolicies = await (await get()).json()
    expect(withoutPolicies.complete).toBe(true)
    expect(withoutPolicies.acpError).toBe('Connector policy status could not be read.')
    expect(JSON.stringify(withoutPolicies)).not.toContain('must not leak')
  })

  it('serves a complete catalog from the cache and bypasses it on refresh', async () => {
    await get()
    const callsAfterFirst = powerAppsCalls().length
    const cached = await (await get()).json()
    expect(cached.total).toBe(3)
    expect(powerAppsCalls()).toHaveLength(callsAfterFirst)

    installFetch()
    await get('?refresh=1')
    expect(powerAppsCalls().length).toBeGreaterThan(callsAfterFirst)
  })

  it('returns a partial catalog with the reason and never caches it', async () => {
    pages = [{ body: { value: [record(1), record(2)], nextLink: `${ADMIN_PATH}?page=2` } }, { status: 400 }]
    installFetch()
    const body = await (await get()).json()

    expect(body).toMatchObject({ total: 2, complete: false, partialReason: 'page_failed', pagesFetched: 1 })
    expect(mocks.store.size).toBe(0)

    pages = [{ body: { value: [record(1), record(2), record(3)] } }]
    installFetch()
    expect((await (await get()).json()).complete).toBe(true)
    expect(mocks.store.size).toBe(1)
  })

  it('answers a Power Apps denial with 403 and a code the page maps to "Microsoft denied access", never 401', async () => {
    pages = [{ status: 403, body: { error: { message: 'upstream detail that must not leak' } } }]
    installFetch()
    const response = await get()
    const body = await response.json()

    expect(response.status).toBe(403)
    expect(body.code).toBe('inventory_forbidden')
    expect(JSON.stringify(body)).not.toContain('must not leak')
  })

  it('answers other upstream failures with 502 and a retryable code', async () => {
    pages = [{ status: 400 }]
    installFetch()
    const response = await get()
    expect(response.status).toBe(502)
    expect((await response.json()).code).toBe('inventory_unavailable')

    mocks.fetch.mockRejectedValue(new TypeError('fetch failed'))
    expect((await get()).status).toBe(502)
  })

  it('reports a missing delegated grant as the 401 consent body the page recognizes', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    mocks.powerApps.mockRejectedValue(new DelegatedAuthRequiredError('consent_required', 'AADSTS65001 raw text', ['https://service.powerapps.com/.default']))
    const response = await get()
    const body = await response.json()

    expect(response.status).toBe(401)
    expect(body).toMatchObject({ error: 'reauth_required', reason: 'consent_required', consentRequired: true })
    expect(JSON.stringify(body)).not.toContain('AADSTS65001')
  })
})
