import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), permission: vi.fn(), csrf: vi.fn(), authorize: vi.fn(), account: vi.fn(),
  accounts: vi.fn(), section: vi.fn(), search: vi.fn(), lineage: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.auth, requirePermission: mocks.permission, requireCsrf: mocks.csrf,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  authorizeTenant: mocks.authorize,
  TenantAccessError: class TenantAccessError extends Error {
    constructor(message: string, readonly status: number) { super(message) }
  },
}))
vi.mock('@/lib/accountTenant', () => ({ requireAccountTenantId: mocks.account }))
vi.mock('@/lib/cache', () => ({
  isRefreshRequest: (request: { url: string }) => new URL(request.url).searchParams.get('refresh') === 'true',
}))
vi.mock('@/lib/power-platform/purview/service.server', () => ({
  loadAccounts: mocks.accounts, loadSection: mocks.section, searchAssets: mocks.search, loadLineage: mocks.lineage,
}))

import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { TenantAccessError } from '@/lib/dal/authorized-tenant'
import { GET as accounts } from '@/app/api/power-platform/purview/accounts/route'
import { GET as lineage } from '@/app/api/power-platform/purview/lineage/route'
import { POST as search } from '@/app/api/power-platform/purview/search/route'
import { GET as section } from '@/app/api/power-platform/purview/section/route'

const TENANT = '11111111-1111-4111-8111-111111111111'
const GUID = '22222222-2222-4222-8222-222222222222'
const BASE = 'http://localhost/api/power-platform/purview'
const session = { user: { email: 'admin@example.test' } }

const getSection = (query = '') => section(new NextRequest(`${BASE}/section${query}`))
const getLineage = (query = '') => lineage(new NextRequest(`${BASE}/lineage${query}`))
const post = (body: unknown, raw = false) => search(new NextRequest(`${BASE}/search`, { method: 'POST', body: raw ? String(body) : JSON.stringify(body) }))

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset())
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  mocks.auth.mockResolvedValue(session)
  mocks.permission.mockReturnValue(null)
  mocks.csrf.mockReturnValue(null)
  mocks.authorize.mockResolvedValue({ tenantId: TENANT })
  mocks.account.mockResolvedValue(TENANT)
  mocks.accounts.mockResolvedValue({ accounts: [] })
  mocks.section.mockResolvedValue({ section: 'collections', status: 'available' })
  mocks.search.mockResolvedValue({ status: 'available', rows: [] })
  mocks.lineage.mockResolvedValue({ status: 'empty', nodes: [] })
})

describe('Purview routes: guards', () => {
  it('returns 401 without a session and calls nothing', async () => {
    mocks.auth.mockResolvedValue(null)
    expect((await accounts(new NextRequest(`${BASE}/accounts`))).status).toBe(401)
    expect((await getSection('?section=collections')).status).toBe(401)
    expect((await getLineage(`?guid=${GUID}`)).status).toBe(401)
    expect((await post({})).status).toBe(401)
    for (const mock of [mocks.accounts, mocks.section, mocks.search, mocks.lineage]) expect(mock).not.toHaveBeenCalled()
  })

  it('returns 403 without the portal.read permission', async () => {
    mocks.permission.mockReturnValue(Response.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await getSection('?section=collections')).status).toBe(403)
    expect((await post({})).status).toBe(403)
    expect(mocks.section).not.toHaveBeenCalled()
  })

  it('requires CSRF on the search POST before anything else is read', async () => {
    mocks.csrf.mockReturnValue(Response.json({ error: 'CSRF validation failed' }, { status: 403 }))
    const response = await post({ keywords: 'x' })
    expect(response.status).toBe(403)
    expect(mocks.search).not.toHaveBeenCalled()
    expect(mocks.permission).not.toHaveBeenCalled()
  })

  it('refuses a selected tenant that is not the signed-in organization', async () => {
    mocks.account.mockResolvedValue('99999999-9999-4999-8999-999999999999')
    const response = await getSection('?section=collections')
    expect(response.status).toBe(409)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(mocks.section).not.toHaveBeenCalled()
  })

  it('maps tenant authorization failures to their status', async () => {
    mocks.authorize.mockRejectedValue(new TenantAccessError('Forbidden', 403))
    expect((await getSection('?section=collections')).status).toBe(403)
  })
})

