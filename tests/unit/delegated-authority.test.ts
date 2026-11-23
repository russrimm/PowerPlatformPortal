import { beforeEach, describe, expect, it, vi } from 'vitest'

const OLD = '11111111-1111-4111-8111-111111111111'
const NEW = '22222222-2222-4222-8222-222222222222'
const CLIENT = '33333333-3333-4333-8333-333333333333'
const state = vi.hoisted(() => ({
  tokens: vi.fn(), selected: vi.fn(), constructors: vi.fn(), redeem: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/getServerToken', () => ({ getServerTokens: state.tokens }))
vi.mock('@/lib/dal/tenant-context', () => ({ getRequestedTenantId: state.selected }))
vi.mock('@azure/msal-node', () => ({
  ConfidentialClientApplication: class {
    constructor(readonly config: { auth: { authority: string; clientId: string } }) { state.constructors(config) }
    getConfiguration() { return this.config }
    async acquireTokenByRefreshToken(request: unknown) {
      return { tenantId: this.config.auth.authority.split('/').pop(), ...await state.redeem(request) }
    }
    async acquireTokenOnBehalfOf(request: unknown) {
      return { tenantId: this.config.auth.authority.split('/').pop(), ...await state.redeem(request) }
    }
  },
}))

import { getDelegatedCca } from '@/lib/delegatedCca'
import { acquireTokenByRefreshTokenCached, clearDelegatedTokenCache } from '@/lib/delegatedTokenCache'

describe('resource authority and token-cache isolation', () => {
  beforeEach(() => {
    vi.stubEnv('AZURE_TENANT_ID', OLD)
    vi.stubEnv('AZURE_CLIENT_ID', 'legacy-client')
    vi.stubEnv('AZURE_CLIENT_SECRET', 'legacy-test-only')
    vi.stubEnv('AUTH_MICROSOFT_ENTRA_ID_ID', CLIENT)
    vi.stubEnv('AUTH_MICROSOFT_ENTRA_ID_SECRET', 'current-test-only')
    state.tokens.mockResolvedValue({
      authProvider: 'azure-ad', refreshToken: 'unit-refresh',
      authBinding: { accountTenantId: NEW },
    })
    state.selected.mockResolvedValue(NEW)
    state.constructors.mockClear()
    state.redeem.mockReset().mockResolvedValue({ accessToken: 'unit-resource-token', expiresOn: new Date(Date.now() + 3_600_000) })
    clearDelegatedTokenCache()
  })

  it('uses the verified account tenant and sign-in credential aliases, not legacy Azure authority/client', async () => {
    const app = await getDelegatedCca()
    expect(state.constructors).toHaveBeenCalledWith(expect.objectContaining({
      auth: expect.objectContaining({ authority: `https://login.microsoftonline.com/${NEW}`, clientId: CLIENT }),
    }))
    const old = await getDelegatedCca()
    expect(app).toBe(old)
    state.tokens.mockResolvedValue({ authProvider: 'azure-ad', authBinding: { accountTenantId: OLD } })
    state.selected.mockResolvedValue(OLD)
    expect(await getDelegatedCca()).not.toBe(app)
  })

  it('rejects explicit unsupported resource selection and missing account sessions before redemption', async () => {
    state.selected.mockResolvedValue(OLD)
    await expect(getDelegatedCca()).rejects.toMatchObject({ status: 409 })
    state.tokens.mockResolvedValue({ authProvider: null })
    await expect(getDelegatedCca()).rejects.toMatchObject({ status: 401 })
    expect(state.redeem).not.toHaveBeenCalled()
  })

  it('never shares a refresh result between authorities or clients even for identical tokens and scopes', async () => {
    const app = await getDelegatedCca()
    const request = { refreshToken: 'unit-refresh', scopes: ['https://graph.microsoft.com/.default'] }
    await acquireTokenByRefreshTokenCached(app, request)
    await acquireTokenByRefreshTokenCached(app, request)
    expect(state.redeem).toHaveBeenCalledTimes(1)
    state.tokens.mockResolvedValue({ authProvider: 'azure-ad', authBinding: { accountTenantId: OLD } })
    state.selected.mockResolvedValue(OLD)
    await acquireTokenByRefreshTokenCached(await getDelegatedCca(), request)
    expect(state.redeem).toHaveBeenCalledTimes(2)
    vi.stubEnv('AUTH_MICROSOFT_ENTRA_ID_ID', NEW)
    await acquireTokenByRefreshTokenCached(await getDelegatedCca(), request)
    expect(state.redeem).toHaveBeenCalledTimes(3)
    await acquireTokenByRefreshTokenCached(app, request, { forceRefresh: true })
    expect(state.redeem).toHaveBeenCalledTimes(4)
  })

  it('rejects a resource token from another organization instead of calling its API or caching it', async () => {
    const app = await getDelegatedCca()
    state.redeem.mockResolvedValue({ accessToken: 'unit-wrong-organization', tenantId: OLD })
    await expect(app.acquireTokenByRefreshToken({ refreshToken: 'unit-refresh', scopes: ['unit-scope'] })).rejects.toMatchObject({ status: 409 })
    await expect(app.acquireTokenOnBehalfOf({ oboAssertion: 'unit-assertion', scopes: ['unit-scope'] })).rejects.toMatchObject({ status: 409 })
  })
})
