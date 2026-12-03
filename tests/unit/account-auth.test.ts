import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextAuthConfig } from 'next-auth'
import type { JWT } from 'next-auth/jwt'

const state = vi.hoisted(() => ({
  config: null as NextAuthConfig | null,
  verifyIdentity: vi.fn(), store: { get: vi.fn(), set: vi.fn(), delete: vi.fn() },
}))
vi.mock('next-auth', () => ({
  default: (config: NextAuthConfig) => {
    state.config = config
    return { auth: vi.fn(), handlers: {}, signIn: vi.fn(), signOut: vi.fn() }
  },
}))
vi.mock('next-auth/providers/azure-ad', () => ({ default: (config: object) => ({ id: 'azure-ad', ...config }) }))
vi.mock('@/lib/entraIdentity', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/entraIdentity')>(),
  verifyEntraIdentity: state.verifyIdentity,
}))
vi.mock('@/lib/tokenStore', () => ({ tokenStore: state.store }))

import { hasCurrentSessionAuthBinding, getSessionAuthBinding } from '@/lib/sessionAuthBinding'

const OLD = '11111111-1111-4111-8111-111111111111'
const NEW = '22222222-2222-4222-8222-222222222222'
const CLIENT = '33333333-3333-4333-8333-333333333333'
const claims = (tenantId = NEW) => ({
  tid: tenantId, oid: tenantId, sub: 'unit-account',
  iss: `https://login.microsoftonline.com/${tenantId}/v2.0`,
  preferred_username: 'admin@example.test',
})
const binding = (tenantId = NEW) => ({
  provider: 'azure-ad' as const, tenantId: 'organizations', clientId: CLIENT,
  accountTenantId: tenantId, issuer: claims(tenantId).iss, subject: 'unit-account', objectId: tenantId,
})
async function jwtCallback(token: JWT, account?: object) {
  const callback = state.config!.callbacks!.jwt!
  return callback({ token, account, user: { id: 'unit-account' }, trigger: account ? 'signIn' : undefined } as Parameters<typeof callback>[0])
}

