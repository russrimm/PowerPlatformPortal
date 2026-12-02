import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ arm: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/graphClient', () => ({ getAzureTokenForUser: mocks.arm, getPurviewDataGovernanceTokenForUser: vi.fn() }))

import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { MAX_ACCOUNTS, discoverAccounts, parseAccountRows } from '@/lib/power-platform/purview/accounts.server'

const jsonResponse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  mocks.arm.mockReset().mockResolvedValue('arm-token')
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => vi.unstubAllGlobals())

describe('Purview account discovery', () => {
  it('keeps only valid account names, derives the host itself, and reports truncation', () => {
    const rows = [
      { name: 'Demo-One', location: 'eastus2', sku: 'Standard', provisioningState: 'Succeeded', publicNetworkAccess: 'Enabled', privateEndpoints: 2 },
      { name: 'evil.test/x' },
      { name: 'ab' },
      { name: 7 },
      null,
    ]
    const parsed = parseAccountRows(rows)
    expect(parsed.accounts).toHaveLength(1)
    expect(parsed.accounts[0]).toMatchObject({ key: 'demo-one.purview.azure.com', host: 'demo-one.purview.azure.com', source: 'resource_graph', privateEndpoints: 2, location: 'eastus2' })
    expect(parsed.truncated).toBe(false)

    const many = Array.from({ length: MAX_ACCOUNTS + 1 }, (_, index) => ({ name: `acct-${String(index).padStart(3, '0')}` }))
    expect(parseAccountRows(many)).toMatchObject({ truncated: true })
    expect(parseAccountRows(many).accounts).toHaveLength(MAX_ACCOUNTS)
    expect(parseAccountRows('nope')).toEqual({ accounts: [], truncated: false })
  })

  it('always offers the tenant endpoint first and lists accounts read through Azure Resource Graph as the user', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { data: [{ name: 'demo-one' }] }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await discoverAccounts()
    expect(result.accounts.map((account) => account.key)).toEqual(['tenant', 'demo-one.purview.azure.com'])
    expect(result.discovery.status).toBe('ok')
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('management.azure.com/providers/Microsoft.ResourceGraph/resources')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer arm-token')
    expect(String(init.body)).toContain("microsoft.purview/accounts")
  })

  it('says what is missing instead of hiding the gap, and still offers the tenant endpoint', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse(403, { error: { code: 'AuthorizationFailed' } })).mockResolvedValueOnce(jsonResponse(500, {})).mockRejectedValueOnce(new Error('boom')))
    const denied = await discoverAccounts()
    expect(denied.accounts.map((account) => account.key)).toEqual(['tenant'])
    expect(denied.discovery).toMatchObject({ status: 'no_access' })
    expect(denied.discovery.note).toContain('Reader access')
    expect((await discoverAccounts()).discovery.status).toBe('unavailable')
    expect((await discoverAccounts()).discovery.status).toBe('unavailable')
  })

  it('reports a missing Azure grant as unavailable discovery without failing the page', async () => {
    mocks.arm.mockRejectedValue(new DelegatedAuthRequiredError('consent_required', 'AADSTS65001', ['https://management.azure.com/user_impersonation']))
    const result = await discoverAccounts()
    expect(result.discovery.status).toBe('unavailable')
    expect(result.discovery.note).toContain('consent')
    expect(result.accounts).toHaveLength(1)

    mocks.arm.mockRejectedValue(new DelegatedAuthRequiredError('no_session', 'No tokens'))
    expect((await discoverAccounts()).discovery.note).toContain('Azure token was not available')
  })
})
