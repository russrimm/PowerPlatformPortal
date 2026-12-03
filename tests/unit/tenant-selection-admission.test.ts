import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  values: new Map<string, string>(),
  requestHeaders: new Headers(),
  account: null as string | null,
  session: null as unknown,
  authFails: false,
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/accountTenant', () => ({
  getAccountTenantId: async () => state.account,
  getAccountPreferenceKey: async () => state.account,
}))
vi.mock('next/headers', () => ({
  headers: async () => state.requestHeaders,
  cookies: async () => ({
    get: (name: string) => (state.values.has(name) ? { name, value: state.values.get(name) } : undefined),
    set: ({ name, value }: { name: string; value: string }) => state.values.set(name, value),
    delete: (name: string) => state.values.delete(name),
  }),
}))
vi.mock('@/lib/auth', () => ({
  auth: async () => {
    if (state.authFails) throw new Error('auth unavailable')
    return state.session
  },
}))

const HOME = '11111111-1111-4111-8111-111111111111'
const SECONDARY = '22222222-2222-4222-8222-222222222222'
const FOREIGN = '33333333-3333-4333-8333-333333333333'
const OID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const registered = [HOME, SECONDARY, FOREIGN]
vi.mock('@/lib/tenants/registry', () => ({
  getHomeTenantId: () => HOME,
  getTenant: async (id: string) => (registered.includes(id.toLowerCase()) ? { tenantId: id.toLowerCase() } : null),
}))

let root: string
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'portal-selection-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.resetModules()
  for (const [key, value] of Object.entries({
    HOME_TENANT_ID: HOME, AUTH_AZURE_AD_TENANT_ID: '', AZURE_TENANT_ID: '', AUTH_SIGNIN_TENANT_ID: '',
    RBAC_DEFAULT_ROLE: 'viewer', RBAC_ADMIN_EMAILS: '', RBAC_OPERATOR_EMAILS: '', RBAC_VIEWER_EMAILS: '',
    NODE_ENV: 'development', NEXT_PUBLIC_AUTH_COOKIE_NAMESPACE: '', AUTH_COOKIE_NAMESPACE: '', NEXTAUTH_COOKIE_NAMESPACE: '',
  })) vi.stubEnv(key, value)
  state.values.clear()
  state.requestHeaders = new Headers()
  state.authFails = false
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function signIn(tenantId: string) {
  state.account = tenantId
  state.session = { user: { email: 'person@home.example', tenantId, objectId: OID, role: 'viewer' }, expires: '' }
}
const select = (tenantId: string) =>
  state.requestHeaders.set('x-portal-request-url', `http://localhost:3101/api/report?tenant=${tenantId}`)

describe('client-controlled tenant selection never reaches an unadmitted tenant', () => {
  it('ignores a ?tenant= override of a registered tenant the identity is not admitted to', async () => {
    const { getAuthorizedActiveTenantId } = await import('@/lib/dal/tenant-context')
    signIn(FOREIGN)
    select(SECONDARY)
    await expect(getAuthorizedActiveTenantId()).resolves.toBe(FOREIGN)
  })

  it('ignores a forged selection cookie the same way', async () => {
    const { getAuthorizedActiveTenantId } = await import('@/lib/dal/tenant-context')
    signIn(FOREIGN)
    state.values.set(`portal_active_tenant.${FOREIGN}`, SECONDARY)
    state.values.set('portal_active_tenant', SECONDARY)
    await expect(getAuthorizedActiveTenantId()).resolves.toBe(FOREIGN)
  })

  it('honors the override for the operator tenant identity and for the identity own tenant', async () => {
    const { getAuthorizedActiveTenantId } = await import('@/lib/dal/tenant-context')
    signIn(HOME)
    select(SECONDARY)
    await expect(getAuthorizedActiveTenantId()).resolves.toBe(SECONDARY)
    signIn(SECONDARY)
    await expect(getAuthorizedActiveTenantId()).resolves.toBe(SECONDARY)
  })

  it('fails closed to the signed-in organization when authorization cannot be evaluated', async () => {
    const { getAuthorizedActiveTenantId } = await import('@/lib/dal/tenant-context')
    signIn(HOME)
    select(SECONDARY)
    state.authFails = true
    await expect(getAuthorizedActiveTenantId()).resolves.toBe(HOME)
  })
})
