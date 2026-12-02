import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), permission: vi.fn(), hasPermission: vi.fn(), authorize: vi.fn(),
  environments: vi.fn(), capacity: vi.fn(), baseline: vi.fn(), snapshots: vi.fn(),
  reviews: vi.fn(), cosmos: vi.fn(), query: vi.fn(), windows: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.auth, requirePermission: mocks.permission, hasPermissionForSession: mocks.hasPermission,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  authorizeTenant: mocks.authorize,
  TenantAccessError: class TenantAccessError extends Error {
    constructor(message: string, readonly status: number, readonly requiredPermission?: string) { super(message) }
  },
}))
vi.mock('@/lib/cache', () => ({
  scopeCacheKey: (prefix: string) => prefix,
  cache5min: <T,>(_key: string, load: () => Promise<T>) => load(),
}))
vi.mock('@/lib/power-platform/drift/collectors/environments', () => ({ collectEnvironments: mocks.environments }))
vi.mock('@/lib/power-platform/drift/collectors/dataverseCapacity', () => ({ collectDataverseCapacity: mocks.capacity }))
vi.mock('@/lib/power-platform/drift/store', () => ({
  getDriftBaselineOrThrow: mocks.baseline, listDriftSnapshotsOrThrow: mocks.snapshots,
}))
vi.mock('@/lib/hitl-store', () => ({ listHitlReviewRequests: mocks.reviews }))
vi.mock('@/lib/cosmos/cosmosClient', () => ({ isCosmosConfigured: mocks.cosmos }))
vi.mock('@/lib/dal/auditLogs', () => ({ queryAuditLogs: mocks.query }))
vi.mock('@/lib/changeFreeze', () => ({ listChangeFreezeWindows: mocks.windows }))

import { GET } from '@/app/api/power-platform/posture/route'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import {
  buildAttentionItems, countPostureChecks, describeNoAttention, summarizeCapacity, summarizeEnvironments,
  type PostureReport,
} from '@/lib/power-platform/posture'
import type { DriftSnapshot } from '@/lib/power-platform/drift/types'
import { StoreUnavailableError } from '@/lib/storageHealth/unavailable'

const TENANT = '11111111-1111-4111-8111-111111111111'
const now = new Date('2026-11-22T12:00:00.000Z')

const okReport = (overrides: Partial<PostureReport> = {}): PostureReport => ({
  generatedAt: now.toISOString(),
  environments: { status: 'ok', total: 4, managed: 4, unknownManaged: 0, bySku: { Production: 4 }, unmanagedCritical: 0 },
  capacity: { status: 'ok', buckets: [], highestPercent: 40, highestLabel: 'Database capacity' },
  drift: { status: 'ok', hasBaseline: true, capturedAt: now.toISOString(), findings: 0, high: 0, medium: 0 },
  review: { status: 'ok', pending: 0 },
  activity: { status: 'ok', actions: 0, capped: false, failures: 0, freezeOverrides: 0, activeFreezes: [] },
  ...overrides,
})

describe('posture summaries', () => {
  it('counts managed state, SKUs, and unmanaged production environments without treating unknown as unmanaged', () => {
    const summary = summarizeEnvironments([
      { environmentId: '1', displayName: 'A', environmentSku: 'Production', isManaged: true },
      { environmentId: '2', displayName: 'B', environmentSku: 'Production', isManaged: false },
      { environmentId: '3', displayName: 'C', environmentSku: 'Default', isManaged: false },
      { environmentId: '4', displayName: 'D', environmentSku: 'Sandbox', isManaged: false },
      { environmentId: '5', displayName: 'E', environmentSku: null, isManaged: null },
    ])
    expect(summary).toMatchObject({
      total: 5, managed: 1, unknownManaged: 1, unmanagedCritical: 2, bySku: { Production: 2, Default: 1, Sandbox: 1, Unknown: 1 },
    })
  })

  it('finds the most consumed capacity bucket and ignores buckets without a percentage', () => {
    const summary = summarizeCapacity([
      { key: 'database', label: 'Database capacity', attributes: { consumptionPercent: 91.5, isOverage: false } },
      { key: 'file', label: 'File capacity', attributes: { consumptionPercent: null, isOverage: null } },
      { key: 'log', label: 'Log capacity', attributes: { consumptionPercent: 12, isOverage: false } },
    ])
    expect(summary).toMatchObject({ highestPercent: 91.5, highestLabel: 'Database capacity' })
  })
})