describe('account switches, session binding and refresh', () => {
  beforeEach(async () => {
    vi.resetModules()
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('AUTH_DISABLED', '')
    vi.stubEnv('AUTH_SIGNIN_TENANT_ID', '')
    vi.stubEnv('AZURE_TENANT_ID', OLD)
    vi.stubEnv('AUTH_AZURE_AD_TENANT_ID', OLD)
    vi.stubEnv('AZURE_CLIENT_ID', CLIENT)
    vi.stubEnv('AZURE_CLIENT_SECRET', 'unit-test-only-placeholder')
    vi.stubEnv('AUTH_MICROSOFT_ENTRA_ID_ID', '')
    vi.stubEnv('AUTH_MICROSOFT_ENTRA_ID_SECRET', '')
    vi.stubEnv('AUTH_AZURE_AD_CLIENT_ID', '')
    vi.stubEnv('AUTH_AZURE_AD_CLIENT_SECRET', '')
    state.verifyIdentity.mockReset().mockResolvedValue(claims())
    state.store.get.mockReset()
    state.store.set.mockReset()
    state.store.delete.mockReset()
    await import('@/lib/auth')
  })

  it('builds organizations authorization/token endpoints and always requests account selection', () => {
    expect(state.config!.providers[0]).toMatchObject({
      issuer: 'https://login.microsoftonline.com/organizations/v2.0',
      authorization: { url: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize', params: { prompt: 'select_account' } },
      token: { url: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token' },
    })
  })

  it('derives role and organization only from verified claims, not unsigned account.profile or the UPN', async () => {
    const token = await jwtCallback({}, {
      provider: 'azure-ad', id_token: 'unit-id-token', access_token: 'unit-access',
      profile: { tid: OLD, roles: ['PortalAdmin'] },
    })
    expect(token).toMatchObject({ authBinding: binding(), email: 'admin@example.test', role: 'viewer' })
    expect(state.verifyIdentity).toHaveBeenCalledWith('unit-id-token', CLIENT, 'organizations')
    state.verifyIdentity.mockRejectedValueOnce(new Error('Invalid Entra signature'))
    await expect(jwtCallback({}, { provider: 'azure-ad', id_token: 'untrusted' })).rejects.toThrow('Invalid Entra signature')
  })

  it('keeps new and old organization sessions distinct and invalidates pre-fix/config-changed bindings', async () => {
    expect(hasCurrentSessionAuthBinding({ authProvider: 'azure-ad', authBinding: getSessionAuthBinding('azure-ad') })).toBe(false)
    expect(hasCurrentSessionAuthBinding({ authProvider: 'azure-ad', authBinding: binding() })).toBe(true)
    expect(hasCurrentSessionAuthBinding({ authProvider: 'azure-ad', authBinding: { ...binding(), issuer: claims(OLD).iss } })).toBe(false)
    vi.stubEnv('AZURE_CLIENT_ID', OLD)
    expect(hasCurrentSessionAuthBinding({ authProvider: 'azure-ad', authBinding: binding() })).toBe(false)
  })

  it('invalidates sessions issued before the object ID was bound to the session', () => {
    const { objectId: _objectId, ...legacy } = binding()
    expect(hasCurrentSessionAuthBinding({ authProvider: 'azure-ad', authBinding: legacy })).toBe(false)
    expect(hasCurrentSessionAuthBinding({ authProvider: 'azure-ad', authBinding: { ...binding(), objectId: 'not-a-guid' } })).toBe(false)
  })

  it('does not turn another tenant user with the operator email into an admin (nOAuth)', async () => {
    vi.stubEnv('HOME_TENANT_ID', OLD)
    vi.stubEnv('RBAC_ADMIN_EMAILS', 'admin@example.test')
    state.verifyIdentity.mockResolvedValue(claims(NEW))
    const foreign = await jwtCallback({}, { provider: 'azure-ad', id_token: 'unit-id-token', access_token: 'unit-access' })
    expect(foreign).toMatchObject({ role: 'viewer', email: 'admin@example.test' })
    state.verifyIdentity.mockResolvedValue(claims(OLD))
    const home = await jwtCallback({}, { provider: 'azure-ad', id_token: 'unit-id-token', access_token: 'unit-access' })
    expect(home).toMatchObject({ role: 'admin', authBinding: binding(OLD) })
  })

  it('exposes the verified object ID and email trust to the session, never the claims themselves', async () => {
    state.verifyIdentity.mockResolvedValue({ ...claims(), acct: 1 })
    const token = await jwtCallback({}, { provider: 'azure-ad', id_token: 'unit-id-token', access_token: 'unit-access' })
    expect(token?.authBinding).toMatchObject({ objectId: NEW, emailTrusted: false })
    const sessionCallback = state.config!.callbacks!.session!
    const session = await sessionCallback({ session: { user: {}, expires: '' }, token: token! } as Parameters<typeof sessionCallback>[0])
    expect(session.user).toMatchObject({ tenantId: NEW, objectId: NEW, accountId: 'unit-account', emailTrusted: false })
  })

  it('refreshes only in the verified organization and preserves that binding and rotated refresh token', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({
      access_token: 'unit-refreshed-access', refresh_token: 'unit-rotated', id_token: 'unit-refreshed-id', expires_in: 3600,
    }))
    vi.stubGlobal('fetch', fetch)
    const token = await jwtCallback({
      authProvider: 'azure-ad', authBinding: binding(), accessToken: 'unit-expired',
      refreshToken: 'unit-refresh', expiresAt: 1,
    })
    expect(fetch).toHaveBeenCalledWith(`https://login.microsoftonline.com/${NEW}/oauth2/v2.0/token`, expect.any(Object))
    expect(token).toMatchObject({ authBinding: binding(), refreshToken: 'unit-rotated', accessToken: 'unit-refreshed-access' })
    expect(state.verifyIdentity).toHaveBeenCalledWith('unit-refreshed-id', CLIENT, NEW)
    vi.unstubAllGlobals()
  })

  it('fails closed rather than adopting an account change during refresh', async () => {
    state.verifyIdentity.mockResolvedValue({ ...claims(), sub: 'another-account' })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      access_token: 'unit-access', id_token: 'unit-id', expires_in: 3600,
    })))
    const token = await jwtCallback({
      authProvider: 'azure-ad', authBinding: binding(), accessToken: 'unit-expired',
      refreshToken: 'unit-refresh', expiresAt: 1, jti: 'unit-session',
    })
    expect(token?.error).toBe('RefreshAccessTokenError')
    expect(state.store.delete).toHaveBeenCalledWith('unit-session')
    vi.unstubAllGlobals()
  })

  it('fails closed when a refresh returns the same subject under a different object ID', async () => {
    state.verifyIdentity.mockResolvedValue({ ...claims(), oid: OLD })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({
      access_token: 'unit-access', id_token: 'unit-id', expires_in: 3600,
    })))
    const token = await jwtCallback({
      authProvider: 'azure-ad', authBinding: binding(), accessToken: 'unit-expired',
      refreshToken: 'unit-refresh', expiresAt: 1, jti: 'unit-session',
    })
    expect(token?.error).toBe('RefreshAccessTokenError')
    vi.unstubAllGlobals()
  })

  it('does not rehydrate tokens from a different account authority into a signed session', async () => {
    state.store.get.mockResolvedValue({
      authProvider: 'azure-ad', authBinding: binding(OLD), accessToken: 'unit-other-account',
    })
    await expect(jwtCallback({ authProvider: 'azure-ad', authBinding: binding(), jti: 'unit-session' })).resolves.toBeNull()
  })
})
