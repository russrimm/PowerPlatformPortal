import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ token: vi.fn(), authorize: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/graphClient', () => ({ getPowerPlatformTokenForUser: mocks.token }))
vi.mock('@/lib/power-platform/inventoryAccess.server', () => ({ authorizeInventoryTenant: mocks.authorize }))
import { getTenantResourcesAcrossEnvironments } from '@/lib/power-platform/entitlementInsight'
import { collectConsumption } from '@/lib/power-platform/drift/collectors/consumption'

const TENANT = '11111111-1111-4111-8111-111111111111'
describe('related credit snapshot reads', () => {
  beforeEach(() => {
    mocks.authorize.mockResolvedValue({ tenantId: TENANT })
    mocks.token.mockResolvedValue('test-delegated-token')
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

  it('uses the documented continuationToken query parameter without dropping pages', async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ value: [] }))
    vi.stubGlobal('fetch', fetcher)
    await getTenantResourcesAcrossEnvironments('MCSMessages', {
      fromDate: '2026-11-01', toDate: '2026-11-14', continuationToken: 'opaque-page-2',
    })
    const url = new URL(fetcher.mock.calls[0][0])
    expect(url.searchParams.get('continuationToken')).toBe('opaque-page-2')
    expect(url.searchParams.has('continuationtoken')).toBe(false)
  })

  it('rejects unsupported tenant access before acquiring tokens or fetching snapshots', async () => {
    mocks.authorize.mockRejectedValue(Object.assign(new Error('Unsupported tenant'), { status: 409 }))
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    await expect(getTenantResourcesAcrossEnvironments('MCSMessages', {
      fromDate: '2026-11-01', toDate: '2026-11-14',
    })).rejects.toMatchObject({ status: 409 })
    expect(mocks.token).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('keeps absent nonbillable metadata unknown in the drift view', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ value: [{
      environmentId: 'env-1', resourceId: 'agent-1', consumed: 12.5,
      lastRefreshedDate: '2026-11-14', metadata: null, unit: 'Messages',
    }] })))
    const result = await collectConsumption(TENANT, new Map())
    expect(result.facts[0].context?.nonBilledCredits).toBeNull()
    expect(mocks.authorize).toHaveBeenCalledWith(TENANT)
  })
})