describe('attention items', () => {
  it('is empty when every signal is healthy', () => {
    expect(buildAttentionItems(okReport(), now)).toEqual([])
  })

  it('orders critical items first and links each to its page', () => {
    const items = buildAttentionItems(okReport({
      drift: { status: 'ok', hasBaseline: true, capturedAt: now.toISOString(), findings: 5, high: 2, medium: 3 },
      capacity: { status: 'ok', buckets: [], highestPercent: 104, highestLabel: 'Database capacity' },
      review: { status: 'ok', pending: 1 },
      activity: {
        status: 'ok', actions: 9, capped: false, failures: 2, freezeOverrides: 1,
        activeFreezes: [{ id: 'w1', name: 'Quarter end', end: '2026-11-30T00:00:00Z' }],
      },
    }), now)
    expect(items.map(item => item.id)).toEqual([
      'drift-high', 'capacity-over', 'activity-failures', 'activity-overrides', 'review-pending', 'freeze-w1',
    ])
    expect(items[0].level).toBe('critical')
    expect(items.every(item => item.href.startsWith('/power-platform/'))).toBe(true)
  })

  it('never raises an item from a tile that is unavailable', () => {
    const items = buildAttentionItems(okReport({
      drift: { status: 'unavailable', note: 'x', hasBaseline: false, capturedAt: null, findings: 0, high: 0, medium: 0 },
      review: { status: 'unavailable', note: 'x', pending: 0 },
      capacity: { status: 'unauthorized', note: 'x', buckets: [], highestPercent: null, highestLabel: null },
    }), now)
    expect(items).toEqual([])
  })

  it('flags a missing baseline and stale drift data', () => {
    expect(buildAttentionItems(okReport({
      drift: { status: 'ok', hasBaseline: false, capturedAt: now.toISOString(), findings: 0, high: 0, medium: 0 },
    }), now).map(item => item.id)).toEqual(['drift-baseline'])
    expect(buildAttentionItems(okReport({
      drift: { status: 'ok', hasBaseline: true, capturedAt: '2026-11-15T12:00:00.000Z', findings: 0, high: 0, medium: 0 },
    }), now).map(item => item.id)).toEqual(['drift-stale'])
  })

  it('guides a new tenant with no drift snapshot, but not when the store could not be read', () => {
    const empty = { hasBaseline: false, capturedAt: null, findings: 0, high: 0, medium: 0 }
    const items = buildAttentionItems(okReport({
      drift: { status: 'unavailable', cause: 'no_data', note: 'No drift snapshot has been captured yet.', ...empty },
    }), now)
    expect(items).toEqual([expect.objectContaining({
      id: 'drift-baseline', level: 'info', href: '/power-platform/tenant-drift', linkLabel: 'Open drift report',
    })])
    expect(items[0].message).toContain('No drift snapshot has been captured yet')
    expect(buildAttentionItems(okReport({
      drift: { status: 'unavailable', cause: 'storage_unavailable', note: 'Portal storage is unavailable.', ...empty },
    }), now)).toEqual([])
  })
})

describe('check counts and the no-attention message', () => {
  const blocked = { status: 'unavailable' as const, note: 'x' }

  it('counts only checks that returned data as having run', () => {
    expect(countPostureChecks(okReport())).toEqual({ total: 5, ran: 5, couldNotRun: 0 })
    expect(countPostureChecks(okReport({
      review: { ...blocked, pending: 0 },
      capacity: { status: 'unauthorized', note: 'x', buckets: [], highestPercent: null, highestLabel: null },
    }))).toEqual({ total: 5, ran: 3, couldNotRun: 2 })
  })

  it('reassures only when every check ran', () => {
    expect(describeNoAttention(okReport())).toBe('Nothing needs attention. All 5 checks ran.')
    expect(describeNoAttention(okReport({ review: { ...blocked, pending: 0 } })))
      .toBe('No issues found in 4 of 5 checks; 1 could not run.')
  })
})

