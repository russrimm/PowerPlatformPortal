import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), active: vi.fn(), tenant: vi.fn(), list: vi.fn(), getRecord: vi.fn(), claim: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/auth', () => ({ auth: mocks.auth }))
vi.mock('@/lib/dal/tenant-context', () => ({
  getRequestedTenantId: async () => null, getActiveTenantId: mocks.active,
}))
vi.mock('@/lib/graphClient', () => ({ getGraphClientForUser: vi.fn() }))
vi.mock('@/lib/csrf', () => ({ validateCsrf: () => ({ ok: true }) }))
vi.mock('@/lib/securityAudit', () => ({ logSensitiveAction: vi.fn() }))
vi.mock('@/lib/tenants/registry', () => ({ getTenant: mocks.tenant }))
vi.mock('@/lib/hitl-store', () => ({
  listHitlReviewRequests: mocks.list,
  getHitlReviewRequest: mocks.getRecord,
  claimHitlReviewRequest: mocks.claim,
  completeHitlReviewRequest: vi.fn(),
  releaseHitlReviewRequest: vi.fn(),
  getHitlClaimState: () => 'open',
  hitlStoreErrorResponse: () => null,
}))

const HOME = '11111111-1111-4111-8111-111111111111'
const SECONDARY = '22222222-2222-4222-8222-222222222222'
const FOREIGN = '33333333-3333-4333-8333-333333333333'
const OID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ADMIN = 'admin@home.example'
const REQUEST_ID = '44444444-4444-4444-8444-444444444444'

const session = (tenantId: string, role: 'admin' | 'operator' | 'viewer', email = ADMIN) =>
  ({ user: { email, tenantId, objectId: OID, accountId: 'subject', role }, expires: '' })

beforeEach(() => {
  vi.resetModules()
  for (const [key, value] of Object.entries({
    HOME_TENANT_ID: HOME, AUTH_AZURE_AD_TENANT_ID: '', AZURE_TENANT_ID: '', AUTH_SIGNIN_TENANT_ID: '',
    RBAC_DEFAULT_ROLE: 'viewer', RBAC_ADMIN_EMAILS: ADMIN, RBAC_OPERATOR_EMAILS: '', RBAC_VIEWER_EMAILS: '',
    RBAC_ADMIN_DOMAINS: '', RBAC_OPERATOR_DOMAINS: '', RBAC_VIEWER_DOMAINS: '',
  })) vi.stubEnv(key, value)
  mocks.auth.mockReset()
  mocks.active.mockReset().mockResolvedValue(SECONDARY)
  mocks.tenant.mockReset().mockImplementation(async (id: string) =>
    [HOME, SECONDARY, FOREIGN].includes(id.toLowerCase()) ? { tenantId: id.toLowerCase() } : null)
  mocks.list.mockReset().mockResolvedValue([])
  mocks.getRecord.mockReset().mockResolvedValue({ id: REQUEST_ID, assignedTo: ADMIN, status: 'pending' })
  mocks.claim.mockReset()
})

describe('human review requests are tenant-scoped to admitted identities', () => {
  it('denies listing another tenant queue to a foreign-tenant identity', async () => {
    const route = await import('@/app/api/hitl/requests/route')
    mocks.auth.mockResolvedValue(session(FOREIGN, 'viewer', 'visitor@evil.example'))
    const response = await route.GET(new NextRequest('https://portal.example.test/api/hitl/requests'))
    expect(response.status).toBe(403)
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('does not let a foreign tenant answer as the assigned approver by asserting the approver email', async () => {
    const route = await import('@/app/api/hitl/requests/[id]/respond/route')
    mocks.auth.mockResolvedValue(session(FOREIGN, 'admin', ADMIN))
    const response = await route.POST(
      new NextRequest(`https://portal.example.test/api/hitl/requests/${REQUEST_ID}/respond`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approved' }),
      }),
      { params: Promise.resolve({ id: REQUEST_ID }) },
    )
    expect(response.status).toBe(403)
    expect(mocks.getRecord).not.toHaveBeenCalled()
    expect(mocks.claim).not.toHaveBeenCalled()
  })

  it('does not evaluate a role for a tenant that is not registered, even for the bootstrap admin', async () => {
    const route = await import('@/app/api/hitl/requests/route')
    mocks.active.mockResolvedValue('77777777-7777-4777-8777-777777777777')
    mocks.auth.mockResolvedValue(session(HOME, 'admin'))
    const response = await route.GET(new NextRequest('https://portal.example.test/api/hitl/requests'))
    expect(response.status).toBe(403)
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it('still lets the operator tenant read a registered tenant queue', async () => {
    const route = await import('@/app/api/hitl/requests/route')
    mocks.auth.mockResolvedValue(session(HOME, 'viewer', 'colleague@home.example'))
    const response = await route.GET(new NextRequest('https://portal.example.test/api/hitl/requests'))
    expect(response.status).toBe(200)
    expect(mocks.list).toHaveBeenCalledWith(SECONDARY, expect.anything())
  })
})
