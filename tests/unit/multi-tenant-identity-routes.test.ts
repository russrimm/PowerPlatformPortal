import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), listTenants: vi.fn(), getTenant: vi.fn(), addTenant: vi.fn(), removeTenant: vi.fn(),
  updateHealth: vi.fn(), graphFetch: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/auth', () => ({ auth: mocks.auth }))
vi.mock('@/lib/dal/tenant-context', () => ({
  getRequestedTenantId: async () => null, getActiveTenantId: async () => null,
}))
vi.mock('@/lib/graphClient', () => ({ getGraphClientForUser: vi.fn() }))
vi.mock('@/lib/csrf', () => ({ validateCsrf: () => ({ ok: true }) }))
vi.mock('@/lib/securityAudit', () => ({
  logSensitiveActionSuccess: vi.fn(), logSensitiveActionFailure: vi.fn(), persistAuditOutcome: vi.fn(async () => true),
}))
vi.mock('@/lib/tenants/registry', () => ({
  listTenants: mocks.listTenants, getTenant: mocks.getTenant, addTenant: mocks.addTenant,
  removeTenant: mocks.removeTenant, updateTenantHealth: mocks.updateHealth,
}))
vi.mock('@/lib/tenants/tenantFetch', () => ({ tenantGraphFetch: mocks.graphFetch }))

const HOME = '11111111-1111-4111-8111-111111111111'
const SECONDARY = '22222222-2222-4222-8222-222222222222'
const FOREIGN = '33333333-3333-4333-8333-333333333333'
const UNREGISTERED = '77777777-7777-4777-8777-777777777777'
const OID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ADMIN = 'admin@home.example'

type Role = 'admin' | 'operator' | 'viewer'
const sessionFor = (user: { email?: string; tenantId: string; role: Role; objectId?: string }) =>
  ({ user: { email: 'person@home.example', objectId: OID, accountId: 'subject', ...user }, expires: '' })
const homeAdmin = () => sessionFor({ email: ADMIN, tenantId: HOME, role: 'admin' })
const foreignAdmin = () => sessionFor({ email: ADMIN, tenantId: FOREIGN, role: 'admin' })

