import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => ({ readFile: vi.fn(), writeFile: vi.fn(), mkdir: vi.fn(), rename: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('fs', () => ({ promises: disk }))
vi.mock('@/lib/accountTenant', () => ({ getAccountTenantId: async () => null }))
import { _clearCache, addTenant, listTenants } from '@/lib/tenants/registry'

describe('tenant registry persistence failures', () => {
  beforeEach(() => {
    _clearCache()
    vi.clearAllMocks()
    vi.stubEnv('HOME_TENANT_ID', '')
    vi.stubEnv('AUTH_AZURE_AD_TENANT_ID', '')
    vi.stubEnv('AZURE_TENANT_ID', '')
  })

  it('allows a new installation with no registry file', async () => {
    disk.readFile.mockRejectedValue(Object.assign(new Error('Missing file'), { code: 'ENOENT' }))
    await expect(listTenants()).resolves.toEqual([])
  })

  it.each(['invalid JSON', '{"version":1,"tenants":{}}', '{"tenants":[{"tenantId":123}]}'])(
    'reports invalid persisted configuration instead of showing an empty registry: %s',
    async content => {
      disk.readFile.mockResolvedValue(content)
      await expect(listTenants()).rejects.toThrow()
    },
  )

  it('does not overwrite an unreadable registry while adding a tenant', async () => {
    disk.readFile.mockRejectedValue(Object.assign(new Error('Access denied'), { code: 'EACCES' }))
    await expect(addTenant({
      tenantId: '11111111-1111-4111-8111-111111111111',
      displayName: 'Example', authMode: 'delegated',
    })).rejects.toThrow('Access denied')
    expect(disk.writeFile).not.toHaveBeenCalled()
  })
})
