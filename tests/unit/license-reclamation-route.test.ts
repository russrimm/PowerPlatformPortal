import { beforeEach, describe, expect, it, vi } from 'vitest'

const { FakeTenantAccessError, mocks } = vi.hoisted(() => {
  class FakeTenantAccessError extends Error {
    constructor(message: string, readonly status: number, readonly requiredPermission?: string) {
      super(message)
    }
  }
  return {
    FakeTenantAccessError,
    mocks: {
      verifyAuth: vi.fn(),
      hasPermission: vi.fn(),
      authorizeTenant: vi.fn(),
      loadBase: vi.fn(),
      readCached: vi.fn(),
      writeCached: vi.fn(),
    },
  }
})

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  hasPermissionForSession: mocks.hasPermission,
  requireCsrf: () => null,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
  FORBIDDEN_RESPONSE: () => Response.json({ error: 'Forbidden' }, { status: 403 }),
  reauthRequiredResponse: (reason: string) => Response.json({ error: 'reauth_required', reason }, { status: 401 }),
  createErrorResponse: (message: string, status: number) => Response.json({ error: message }, { status }),
}))
vi.mock('@/lib/graphClient', () => ({ getGraphClientForUser: vi.fn() }))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  authorizeTenant: mocks.authorizeTenant,
  TenantAccessError: FakeTenantAccessError,
}))
vi.mock('@/lib/cache', () => ({
  scopeCacheKey: (prefix: string, _session: unknown, params?: Record<string, string>) => `scoped|${prefix}|${params?.tenant}`,
  keyForRefresh: async (key: string, forceRefresh: boolean) => (forceRefresh ? `${key}|refresh` : key),
  isRefreshRequest: (request: { url: string }) => new URL(request.url).searchParams.get('refresh') === 'true',
  readCachedValue: mocks.readCached,
  writeCachedValue: mocks.writeCached,
}))
vi.mock('@/lib/power-platform/license-reclamation/base.server', () => ({ loadReclamationBase: mocks.loadBase }))

import { GET } from '@/app/api/power-platform/licensing/reclamation/route'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import type { ReclamationBaseDataset, ReclamationHolder } from '@/lib/power-platform/license-reclamation/types'

const TENANT = '11111111-1111-4111-8111-111111111111'

function holder(overrides: Partial<ReclamationHolder> = {}): ReclamationHolder {
  return {
    userId: 'u1',
    displayName: 'Synthetic One',
    userPrincipalName: 'one@contoso.example',
    department: null,
    jobTitle: null,
    accountEnabled: true,
    userType: 'Member',
    createdDateTime: '2020-01-01T00:00:00Z',
    licenses: [
      {
        skuId: 'b30411f5-fea1-4a59-9ad9-3db7c7ead579',
        skuPartNumber: 'POWERAPPS_PER_USER',
        productName: 'Power Apps Premium',
        tier: 'premium-per-user',
        family: 'power-apps',
        source: 'direct',
        groups: [],
        state: 'Active',
      },
    ],
    signIn: { lastInteractive: '2020-02-01T00:00:00Z', lastNonInteractive: null, lastSuccessful: null },
    ...overrides,
  }
}

function dataset(overrides: Partial<ReclamationBaseDataset> = {}): ReclamationBaseDataset {
  return {
    generatedAt: '2026-12-08T12:00:00.000Z',
    skus: [],
    holders: [holder()],
    holdersComplete: true,
    signIn: { status: 'available' },
    dynamicsIncludedSeats: 0,
    groupNamesResolved: true,
    ...overrides,
  }
}

