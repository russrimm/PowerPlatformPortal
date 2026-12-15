import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyAuth: vi.fn(),
  requirePermission: vi.fn(),
  fetch: vi.fn(),
  auditFailure: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  requirePermission: mocks.requirePermission,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/csrf', () => ({ validateCsrf: () => ({ ok: true }) }))
vi.mock('@/lib/getServerToken', () => ({ getServerTokens: async () => ({ accessToken: 'a', idToken: 'i', refreshToken: 'r' }) }))
vi.mock('@/lib/ppToken', () => ({ getPowerPlatformDelegatedToken: async () => 'pp-token-fixture' }))
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/securityAudit', () => ({ logSensitiveActionSuccess: vi.fn(), logSensitiveActionFailure: mocks.auditFailure }))
vi.mock('@/lib/tenants/registry', () => ({ getHomeTenantId: () => '11111111-1111-4111-8111-111111111111' }))
vi.mock('@/lib/cache', () => ({
  scopeCacheKey: (prefix: string) => prefix,
  keyForRefresh: async (key: string) => key,
  isRefreshRequest: () => false,
  cache10min: <T,>(_key: string, load: () => Promise<T>) => load(),
  invalidateCacheScope: vi.fn(),
}))

import { NextRequest } from 'next/server'

import { GET, POST } from '@/app/api/power-platform/licensing/billing-policies/route'

const FIRST = 'https://api.powerplatform.com/licensing/billingPolicies?api-version=2024-10-01'
const page = (names: string[], nextLink?: string) =>
  Response.json({ value: names.map((name) => ({ id: name, name })), ...(nextLink ? { '@odata.nextLink': nextLink } : {}) })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyAuth.mockResolvedValue({ user: { id: 'user-a', email: 'admin@example.test' } })
  mocks.requirePermission.mockReturnValue(null)
  vi.stubGlobal('fetch', mocks.fetch)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('billing plans list', () => {
  it('follows continuation links on the billing plan collection and reports a complete list', async () => {
    const next = 'https://api.powerplatform.com/licensing/billingPolicies?api-version=2024-10-01&$skiptoken=abc'
    mocks.fetch.mockResolvedValueOnce(page(['A'], next)).mockResolvedValueOnce(page(['B']))
    const body = await (await GET(new NextRequest('http://localhost/api/power-platform/licensing/billing-policies'))).json()
    expect(body.value.map((plan: { name: string }) => plan.name)).toEqual(['A', 'B'])
    expect(body.truncated).toBe(false)
    expect(mocks.fetch.mock.calls[0][0]).toBe(FIRST)
    expect(mocks.fetch.mock.calls[1][1]).toMatchObject({ redirect: 'error' })
  })

  it('never sends the bearer token to a continuation link on another host', async () => {
    mocks.fetch.mockResolvedValueOnce(page(['A'], 'https://evil.example.test/licensing/billingPolicies'))
    const body = await (await GET(new NextRequest('http://localhost/api/power-platform/licensing/billing-policies'))).json()
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    // The first page is kept, and the list says it is incomplete instead of looking whole.
    expect(body.truncated).toBe(true)
    expect(body.value).toHaveLength(1)
  })

  it('reports the plan limit as truncated, never as the whole list', async () => {
    const next = 'https://api.powerplatform.com/licensing/billingPolicies?api-version=2024-10-01&$skiptoken=more'
    mocks.fetch.mockImplementation(async () => page(['P'], next))
    const body = await (await GET(new NextRequest('http://localhost/api/power-platform/licensing/billing-policies'))).json()
    expect(body.truncated).toBe(true)
    expect(mocks.fetch.mock.calls.length).toBeLessThanOrEqual(5)
  })

  it('reports an upstream denial as a permission problem, not as an empty list', async () => {
    mocks.fetch.mockResolvedValueOnce(new Response('{"error":"private upstream text"}', { status: 401 }))
    const response = await GET(new NextRequest('http://localhost/api/power-platform/licensing/billing-policies'))
    expect(response.status).toBe(403)
    expect(JSON.stringify(await response.json())).not.toContain('private upstream text')
  })
})

describe('billing plan create', () => {
  const request = () =>
    new NextRequest('http://localhost/api/power-platform/licensing/billing-policies', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Fabrikam plan',
        location: 'unitedstates',
        status: 'Enabled',
        billingInstrument: {
          subscriptionId: '00000000-0000-4000-8000-000000000001',
          resourceGroup: 'rg-fabrikam',
        },
      }),
    })

  it('does not forward the upstream error body to the browser', async () => {
    mocks.fetch.mockResolvedValueOnce(
      Response.json({ error: { message: 'tenant 00000000 request 7c1 failed' } }, { status: 400 }),
    )
    const response = await POST(request())
    expect(response.status).toBe(400)
    const text = JSON.stringify(await response.json())
    expect(text).not.toContain('00000000')
    expect(text).toContain('The billing plan was not created')
    expect(mocks.auditFailure).toHaveBeenCalledTimes(1)
  })
})