describe('Purview routes: request validation', () => {
  it('accepts only a known section and an allowed Purview account', async () => {
    for (const query of [
      '', '?section=nope', '?section=collections&account=evil.test',
      '?section=collections&account=https://demo-account.purview.azure.com',
      '?section=collections&account=169.254.169.254',
    ]) expect((await getSection(query)).status, query).toBe(400)
    expect(mocks.section).not.toHaveBeenCalled()

    const response = await getSection('?section=scans&account=Demo-Account.purview.azure.com&refresh=true')
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(mocks.section).toHaveBeenCalledWith(session, expect.objectContaining({ host: 'demo-account.purview.azure.com' }), 'scans', true)
    await getSection('?section=domains')
    expect(mocks.section).toHaveBeenLastCalledWith(session, expect.objectContaining({ kind: 'tenant' }), 'domains', false)
  })

  it('accepts a search body made only of validated fields and rejects anything else', async () => {
    const rejected: unknown[] = [
      { account: 'evil.test' },
      { keywords: 'x'.repeat(201) },
      { keywords: 'bad\u0000char' },
      { limit: 500 },
      { offset: 5000 },
      { filters: { entityType: 'a"b' } },
      { filters: { unknown: 'x' } },
      { filter: { or: [] } },
      { query: 'raw' },
    ]
    for (const body of rejected) expect((await post(body)).status, JSON.stringify(body)).toBe(400)
    expect((await post('{not json', true)).status).toBe(400)
    expect(mocks.search).not.toHaveBeenCalled()

    const ok = await post({ account: 'tenant', keywords: 'orders', filters: { entityType: 'dataverse_table' }, limit: 10, offset: 20 })
    expect(ok.status).toBe(200)
    expect(mocks.search).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tenant' }), { keywords: 'orders', filters: { entityType: 'dataverse_table' }, limit: 10, offset: 20 })
    await post({})
    expect(mocks.search).toHaveBeenLastCalledWith(expect.anything(), { keywords: '', filters: {}, limit: 25, offset: 0 })
  })

  it('requires a GUID asset id for lineage so it cannot change the request path', async () => {
    for (const query of ['', '?guid=../../account', '?guid=not-a-guid', `?guid=${GUID}&direction=SIDEWAYS`, `?guid=${GUID}&depth=9`, `?guid=${GUID}&depth=abc`]) {
      expect((await getLineage(query)).status, query).toBe(400)
    }
    expect(mocks.lineage).not.toHaveBeenCalled()
    expect((await getLineage(`?guid=${GUID}`)).status).toBe(200)
    expect(mocks.lineage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tenant' }), GUID, 'BOTH', 3)
  })
})

describe('Purview routes: failures are reported honestly', () => {
  it('reports a missing delegated grant as a 401 flagged consentRequired with a short vetted detail', async () => {
    const detail = 'Microsoft Purview consent is missing. An administrator must grant this app the delegated permission.'
    mocks.section.mockRejectedValue(new DelegatedAuthRequiredError('consent_required', 'AADSTS65001 raw text', ['https://purview.azure.net/.default'], detail))
    const response = await getSection('?section=collections')
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(body).toMatchObject({ error: 'reauth_required', consentRequired: true, details: detail })
    expect(body.details.length).toBeLessThan(300)
    expect(JSON.stringify(body)).not.toContain('AADSTS65001')
  })

  it('returns a Purview role gap as a section status with HTTP 200, not as a session failure', async () => {
    mocks.section.mockResolvedValue({ section: 'datasources', status: 'no_access', note: 'Role needed: Data Source Administrator.' })
    const response = await getSection('?section=datasources')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: 'no_access' })
  })

  it('does not leak an unexpected error message', async () => {
    mocks.accounts.mockRejectedValue(new Error('token=secret-value'))
    const response = await accounts(new NextRequest(`${BASE}/accounts`))
    expect(response.status).toBe(500)
    expect((await response.json()).error).toBe('Failed to load Microsoft Purview data')
  })
})
