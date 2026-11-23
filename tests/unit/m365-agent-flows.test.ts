import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), authorize: vi.fn(), token: vi.fn(), fetch: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.auth,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/getServerToken', () => ({ getServerTokens: async () => ({ accessToken: 'test-graph-token' }) }))
vi.mock('@/lib/ppToken', () => ({ getPowerPlatformDelegatedToken: mocks.token }))
vi.mock('@/lib/graphClient', () => ({ getBapTokenForUser: vi.fn(), getPowerPlatformTokenForUser: mocks.token }))
vi.mock('@/lib/graphFetch', () => ({ fetchWithRetry: mocks.fetch }))
vi.mock('@/lib/cache', () => ({ cache10min: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/power-platform/inventoryAccess.server', () => ({
  authorizeInventoryTenant: mocks.authorize,
  UnsupportedInventoryTenantError: class extends Error { readonly status = 409 },
}))

import { GET } from '@/app/api/power-platform/inventory-reports/[reportId]/route'
import { inventoryReportView } from '@/app/power-platform/inventory-reports/inventoryReportView'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'

const TENANT = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const TYPE = 'microsoft.powerautomate/m365agentflows'
const row = { tenantId: TENANT, name: 'flow-a', displayName: 'Workflow agent flow', lastUsed: null }
const request = (query = '') => GET(
  new NextRequest(`http://localhost/api/power-platform/inventory-reports/m365-agent-flows${query}`),
  { params: Promise.resolve({ reportId: 'm365-agent-flows' }) },
)

