import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  runSection: vi.fn(), token: vi.fn(), read: vi.fn(), write: vi.fn(), refreshKey: vi.fn(), scope: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/cache', () => ({
  scopeCacheKey: mocks.scope, keyForRefresh: mocks.refreshKey, readCachedValue: mocks.read, writeCachedValue: mocks.write,
}))
vi.mock('@/lib/power-platform/purview/client.server', () => ({ acquirePurviewToken: mocks.token }))
vi.mock('@/lib/power-platform/purview/accounts.server', () => ({ discoverAccounts: vi.fn() }))
vi.mock('@/lib/power-platform/purview/sections.server', () => ({ runSection: mocks.runSection }))

import { loadSection } from '@/lib/power-platform/purview/service.server'
import { TENANT_TARGET, parseAccountKey } from '@/lib/power-platform/purview/validation'

const account = parseAccountKey('demo-account.purview.azure.com')!
const session = { user: { email: 'admin@example.test' } } as never
const result = (status: string, rows: Array<{ id: string; name: string }> = []) => ({ section: 'x', status, rows })

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset())
  mocks.token.mockResolvedValue('token')
  mocks.read.mockResolvedValue(undefined)
  mocks.write.mockResolvedValue(true)
  mocks.refreshKey.mockImplementation(async (key: string) => key)
  mocks.scope.mockImplementation((prefix: string, _session: unknown, params: Record<string, string>) => `${prefix}|${JSON.stringify(params)}`)
})

describe('Purview service', () => {
  it('uses the selected account for Data Map sections and the tenant endpoint for Unified Catalog sections', async () => {
    mocks.runSection.mockResolvedValue(result('available'))
    await loadSection(session, account, 'collections')
    expect(mocks.runSection.mock.calls[0][0]).toMatchObject({ host: 'demo-account.purview.azure.com', token: 'token' })
    expect(mocks.scope.mock.calls[0][2]).toEqual({ account: 'demo-account.purview.azure.com', section: 'collections' })

    await loadSection(session, account, 'domains')
    expect(mocks.runSection.mock.calls[1][0]).toMatchObject({ host: 'api.purview-service.microsoft.com' })
    // A tenant-scoped section is shared across account selections.
    expect(mocks.scope.mock.calls[1][2]).toEqual({ account: 'tenant', section: 'domains' })
  })

  it('caches answers per user, but never a transient outage', async () => {
    mocks.runSection.mockResolvedValueOnce(result('no_access')).mockResolvedValueOnce(result('unavailable'))
    await loadSection(session, account, 'scans')
    expect(mocks.write).toHaveBeenCalledTimes(1)
    await loadSection(session, account, 'scans')
    expect(mocks.write).toHaveBeenCalledTimes(1)
  })

  it('serves a cached answer without calling Purview, and Refresh bypasses it', async () => {
    mocks.read.mockResolvedValueOnce(result('available'))
    const cached = await loadSection(session, account, 'collections')
    expect(cached.status).toBe('available')
    expect(mocks.runSection).not.toHaveBeenCalled()

    mocks.runSection.mockResolvedValue(result('available'))
    await loadSection(session, account, 'collections', true)
    expect(mocks.refreshKey).toHaveBeenLastCalledWith(expect.any(String), true)
    expect(mocks.runSection).toHaveBeenCalledTimes(1)
  })

  it('labels Unified Catalog rows with governance domain names read from the domains section', async () => {
    mocks.runSection.mockImplementation(async (ctx: { def: { id: string }; domainNames: Map<string, string> }) =>
      ctx.def.id === 'domains' ? result('available', [{ id: 'd1', name: 'Finance' }]) : { ...result('available'), names: [...ctx.domainNames.entries()] })
    const products = (await loadSection(session, TENANT_TARGET, 'dataProducts')) as unknown as { names: Array<[string, string]> }
    expect(products.names).toEqual([['d1', 'Finance']])

    mocks.runSection.mockImplementation(async (ctx: { def: { id: string }; domainNames: Map<string, string> }) =>
      ctx.def.id === 'domains' ? result('no_access') : { ...result('available'), names: [...ctx.domainNames.entries()] })
    const without = (await loadSection(session, TENANT_TARGET, 'terms')) as unknown as { names: unknown[] }
    expect(without.names).toEqual([])
  })

  it('lets a missing delegated grant escape instead of turning it into a section status', async () => {
    mocks.token.mockRejectedValue(new Error('consent'))
    await expect(loadSection(session, account, 'collections')).rejects.toThrow('consent')
    expect(mocks.runSection).not.toHaveBeenCalled()
  })
})