const request = (query = '') => new Request(`http://localhost/api/power-platform/licensing/reclamation${query}`)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyAuth.mockResolvedValue({ user: { id: 'user-a', email: 'admin@example.test', tenantId: TENANT } })
  mocks.hasPermission.mockReturnValue(true)
  mocks.authorizeTenant.mockResolvedValue({ tenantId: TENANT, userId: 'admin@example.test' })
  mocks.readCached.mockResolvedValue(undefined)
  mocks.writeCached.mockResolvedValue(true)
  mocks.loadBase.mockResolvedValue({ dataset: dataset(), cacheable: true })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/power-platform/licensing/reclamation', () => {
  it('authenticates and checks the portal permission before parsing input or reading anything', async () => {
    mocks.verifyAuth.mockResolvedValueOnce(null)
    expect((await GET(request('?days=abc'))).status).toBe(401)
    mocks.hasPermission.mockReturnValueOnce(false)
    expect((await GET(request('?days=abc'))).status).toBe(403)
    expect(mocks.authorizeTenant).not.toHaveBeenCalled()
    expect(mocks.loadBase).not.toHaveBeenCalled()
  })

  it.each(['0', '731', '9.5', '1e2', 'abc', '-3'])('rejects days=%s before any upstream read', async (value) => {
    const response = await GET(request(`?days=${value}`))
    expect(response.status).toBe(400)
    expect((await response.json()).error).toContain('1 to 730')
    expect(mocks.loadBase).not.toHaveBeenCalled()
  })

  it('applies a custom period to the same cached read and says Power Apps launches are not connected', async () => {
    const recent = new Date().toISOString()
    mocks.readCached.mockResolvedValue(dataset({
      holders: [
        holder(),
        holder({ userId: 'u2', userPrincipalName: 'two@contoso.example', signIn: { lastInteractive: recent, lastNonInteractive: null, lastSuccessful: null } }),
      ],
    }))
    const defaulted = await (await GET(request())).json()
    const custom = await (await GET(request('?days=180'))).json()
    expect(defaulted.days).toBe(90)
    expect(custom.days).toBe(180)
    expect(mocks.loadBase).not.toHaveBeenCalled()
    expect(custom.sources.powerAppsActivity).toEqual({ status: 'unavailable', reason: 'not-configured' })
    const byId = Object.fromEntries(custom.rows.map((row: { userId: string }) => [row.userId, row]))
    // No sign-in for the whole period is a candidate. A recent sign-in without a launch source is not determined, never active.
    expect(byId.u1).toMatchObject({ status: 'no-sign-in', candidate: true, powerAppsActivity: 'unavailable' })
    expect(byId.u2).toMatchObject({ status: 'unknown', candidate: false })
  })

  it('scopes the cache entry to the caller and tenant, and refresh=true drops it', async () => {
    await GET(request('?refresh=true'))
    expect(mocks.readCached).toHaveBeenCalledWith(`scoped|power-platform:license-reclamation:base|${TENANT}|refresh`)
    expect(mocks.writeCached).toHaveBeenCalledWith(`scoped|power-platform:license-reclamation:base|${TENANT}|refresh`, expect.anything(), 600)
  })

  it('never stores a partial holder list', async () => {
    mocks.loadBase.mockResolvedValueOnce({ dataset: dataset({ holdersComplete: false }), cacheable: false })
    const body = await (await GET(request())).json()
    expect(body.complete).toBe(false)
    expect(mocks.writeCached).not.toHaveBeenCalled()
  })

  it('refuses a selected tenant that is not the signed-in tenant, without calling Graph', async () => {
    mocks.authorizeTenant.mockResolvedValueOnce({ tenantId: '22222222-2222-4222-8222-222222222222', userId: 'admin@example.test' })
    const response = await GET(request())
    expect(response.status).toBe(403)
    expect(mocks.loadBase).not.toHaveBeenCalled()
  })

  it('names the missing portal permission only when the role lacks it', async () => {
    mocks.authorizeTenant.mockRejectedValueOnce(new FakeTenantAccessError('Forbidden', 403, 'portal.read'))
    const denied = await (await GET(request())).json()
    expect(denied).toMatchObject({ code: 'portal_permission_required', requiredPermission: 'portal.read' })

    mocks.authorizeTenant.mockRejectedValueOnce(new FakeTenantAccessError('Forbidden', 403))
    const unknown = await (await GET(request())).json()
    expect(unknown.requiredPermission).toBeUndefined()
    expect(mocks.loadBase).not.toHaveBeenCalled()
  })

  it('reports a Graph 403 as missing consent with the scopes to review, not as an empty report', async () => {
    mocks.loadBase.mockRejectedValueOnce(Object.assign(new Error('Graph API error: 403 - Authorization_RequestDenied'), { statusCode: 403 }))
    const response = await GET(request())
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ consentRequired: true, requiredScopes: ['User.Read.All', 'LicenseAssignment.Read.All'] })
  })

  it('returns a safe error, not the upstream message, when the license read fails', async () => {
    mocks.loadBase.mockRejectedValueOnce(Object.assign(new Error('secret upstream detail tenant 00000000'), { statusCode: 500 }))
    const response = await GET(request())
    expect(response.status).toBe(502)
    expect(JSON.stringify(await response.json())).not.toContain('secret upstream detail')
  })

  it('passes a delegated sign-in problem to the shared reauthentication response', async () => {
    mocks.loadBase.mockRejectedValueOnce(new DelegatedAuthRequiredError('token_expired'))
    const response = await GET(request())
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: 'reauth_required' })
  })
})
