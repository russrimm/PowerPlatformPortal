/**
 * Route contracts behind the "why can't I see this" states: an unreadable store
 * answers 503 `storage_unavailable` (never an empty-looking success), the reason
 * code is shown only to administrators, and a permission failure names the
 * permission the server actually checked.
 */
import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { StoreUnavailableError } from '@/lib/storageHealth/unavailable'
import type { StorageReason } from '@/lib/storageHealth/types'

const TENANT = '11111111-1111-4111-8111-111111111111'

const mocks = vi.hoisted(() => ({
  session: { user: { email: 'viewer@contoso.example', role: 'viewer' } } as { user: { email: string; role: string } } | null,
  baseline: vi.fn(),
  snapshots: vi.fn(),
  capture: vi.fn(),
  guardrails: vi.fn(),
  evaluations: vi.fn(),
  creditImport: vi.fn(),
  addon: vi.fn(),
  alertConfig: vi.fn(),
  alertState: vi.fn(),
  preview: vi.fn(),
  authorize: vi.fn(),
  cosmos: vi.fn(),
  audit: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: async () => mocks.session,
  requirePermission: () => null,
  requireCsrf: () => null,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/power-platform/drift/collectors', () => ({ captureDriftSnapshot: mocks.capture }))
vi.mock('@/lib/power-platform/drift/store', () => ({
  getDriftBaselineOrThrow: mocks.baseline,
  listDriftSnapshotsOrThrow: mocks.snapshots,
  recordDriftSnapshot: vi.fn(),
  resolveDriftTenantId: async () => TENANT,
  saveDriftBaseline: vi.fn(),
}))
vi.mock('@/lib/power-platform/payg-guardrails/store', () => ({
  listGuardrailsOrThrow: mocks.guardrails,
  listEvaluationsOrThrow: mocks.evaluations,
  getCreditImportOrThrow: mocks.creditImport,
  getAddonStateOrThrow: mocks.addon,
  resolveGuardrailTenantId: async () => TENANT,
  deleteGuardrail: vi.fn(),
  saveGuardrail: vi.fn(),
  setAddonInstalled: vi.fn(),
}))
vi.mock('@/lib/power-platform/payg-guardrails/addonGuard', () => ({ requireAddonInstalled: async () => null }))
vi.mock('@/lib/power-platform/alerts.server', () => ({
  getAlertConfig: mocks.alertConfig,
  readAlertConfig: mocks.alertConfig,
  readAlertState: mocks.alertState,
  previewAlerts: mocks.preview,
  resolveAlertChannel: () => ({ configured: false, reason: 'No alert webhook is configured.' }),
  saveAlertConfig: vi.fn(),
}))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  authorizeTenant: mocks.authorize,
  TenantAccessError: class TenantAccessError extends Error {
    constructor(message: string, readonly status: number, readonly requiredPermission?: string) { super(message) }
  },
}))
vi.mock('@/lib/cosmos/cosmosClient', () => ({ isCosmosConfigured: mocks.cosmos }))
vi.mock('@/lib/dal/auditLogs', () => ({ queryAuditLogs: mocks.audit }))
vi.mock('@/lib/securityAudit', () => ({ logSensitiveActionFailure: vi.fn(), logSensitiveActionSuccess: vi.fn() }))

const request = (path: string) => new NextRequest(`https://portal.example.test${path}`)
const asRole = (role: string) => { mocks.session = { user: { email: `${role}@contoso.example`, role } } }

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  asRole('viewer')
  mocks.authorize.mockResolvedValue({ tenantId: TENANT, userId: 'viewer@contoso.example' })
  mocks.cosmos.mockReturnValue(true)
})

const unavailable = (reason: StorageReason = 'forbidden') => new StoreUnavailableError('governance-data', reason)

describe('tenant drift report', () => {
  it('answers 503 storage_unavailable, not "no baseline", and does not start a live collection', async () => {
    mocks.baseline.mockRejectedValue(unavailable())
    const { GET } = await import('@/app/api/power-platform/tenant-drift/route')
    const response = await GET(request('/api/power-platform/tenant-drift'))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'Portal storage is unavailable.', code: 'storage_unavailable' })
    expect(mocks.capture).not.toHaveBeenCalled()
  })

  it('treats unreadable history the same way', async () => {
    mocks.baseline.mockResolvedValue(null)
    mocks.snapshots.mockRejectedValue(unavailable('timeout'))
    const { GET } = await import('@/app/api/power-platform/tenant-drift/route')
    expect((await GET(request('/api/power-platform/tenant-drift'))).status).toBe(503)
    expect(mocks.capture).not.toHaveBeenCalled()
  })

  it('shows the reason code only to a portal administrator', async () => {
    mocks.baseline.mockRejectedValue(unavailable('forbidden'))
    const { GET } = await import('@/app/api/power-platform/tenant-drift/route')
    asRole('admin')
    expect(await (await GET(request('/api/power-platform/tenant-drift'))).json()).toMatchObject({ storageReason: 'forbidden' })
    asRole('operator')
    expect(await (await GET(request('/api/power-platform/tenant-drift'))).json()).not.toHaveProperty('storageReason')
  })

  it('reports baseline metadata as unavailable too', async () => {
    mocks.baseline.mockRejectedValue(unavailable())
    const { GET } = await import('@/app/api/power-platform/tenant-drift/baseline/route')
    expect((await GET()).status).toBe(503)
  })
})