describe('M365 workflow agent flow report', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', mocks.fetch)
    mocks.auth.mockResolvedValue({ user: { tenantId: TENANT } })
    mocks.authorize.mockResolvedValue({ tenantId: TENANT })
    mocks.token.mockResolvedValue('delegated-test-token')
    mocks.fetch.mockResolvedValue(Response.json({ data: [row], count: 1, totalRecords: 1, resultTruncated: 1 }))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the specialized deep link and queries the authorized tenant with a delegated POST', async () => {
    expect(inventoryReportView({ report: 'm365-agent-flows' }).reportId).toBe('m365-agent-flows')
    const response = await request(`?tenant=${TENANT}`)
    expect(response.status).toBe(200)
    expect(mocks.authorize).toHaveBeenCalledWith(TENANT)
    const [url, init] = mocks.fetch.mock.calls[0]
    expect(url).toBe('https://api.powerplatform.com/resourcequery/resources/query?api-version=2024-10-01')
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', headers: { Authorization: 'Bearer delegated-test-token' } })
    const query = JSON.parse(init.body)
    expect(query.Options).toEqual({ Top: 100 })
    expect(query.Clauses).toContainEqual({ $type: 'where', FieldName: 'type', Operator: '==', Values: [JSON.stringify(TYPE)] })
    expect(query.Clauses).toContainEqual({ $type: 'where', FieldName: 'tenantId', Operator: '=~', Values: [JSON.stringify(TENANT)] })
    const usage = query.Clauses.find((clause: Record<string, unknown>) => clause.$type === 'join')
    expect(usage.RightTable.Clauses).toContainEqual({ $type: 'where', FieldName: 'tenantId', Operator: '=~', Values: [JSON.stringify(TENANT)] })
    expect(await response.json()).toMatchObject({ data: [row], hasMore: false, resultTruncated: false })
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  })

  it('preserves paging cursors and never treats the numeric not-truncated enum as true', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ data: [row], skipToken: 'next-page', resultTruncated: 0 }))
    const first = await (await request()).json()
    expect(first).toMatchObject({ skipToken: 'next-page', hasMore: true, resultTruncated: true })
    await request('?skipToken=next-page')
    expect(JSON.parse(mocks.fetch.mock.calls[1][1].body).Options).toEqual({ Top: 100, SkipToken: 'next-page' })
  })

  it('accepts a genuinely empty successful page without manufacturing missing data', async () => {
    mocks.fetch.mockResolvedValue(Response.json({ data: [], count: 0, totalRecords: 0, resultTruncated: 1 }))
    expect(await (await request()).json()).toMatchObject({ data: [], count: 0, hasMore: false, resultTruncated: false })
  })

  it('only returns projected resource fields, not unexpected upstream diagnostics', async () => {
    mocks.fetch.mockResolvedValue(Response.json({ data: [{ ...row, privateDiagnostic: 'private value' }], privateDiagnostic: 'private value' }))
    const body = await (await request()).json()
    expect(body.data[0].name).toBe(row.name)
    expect(JSON.stringify(body)).not.toContain('private value')
  })

  it.each([
    { data: [row], skipToken: 'same' },
    { data: [{ ...row, tenantId: OTHER }] },
    { data: [{ displayName: 'Missing identity' }] },
    { value: [] },
    { data: Array.from({ length: 101 }, () => row) },
    { data: [row], count: 0 },
  ])('rejects malformed, cross-tenant, oversized, or repeated pages', async payload => {
    mocks.fetch.mockResolvedValue(Response.json(payload))
    const response = await request('?skipToken=same')
    expect(response.status).toBe(502)
    expect((await response.json()).data).toBeUndefined()
  })

  it('reports truncation without a continuation token instead of claiming completeness', async () => {
    mocks.fetch.mockResolvedValue(Response.json({ data: [row], resultTruncated: 0 }))
    const body = await (await request()).json()
    expect(body).toMatchObject({ resultTruncated: true, hasMore: false })
    expect(body.warning).toMatch(/incomplete|truncated/i)
  })

  it('explains the observed upstream OBO failure without exposing provider diagnostics or asserting missing roles', async () => {
    mocks.fetch.mockResolvedValue(new Response(
      'Failed to acquire OBO token: S2S33107: Failed to get OBO token from PFT exchange. private diagnostic',
      { status: 400 },
    ))
    const response = await request()
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body).toMatchObject({ code: 'inventory_delegated_exchange_failed', upstreamStatus: 400 })
    expect(body.error).toMatch(/delegated.*token exchange/i)
    expect(body.message).toMatch(/sign out.*back in/i)
    expect(body.message).toMatch(/consent|administrator/i)
    expect(body.adminRoleRequired).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('private diagnostic')
    expect(body.data).toBeUndefined()
  })

  it('identifies the observed nested MFA challenge rather than blaming consent or administrator roles', async () => {
    mocks.fetch.mockResolvedValue(new Response(
      'Failed to acquire OBO token: S2S33107: Failed to get OBO token from PFT exchange. AADSTS50076: private diagnostic',
      { status: 400 },
    ))
    const response = await request()
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body).toMatchObject({ code: 'inventory_mfa_required', upstreamStatus: 400, interactionRequired: true })
    expect(body.error).toMatch(/multifactor authentication \(MFA\)/)
    expect(body.message).toMatch(/Azure portal sign-in with MFA/)
    expect(body.message).toMatch(/same account.*intended tenant/)
    expect(body.message).toMatch(/Conditional Access/)
    expect(body.adminRoleRequired).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('private diagnostic')
    expect(body.data).toBeUndefined()
  })

  it.each([401, 403, 429, 503])('preserves an actionable upstream %i failure without returning empty data', async status => {
    mocks.fetch.mockResolvedValue(Response.json({ error: { code: 'AccessDenied', message: 'private diagnostic' } }, { status }))
    const response = await request()
    const body = await response.json()
    expect(response.status).toBe(status === 503 ? 502 : status)
    expect(body.error).not.toBe('Failed to fetch report data')
    expect(body.message).toBeTruthy()
    expect(JSON.stringify(body)).not.toContain('private diagnostic')
    expect(body.data).toBeUndefined()
  })

  it('shows actionable consent guidance when delegated token acquisition itself fails', async () => {
    mocks.token.mockRejectedValue(new DelegatedAuthRequiredError('consent_required', 'Private token diagnostic'))
    const response = await request()
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body).toMatchObject({ code: 'inventory_consent_required', consentRequired: true })
    expect(body.message).toMatch(/ResourceQuery.Resources.Read/)
    expect(JSON.stringify(body)).not.toContain('Private token diagnostic')
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('keeps token-acquisition exchange failures interactive instead of repeatedly expiring the portal session', async () => {
    mocks.token.mockRejectedValue(new DelegatedAuthRequiredError('obo_failed', 'Private token diagnostic'))
    const response = await request()
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(body).toMatchObject({ code: 'inventory_delegated_exchange_failed', interactionRequired: true })
    expect(body.consentRequired).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('Private token diagnostic')
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it.each([new DOMException('Timed out', 'TimeoutError'), new Error('Request timed out after 20000ms: https://api.powerplatform.com')])(
    'returns a real timeout error, not a successful empty/truncated inventory', async error => {
      mocks.fetch.mockRejectedValue(error)
      const response = await request()
      expect(response.status).toBe(504)
      expect((await response.json()).data).toBeUndefined()
    },
  )

  it('rejects unsupported tenant selection before acquiring tokens or calling upstream', async () => {
    mocks.authorize.mockRejectedValue(Object.assign(new Error('Unsupported tenant'), { status: 409 }))
    expect((await request(`?tenant=${OTHER}`)).status).toBe(409)
    expect(mocks.token).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it.each(['?tenant=invalid', `?tenant=${TENANT}&tenant=${OTHER}`, '?skipToken=', '?days=30'])(
    'rejects invalid or unsupported filters: %s', async query => {
      expect((await request(query)).status).toBe(400)
      expect(mocks.fetch).not.toHaveBeenCalled()
    },
  )
})