describe('posture API', () => {
  const snapshot: DriftSnapshot = { id: 'snapshot|1', tenantId: TENANT, capturedAt: now.toISOString(), signals: [] }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.auth.mockResolvedValue({ user: { role: 'operator' } })
    mocks.permission.mockReturnValue(null)
    mocks.hasPermission.mockReturnValue(true)
    mocks.authorize.mockResolvedValue({ tenantId: TENANT, userId: 'admin@contoso.com' })
    mocks.environments.mockResolvedValue({
      result: { signal: 'environments', status: 'ok', facts: [] },
      environments: [{ environmentId: '1', displayName: 'Prod', environmentSku: 'Production', isManaged: false }],
    })
    mocks.capacity.mockResolvedValue({
      signal: 'dataverseCapacity', status: 'ok',
      facts: [{ key: 'database', label: 'Database capacity', attributes: { consumptionPercent: 90, isOverage: false } }],
    })
    mocks.baseline.mockResolvedValue(null)
    mocks.snapshots.mockResolvedValue([snapshot])
    mocks.reviews.mockResolvedValue([{ id: 'r1' }, { id: 'r2' }])
    mocks.cosmos.mockReturnValue(true)
    mocks.query.mockResolvedValue({ ok: true, items: [], continuationToken: undefined })
    mocks.windows.mockResolvedValue([])
  })

  const call = () => GET()

  it('requires a session and portal.read before loading any signal', async () => {
    mocks.auth.mockResolvedValueOnce(null)
    expect((await call()).status).toBe(401)
    mocks.permission.mockReturnValueOnce(Response.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await call()).status).toBe(403)
    expect(mocks.environments).not.toHaveBeenCalled()
  })

  it('returns every tile with its own data', async () => {
    const response = await call()
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    const body = await response.json() as PostureReport
    expect(body.environments).toMatchObject({ status: 'ok', total: 1, unmanagedCritical: 1 })
    expect(body.capacity).toMatchObject({ status: 'ok', highestPercent: 90 })
    expect(body.drift).toMatchObject({ status: 'ok', hasBaseline: false })
    expect(body.review).toMatchObject({ status: 'ok', pending: 2 })
    expect(body.activity).toMatchObject({ status: 'ok', actions: 0 })
  })

  it('reports a failed source on its own tile and keeps the others', async () => {
    mocks.capacity.mockRejectedValue(new Error('upstream exploded with secret detail'))
    mocks.reviews.mockRejectedValue(new Error('redis down'))
    const body = await (await call()).json() as PostureReport
    expect(body.capacity).toMatchObject({ status: 'unavailable', note: 'This signal could not be loaded.' })
    expect(JSON.stringify(body)).not.toContain('secret detail')
    expect(body.review.status).toBe('unavailable')
    expect(body.environments.status).toBe('ok')
  })

  it('does not read drift live and says so when no snapshot exists', async () => {
    mocks.snapshots.mockResolvedValue([])
    const body = await (await call()).json() as PostureReport
    expect(body.drift).toMatchObject({ status: 'unavailable', note: 'No drift snapshot has been captured yet.' })
  })

  it('withholds the activity signal from roles without audit access', async () => {
    mocks.hasPermission.mockReturnValue(false)
    const body = await (await call()).json() as PostureReport
    expect(body.activity.status).toBe('unauthorized')
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('maps a denied tenant to the response status', async () => {
    const { TenantAccessError } = await import('@/lib/dal/authorized-tenant')
    mocks.authorize.mockRejectedValue(new TenantAccessError('Forbidden', 403))
    expect((await call()).status).toBe(403)
  })

  describe('says why a tile is not available', () => {
    const consent = () => new DelegatedAuthRequiredError(
      'consent_required', 'AADSTS65001 tenant 11111111-1111-4111-8111-111111111111', ['https://service.powerapps.com/.default'],
    )

    it('separates consent, an extra sign-in step and an expired session', async () => {
      mocks.environments.mockRejectedValue(consent())
      mocks.capacity.mockRejectedValue(new DelegatedAuthRequiredError('obo_failed', 'AADSTS50076'))
      const first = await (await call()).json() as PostureReport
      expect(first.environments).toMatchObject({
        status: 'unauthorized', cause: 'consent_required', requiredScopes: ['https://service.powerapps.com/.default'],
      })
      expect(first.capacity).toMatchObject({ status: 'unauthorized', cause: 'interaction_required' })

      mocks.environments.mockRejectedValue(new DelegatedAuthRequiredError('token_expired'))
      const second = await (await call()).json() as PostureReport
      expect(second.environments).toMatchObject({ status: 'unauthorized', cause: 'session_expired' })
      expect(JSON.stringify([first, second])).not.toMatch(/AADSTS|11111111/)
    })

    it('names the portal permission an activity tile needs', async () => {
      mocks.hasPermission.mockReturnValue(false)
      const body = await (await call()).json() as PostureReport
      expect(body.activity).toMatchObject({ status: 'unauthorized', cause: 'portal_permission', requiredPermission: 'audit.view' })
    })

    it('reports an unreadable drift store as unavailable storage, not as "no snapshot yet"', async () => {
      mocks.snapshots.mockRejectedValue(new StoreUnavailableError('governance-data', 'forbidden'))
      const body = await (await call()).json() as PostureReport
      expect(body.drift).toMatchObject({ status: 'unavailable', cause: 'storage_unavailable' })
      expect(body.drift.note).not.toContain('No drift snapshot')
      expect(JSON.stringify(body.drift)).not.toContain('forbidden')
    })

    it('reports an empty but readable drift store as genuinely no data', async () => {
      mocks.snapshots.mockResolvedValue([])
      const body = await (await call()).json() as PostureReport
      expect(body.drift).toMatchObject({ status: 'unavailable', cause: 'no_data' })
    })

    it('reports a failed review or audit read as storage, and a missing Cosmos configuration as not set up', async () => {
      mocks.reviews.mockRejectedValue(new Error('redis down'))
      mocks.query.mockRejectedValue(new Error('cosmos down'))
      const failed = await (await call()).json() as PostureReport
      expect(failed.review).toMatchObject({ status: 'unavailable', cause: 'storage_unavailable' })
      expect(failed.activity).toMatchObject({ status: 'unavailable', cause: 'storage_unavailable' })

      mocks.cosmos.mockReturnValue(false)
      const unconfigured = await (await call()).json() as PostureReport
      expect(unconfigured.activity).toMatchObject({ status: 'unavailable', cause: 'not_configured' })
    })

    it('reports a Microsoft denial or outage on the environment tiles with its own cause', async () => {
      mocks.environments.mockResolvedValue({
        result: { signal: 'environments', status: 'unauthorized', facts: [], note: 'The environment inventory API did not return a result.', cause: 'service_denied' },
        environments: [],
      })
      mocks.capacity.mockRejectedValue(new Error('timeout talking to https://api.powerplatform.com'))
      const body = await (await call()).json() as PostureReport
      expect(body.environments).toMatchObject({ status: 'unauthorized', cause: 'service_denied' })
      expect(body.capacity).toMatchObject({ status: 'unavailable', cause: 'service_unavailable' })
      expect(JSON.stringify(body)).not.toContain('api.powerplatform.com')
    })

    it('names the missing permission on a 403 only when the role lacks it', async () => {
      const { TenantAccessError } = await import('@/lib/dal/authorized-tenant')
      mocks.authorize.mockRejectedValueOnce(new TenantAccessError('Forbidden', 403, 'portal.read'))
      const denied = await call()
      expect(denied.status).toBe(403)
      expect(await denied.json()).toMatchObject({ code: 'portal_permission_required', requiredPermission: 'portal.read' })

      mocks.authorize.mockRejectedValueOnce(new TenantAccessError('Invalid or unavailable tenant', 403))
      const unknown = await (await call()).json()
      expect(unknown).toEqual({ error: 'You do not have access to this tenant.' })
    })
  })
})