const registered = [
  { tenantId: HOME, displayName: 'Home', authMode: 'delegated', isHome: true },
  { tenantId: SECONDARY, displayName: 'Secondary', authMode: 'app-only', appOnlyClientId: 'client-id-1234', appOnlySecretRef: 'secret-ref' },
  { tenantId: FOREIGN, displayName: 'Foreign', authMode: 'delegated' },
]

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'portal-identity-routes-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.resetModules()
  for (const [key, value] of Object.entries({
    HOME_TENANT_ID: HOME, AUTH_AZURE_AD_TENANT_ID: '', AZURE_TENANT_ID: '', AUTH_SIGNIN_TENANT_ID: '',
    RBAC_DEFAULT_ROLE: 'viewer', RBAC_ADMIN_EMAILS: ADMIN, RBAC_OPERATOR_EMAILS: '', RBAC_VIEWER_EMAILS: '',
    RBAC_ADMIN_DOMAINS: '', RBAC_OPERATOR_DOMAINS: '', RBAC_VIEWER_DOMAINS: '',
  })) vi.stubEnv(key, value)
  mocks.auth.mockReset()
  mocks.listTenants.mockReset().mockResolvedValue(registered)
  mocks.getTenant.mockReset().mockImplementation(async (id: string) =>
    registered.find(t => t.tenantId === id.toLowerCase()) ?? null)
  mocks.addTenant.mockReset().mockImplementation(async (input: object) => ({ ...input }))
  mocks.removeTenant.mockReset().mockResolvedValue(undefined)
  mocks.updateHealth.mockReset().mockResolvedValue(undefined)
  mocks.graphFetch.mockReset().mockResolvedValue({})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const json = (url: string, method: string, body?: unknown) =>
  new NextRequest(`https://portal.example.test${url}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
const grant = (body: Record<string, unknown>) => json('/api/multi-tenant/roles', 'POST', body)

describe('role management routes', () => {
  it('rejects a foreign-tenant admin (spoofed operator email) and writes nothing', async () => {
    const route = await import('@/app/api/multi-tenant/roles/route')
    mocks.auth.mockResolvedValue(foreignAdmin())
    const response = await route.POST(grant({ email: 'attacker@evil.example', tenantId: SECONDARY, role: 'admin' }))
    expect(response.status).toBe(403)
    const tenantRbac = await import('@/lib/rbac/tenant-rbac')
    expect(await tenantRbac.listAllOverrides()).toEqual([])
    expect((await route.DELETE(json(`/api/multi-tenant/roles?email=a%40b.example&tenantId=${SECONDARY}`, 'DELETE'))).status).toBe(403)
  })

  it('lets the operator tenant admin manage a registered tenant, with optional identity binding', async () => {
    const route = await import('@/app/api/multi-tenant/roles/route')
    const tenantRbac = await import('@/lib/rbac/tenant-rbac')
    mocks.auth.mockResolvedValue(homeAdmin())
    expect((await route.POST(grant({ email: 'Colleague@Home.Example', tenantId: SECONDARY, role: 'operator' }))).status).toBe(200)
    const bound = await route.POST(grant({
      email: 'partner@other.example', tenantId: SECONDARY, role: 'viewer', identityTenantId: FOREIGN, objectId: OID,
    }))
    expect(bound.status).toBe(200)
    expect(await tenantRbac.listAllOverrides()).toEqual(expect.arrayContaining([
      expect.objectContaining({ email: 'colleague@home.example', role: 'operator', bound: false }),
      expect.objectContaining({ email: 'partner@other.example', role: 'viewer', bound: true }),
    ]))
    expect((await route.POST(grant({ email: 'x@home.example', tenantId: SECONDARY, role: 'viewer', objectId: OID }))).status).toBe(400)
  })

  it('lets an admin of the target tenant manage that tenant, and refuses unregistered tenants', async () => {
    const route = await import('@/app/api/multi-tenant/roles/route')
    mocks.auth.mockResolvedValue(sessionFor({ email: 'native@secondary.example', tenantId: SECONDARY, role: 'admin' }))
    expect((await route.POST(grant({ email: 'native2@secondary.example', tenantId: SECONDARY, role: 'viewer' }))).status).toBe(200)
    expect((await route.POST(grant({ email: 'native2@secondary.example', tenantId: HOME, role: 'admin' }))).status).toBe(403)
    mocks.auth.mockResolvedValue(homeAdmin())
    expect((await route.POST(grant({ email: 'x@home.example', tenantId: UNREGISTERED, role: 'viewer' }))).status).toBe(403)
  })

  it('lists only overrides for tenants the caller can view', async () => {
    const route = await import('@/app/api/multi-tenant/roles/route')
    const tenantRbac = await import('@/lib/rbac/tenant-rbac')
    await tenantRbac.grantRole({ email: 'person@home.example', tenantId: SECONDARY, role: 'operator' })
    mocks.auth.mockResolvedValue(sessionFor({ email: 'ops@evil.example', tenantId: FOREIGN, role: 'operator' }))
    expect(await (await route.GET()).json()).toEqual({ overrides: [] })
    mocks.auth.mockResolvedValue(homeAdmin())
    expect((await (await route.GET()).json()).overrides).toHaveLength(1)
  })
})

describe('tenant registry routes', () => {
  const addBody = { tenantId: UNREGISTERED, displayName: 'New', authMode: 'delegated' }

  it('keeps registry changes to the operator tenant', async () => {
    const collection = await import('@/app/api/multi-tenant/tenants/route')
    const item = await import('@/app/api/multi-tenant/tenants/[tenantId]/route')
    mocks.auth.mockResolvedValue(foreignAdmin())
    expect((await collection.POST(json('/api/multi-tenant/tenants', 'POST', addBody))).status).toBe(403)
    expect((await item.DELETE(json(`/api/multi-tenant/tenants/${SECONDARY}`, 'DELETE'), { params: Promise.resolve({ tenantId: SECONDARY }) })).status).toBe(403)
    expect(mocks.addTenant).not.toHaveBeenCalled()
    expect(mocks.removeTenant).not.toHaveBeenCalled()
    mocks.auth.mockResolvedValue(homeAdmin())
    expect((await collection.POST(json('/api/multi-tenant/tenants', 'POST', addBody))).status).toBe(201)
    expect((await item.DELETE(json(`/api/multi-tenant/tenants/${SECONDARY}`, 'DELETE'), { params: Promise.resolve({ tenantId: SECONDARY }) })).status).toBe(200)
  })

  it('lists only admitted tenants and shows credential references only to managers', async () => {
    const route = await import('@/app/api/multi-tenant/tenants/route')
    mocks.auth.mockResolvedValue(sessionFor({ email: 'visitor@evil.example', tenantId: FOREIGN, role: 'viewer' }))
    const foreign = (await (await route.GET()).json()).tenants
    expect(foreign.map((t: { tenantId: string }) => t.tenantId)).toEqual([FOREIGN])

    mocks.auth.mockResolvedValue(sessionFor({ tenantId: HOME, role: 'viewer' }))
    const viewer = (await (await route.GET()).json()).tenants
    expect(viewer.map((t: { tenantId: string }) => t.tenantId)).toEqual([HOME, SECONDARY, FOREIGN])
    expect(viewer.find((t: { tenantId: string }) => t.tenantId === SECONDARY)).not.toHaveProperty('appOnlySecretRef')

    mocks.auth.mockResolvedValue(homeAdmin())
    const admin = (await (await route.GET()).json()).tenants
    expect(admin.find((t: { tenantId: string }) => t.tenantId === SECONDARY)).toMatchObject({ appOnlySecretRef: 'secret-ref', effectiveRole: 'admin' })
  })

  it('does not run stored-credential health probes for identities outside the tenant', async () => {
    const route = await import('@/app/api/multi-tenant/tenants/[tenantId]/health-check/route')
    const call = () => route.POST(json(`/api/multi-tenant/tenants/${SECONDARY}/health-check`, 'POST'), { params: Promise.resolve({ tenantId: SECONDARY }) })
    mocks.auth.mockResolvedValue(foreignAdmin())
    expect((await call()).status).toBe(403)
    expect(mocks.graphFetch).not.toHaveBeenCalled()
    mocks.auth.mockResolvedValue(homeAdmin())
    expect((await call()).status).toBe(200)
    expect(mocks.graphFetch).toHaveBeenCalledTimes(1)
  })
})

describe('role audit trail', () => {
  it('shows entries only for tenants the caller may audit', async () => {
    mkdirSync(path.join(root, 'App_Data'), { recursive: true })
    const lines = [
      { ts: '1', action: 'grant', actor: ADMIN, target: 'a@home.example', tenantId: SECONDARY, from: null, to: 'viewer' },
      { ts: '2', action: 'grant', actor: 'x@evil.example', target: 'b@evil.example', tenantId: FOREIGN, from: null, to: 'viewer' },
    ].map(entry => JSON.stringify(entry)).join('\n')
    writeFileSync(path.join(root, 'App_Data', 'tenant-rbac-audit.jsonl'), lines)
    const route = await import('@/app/api/multi-tenant/audit/route')
    mocks.auth.mockResolvedValue(sessionFor({ email: 'ops@evil.example', tenantId: FOREIGN, role: 'operator' }))
    const foreign = await (await route.GET(json('/api/multi-tenant/audit', 'GET'))).json()
    expect(foreign.entries.map((e: { tenantId: string }) => e.tenantId)).toEqual([FOREIGN])
    mocks.auth.mockResolvedValue(homeAdmin())
    const home = await (await route.GET(json('/api/multi-tenant/audit', 'GET'))).json()
    expect(home.entries).toHaveLength(2)
  })
})