describe('pay-as-you-go guardrails', () => {
  it('answers 503 instead of an empty guardrail list when the store cannot be read', async () => {
    mocks.guardrails.mockRejectedValue(Object.assign(new Error('Key=abc host=secret.documents.azure.com'), { code: 503 }))
    mocks.evaluations.mockResolvedValue([])
    mocks.creditImport.mockResolvedValue(null)
    const { GET } = await import('@/app/api/power-platform/licensing/payg-guardrails/route')
    const response = await GET(request('/api/power-platform/licensing/payg-guardrails'))
    expect(response.status).toBe(503)
    const body = await response.json()
    expect(body).toEqual({ error: 'Portal storage is unavailable.', code: 'storage_unavailable' })
    expect(JSON.stringify(body)).not.toMatch(/secret|Key=/)
  })

  it('answers 503 when only the evaluation history cannot be read', async () => {
    mocks.guardrails.mockResolvedValue([{ policyId: 'p' }])
    mocks.evaluations.mockRejectedValue(unavailable('timeout'))
    mocks.creditImport.mockResolvedValue(null)
    const { GET } = await import('@/app/api/power-platform/licensing/payg-guardrails/route')
    expect((await GET(request('/api/power-platform/licensing/payg-guardrails'))).status).toBe(503)
  })

  it('answers 503 instead of "not installed" when the add-on state cannot be read', async () => {
    mocks.addon.mockRejectedValue(unavailable())
    const { GET } = await import('@/app/api/power-platform/licensing/payg-guardrails/addon/route')
    const response = await GET()
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'Portal storage is unavailable.', code: 'storage_unavailable' })
  })

  it('still returns data, including a genuinely empty list, when the store answers', async () => {
    mocks.guardrails.mockResolvedValue([])
    mocks.evaluations.mockResolvedValue([])
    mocks.creditImport.mockResolvedValue(null)
    const { GET } = await import('@/app/api/power-platform/licensing/payg-guardrails/route')
    const response = await GET(request('/api/power-platform/licensing/payg-guardrails'))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ guardrails: [], evaluations: [], creditImport: null })
  })
})

describe('alerts', () => {
  it('answers 503 instead of "alerts are off" when the settings cannot be read', async () => {
    asRole('operator')
    mocks.alertConfig.mockRejectedValue(unavailable())
    const { GET } = await import('@/app/api/power-platform/alerts/route')
    const response = await GET()
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'Portal storage is unavailable.', code: 'storage_unavailable' })
    expect(mocks.preview).not.toHaveBeenCalled()
  })

  it('answers 503 when the alert state cannot be read', async () => {
    asRole('operator')
    mocks.alertConfig.mockResolvedValue({ enabled: true, minLevel: 'warning', reminderHours: 24 })
    mocks.alertState.mockRejectedValue(Object.assign(new Error('boom'), { code: 429 }))
    mocks.preview.mockResolvedValue({ decisions: [], unreadSources: [] })
    const { GET } = await import('@/app/api/power-platform/alerts/route')
    expect((await GET()).status).toBe(503)
  })

  it('names the permission when the tenant role check fails, and nothing when the tenant is unknown', async () => {
    const { TenantAccessError } = await import('@/lib/dal/authorized-tenant')
    const { GET } = await import('@/app/api/power-platform/alerts/route')
    mocks.authorize.mockRejectedValueOnce(new TenantAccessError('Forbidden', 403, 'audit.view'))
    expect(await (await GET()).json()).toMatchObject({ code: 'portal_permission_required', requiredPermission: 'audit.view' })
    mocks.authorize.mockRejectedValueOnce(new TenantAccessError('Invalid or unavailable tenant', 403))
    expect(await (await GET()).json()).toEqual({ error: 'You do not have access to this tenant.' })
  })
})

describe('admin activity', () => {
  it('keeps "not configured" distinct from an unreadable store', async () => {
    const { GET } = await import('@/app/api/power-platform/admin-activity/route')
    mocks.cosmos.mockReturnValue(false)
    const unconfigured = await GET(request('/api/power-platform/admin-activity'))
    expect(unconfigured.status).toBe(503)
    expect(await unconfigured.json()).toMatchObject({ code: 'audit_storage_unavailable' })

    mocks.cosmos.mockReturnValue(true)
    mocks.audit.mockRejectedValue(Object.assign(new Error('Endpoint=https://secret.documents.azure.com'), { code: 503 }))
    const failed = await GET(request('/api/power-platform/admin-activity'))
    expect(failed.status).toBe(503)
    const body = await failed.json()
    expect(body).toEqual({ error: 'Portal storage is unavailable.', code: 'storage_unavailable' })
    expect(JSON.stringify(body)).not.toContain('secret')
  })
})
