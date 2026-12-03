import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ session: vi.fn(), requested: vi.fn(), tenant: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/dal/session', () => ({ verifySession: mocks.session }))
vi.mock('@/lib/dal/tenant-context', () => ({ getRequestedTenantId: mocks.requested }))
vi.mock('@/lib/tenants/registry', () => ({ getTenant: mocks.tenant }))

const HOME = '11111111-1111-4111-8111-111111111111'
const SECONDARY = '22222222-2222-4222-8222-222222222222'
const FOREIGN = '33333333-3333-4333-8333-333333333333'
const UNREGISTERED = '77777777-7777-4777-8777-777777777777'
const OID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER_OID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ADMIN = 'admin@home.example'

type Role = 'admin' | 'operator' | 'viewer'
function session(user: Partial<{
  email: string; tenantId: string; objectId: string; role: Role; emailTrusted: boolean
}> = {}) {
  return { user: { email: 'person@home.example', tenantId: HOME, objectId: OID, role: 'viewer' as Role, accountId: 'subject', ...user } }
}

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'portal-identity-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.resetModules()
  for (const [key, value] of Object.entries({
    HOME_TENANT_ID: HOME, AUTH_AZURE_AD_TENANT_ID: '', AZURE_TENANT_ID: '', AUTH_SIGNIN_TENANT_ID: '',
    RBAC_DEFAULT_ROLE: 'viewer', RBAC_ADMIN_EMAILS: ADMIN, RBAC_OPERATOR_EMAILS: '', RBAC_VIEWER_EMAILS: '',
    RBAC_ADMIN_DOMAINS: '', RBAC_OPERATOR_DOMAINS: '', RBAC_VIEWER_DOMAINS: '',
    RBAC_ADMIN_GROUPS: '', RBAC_OPERATOR_GROUPS: '', RBAC_VIEWER_GROUPS: '',
  })) vi.stubEnv(key, value)
  mocks.session.mockReset()
  mocks.requested.mockReset().mockImplementation(async (requested?: string | null) => requested ?? SECONDARY)
  mocks.tenant.mockReset().mockImplementation(async (id: string) =>
    [HOME, SECONDARY, FOREIGN].includes(id.toLowerCase()) ? { tenantId: id.toLowerCase() } : null)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

async function modules() {
  return {
    ...(await import('@/lib/dal/authorized-tenant')),
    rbac: await import('@/lib/rbac/tenant-rbac'),
  }
}

