import { beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({
  session: vi.fn(), selected: vi.fn(), tenant: vi.fn(), role: vi.fn(), account: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/dal/session', () => ({ verifySession: mocks.session }))
vi.mock('@/lib/dal/tenant-context', () => ({ getRequestedTenantId: mocks.selected }))
vi.mock('@/lib/tenants/registry', () => ({ getTenant: mocks.tenant }))
vi.mock('@/lib/rbac/tenant-rbac', () => ({ resolveRoleForSession: mocks.role }))
vi.mock('@/lib/accountTenant', () => ({ requireAccountTenantId: mocks.account }))
vi.mock('@/lib/redis/client', () => ({
  createRedisClient: () => null, isRedisEnabledForRuntime: () => false,
}))

import { authorizeTenant } from '@/lib/dal/authorized-tenant'
import { authorizeInventoryTenant } from '@/lib/power-platform/inventoryAccess.server'
import { scopeCacheKey } from '@/lib/cache'

const OLD = '11111111-1111-4111-8111-111111111111'
const NEW = '22222222-2222-4222-8222-222222222222'
describe('verified organization versus explicitly authorized resource scope', () => {
  beforeEach(() => {
    vi.stubEnv('RBAC_DEFAULT_ROLE', 'viewer')
    for (const role of ['ADMIN', 'OPERATOR', 'VIEWER']) {
      vi.stubEnv(`RBAC_${role}_EMAILS`, '')
      vi.stubEnv(`RBAC_${role}_DOMAINS`, '')
    }
    mocks.session.mockResolvedValue({
      user: { tenantId: NEW, objectId: NEW, email: 'admin@example.test', role: 'admin' },
    })
    mocks.account.mockResolvedValue(NEW)
    mocks.selected.mockImplementation(async requested => requested ?? NEW)
    mocks.tenant.mockImplementation(async id => [OLD, NEW].includes(id) ? { tenantId: id } : null)
    mocks.role.mockReset().mockImplementation(async (session, tenant) =>
      session.user.tenantId === tenant ? session.user.role : null)
  })

  it('uses the verified directory role only in its issuing organization', async () => {
    await expect(authorizeTenant('rbac.manage')).resolves.toMatchObject({ tenantId: NEW })
    await expect(authorizeTenant('rbac.manage', OLD)).rejects.toMatchObject({ status: 403 })
  })

  it('preserves explicit registered/per-tenant authorization without inventing secondary inventory support', async () => {
    mocks.role.mockResolvedValue('admin')
    await expect(authorizeTenant('rbac.manage', OLD)).resolves.toMatchObject({ tenantId: OLD })
    await expect(authorizeInventoryTenant(OLD)).rejects.toMatchObject({ status: 409 })
    await expect(authorizeInventoryTenant()).resolves.toMatchObject({ tenantId: NEW })
    mocks.tenant.mockResolvedValue(null)
    await expect(authorizeTenant('portal.read', OLD)).rejects.toMatchObject({ status: 403 })
  })

  it('isolates cached responses for both account switches and resource selection changes', () => {
    const user = { email: 'admin@example.test', tenantId: NEW, resourceTenantId: NEW }
    const native = scopeCacheKey('unit:inventory', { user })
    expect(scopeCacheKey('unit:inventory', { user: { ...user, tenantId: OLD } })).not.toBe(native)
    expect(scopeCacheKey('unit:inventory', { user: { ...user, resourceTenantId: OLD } })).not.toBe(native)
  })
})