describe('tenant admission and roles follow the verified (tenant, object ID) pair', () => {
  it('denies a foreign-tenant token that carries the bootstrap admin email', async () => {
    const { authorizeTenant } = await modules()
    mocks.session.mockResolvedValue(session({ email: ADMIN, tenantId: FOREIGN, role: 'admin' }))
    await expect(authorizeTenant('portal.write', SECONDARY)).rejects.toMatchObject({ status: 403 })
    await expect(authorizeTenant('rbac.manage', HOME)).rejects.toMatchObject({ status: 403 })
  })

  it('does not admit an unrelated tenant identity to another tenant even as a default viewer', async () => {
    const { authorizeTenant } = await modules()
    mocks.session.mockResolvedValue(session({ email: 'visitor@other.example', tenantId: FOREIGN, role: 'viewer' }))
    await expect(authorizeTenant('portal.read', SECONDARY)).rejects.toMatchObject({ status: 403 })
  })

  it('keeps the home-tenant bootstrap admin working across registered tenants', async () => {
    const { authorizeTenant } = await modules()
    mocks.session.mockResolvedValue(session({ email: ADMIN, tenantId: HOME, role: 'admin' }))
    await expect(authorizeTenant('rbac.manage', SECONDARY)).resolves.toMatchObject({ tenantId: SECONDARY })
  })

  it('gives other home-tenant users the default role in registered tenants', async () => {
    const { authorizeTenant } = await modules()
    mocks.session.mockResolvedValue(session())
    await expect(authorizeTenant('portal.read', SECONDARY)).resolves.toMatchObject({ tenantId: SECONDARY })
    await expect(authorizeTenant('portal.write', SECONDARY)).rejects.toMatchObject({ status: 403, requiredPermission: 'portal.write' })
  })

  it('keeps the tenant-issued session role for the identity own tenant', async () => {
    const { authorizeTenant } = await modules()
    mocks.session.mockResolvedValue(session({ email: 'native@secondary.example', tenantId: SECONDARY, role: 'operator' }))
    await expect(authorizeTenant('portal.write', SECONDARY)).resolves.toMatchObject({ tenantId: SECONDARY })
    await expect(authorizeTenant('rbac.manage', SECONDARY)).rejects.toMatchObject({ status: 403 })
  })

  it('fails closed when the session lacks the verified tenant or object ID', async () => {
    const { authorizeTenant } = await modules()
    mocks.session.mockResolvedValue(session({ objectId: undefined }))
    await expect(authorizeTenant('portal.read', SECONDARY)).rejects.toMatchObject({ status: 401 })
    mocks.session.mockResolvedValue(session({ tenantId: undefined }))
    await expect(authorizeTenant('portal.read', SECONDARY)).rejects.toMatchObject({ status: 401 })
  })

  it('binds a legacy email assignment to the first valid identity and rejects a different object ID', async () => {
    const { authorizeTenant, rbac } = await modules()
    await rbac.grantRole({ email: 'Person@Home.Example', tenantId: SECONDARY, role: 'operator' })
    mocks.session.mockResolvedValue(session({ email: ' PERSON@home.example ' }))
    await expect(authorizeTenant('portal.write', SECONDARY)).resolves.toMatchObject({ tenantId: SECONDARY })
    mocks.session.mockResolvedValue(session({ objectId: OTHER_OID }))
    await expect(authorizeTenant('portal.write', SECONDARY)).rejects.toMatchObject({ status: 403 })
    mocks.session.mockResolvedValue(session())
    await expect(authorizeTenant('portal.write', SECONDARY)).resolves.toMatchObject({ tenantId: SECONDARY })
  })

  it('does not honor an unbound email assignment for an identity from a tenant that is neither the target nor the operator', async () => {
    const { authorizeTenant, rbac } = await modules()
    await rbac.grantRole({ email: 'person@home.example', tenantId: SECONDARY, role: 'admin' })
    mocks.session.mockResolvedValue(session({ tenantId: FOREIGN }))
    await expect(authorizeTenant('portal.read', SECONDARY)).rejects.toMatchObject({ status: 403 })
  })

  it('does not let a user of the target tenant claim a home operator assignment after it is bound', async () => {
    const { authorizeTenant, rbac } = await modules()
    await rbac.grantRole({ email: 'person@home.example', tenantId: SECONDARY, role: 'admin' })
    mocks.session.mockResolvedValue(session())
    await expect(authorizeTenant('rbac.manage', SECONDARY)).resolves.toBeTruthy()
    mocks.session.mockResolvedValue(session({ tenantId: SECONDARY, objectId: OTHER_OID, role: 'viewer' }))
    await expect(authorizeTenant('rbac.manage', SECONDARY)).rejects.toMatchObject({ status: 403 })
  })

  it('admits a foreign identity only through an explicit (tenant, object ID) grant', async () => {
    const { authorizeTenant, rbac } = await modules()
    await rbac.grantRole({
      email: 'consultant@partner.example', tenantId: SECONDARY, role: 'operator',
      identityTenantId: FOREIGN, objectId: OID,
    })
    const consultant = { email: 'consultant@partner.example', tenantId: FOREIGN, role: 'viewer' as Role }
    mocks.session.mockResolvedValue(session(consultant))
    await expect(authorizeTenant('portal.write', SECONDARY)).resolves.toMatchObject({ tenantId: SECONDARY })
    mocks.session.mockResolvedValue(session({ ...consultant, objectId: OTHER_OID }))
    await expect(authorizeTenant('portal.read', SECONDARY)).rejects.toMatchObject({ status: 403 })
    mocks.session.mockResolvedValue(session({ ...consultant, tenantId: HOME }))
    await expect(authorizeTenant('portal.write', SECONDARY)).rejects.toMatchObject({ status: 403 })
  })

  it('does not use an email assignment when the token marks the email as unverified', async () => {
    const { authorizeTenant, rbac } = await modules()
    await rbac.grantRole({ email: 'person@home.example', tenantId: SECONDARY, role: 'operator' })
    mocks.session.mockResolvedValue(session({ emailTrusted: false }))
    await expect(authorizeTenant('portal.write', SECONDARY)).rejects.toMatchObject({ status: 403 })
  })

  it('requires the tenant to be registered before any role is evaluated', async () => {
    const { rbac } = await modules()
    const admin = session({ email: ADMIN, tenantId: HOME, role: 'admin' })
    await expect(rbac.requireTenantPermission(admin as never, UNREGISTERED, 'portal.read')).resolves.toMatchObject({ status: 403 })
    await expect(rbac.hasTenantPermission(admin as never, UNREGISTERED, 'portal.read')).resolves.toBe(false)
    await expect(rbac.requireTenantPermission(admin as never, SECONDARY, 'portal.read')).resolves.toBeNull()
  })

  it('denies a foreign-tenant identity in requireTenantPermission even with a spoofed admin email', async () => {
    const { rbac } = await modules()
    const attacker = session({ email: ADMIN, tenantId: FOREIGN, role: 'admin' })
    await expect(rbac.requireTenantPermission(attacker as never, SECONDARY, 'portal.write')).resolves.toMatchObject({ status: 403 })
    await expect(rbac.requireTenantPermission(attacker as never, FOREIGN, 'portal.write')).resolves.toBeNull()
  })

  it('records the object-ID binding in the store and removes it on revoke', async () => {
    const { rbac } = await modules()
    await rbac.grantRole({ email: 'person@home.example', tenantId: SECONDARY, role: 'viewer', identityTenantId: HOME, objectId: OID })
    const stored = readFileSync(path.join(root, 'App_Data', 'tenant-rbac.json'), 'utf8')
    expect(stored).toContain(OID)
    await rbac.revokeRole({ email: 'person@home.example', tenantId: SECONDARY })
    expect(readFileSync(path.join(root, 'App_Data', 'tenant-rbac.json'), 'utf8')).not.toContain(OID)
  })
})
