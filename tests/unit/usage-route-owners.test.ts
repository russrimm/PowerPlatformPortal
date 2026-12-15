import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyAuth: vi.fn(),
  hasPermission: vi.fn(),
  loadOwners: vi.fn(),
  fetchUsage: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  hasPermissionForSession: mocks.hasPermission,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/power-platform/usageFlowOwners.server', () => ({ loadUsageFlowOwners: mocks.loadOwners }))
vi.mock('@/app/api/power-platform/usage/_shared', () => {
  const datasets = { summary: 'Summary', timeseries: 'Timeseries' }
  return {
    USAGE_DATASETS: { powerApps: datasets, powerAutomate: datasets, copilotStudio: datasets },
    getPowerPlatformTokenForUser: async () => 'token-fixture',
    buildUsageUrl: async () => 'https://tenant.example.test/usage/fixture',
    fetchUsage: mocks.fetchUsage,
  }
})

import { NextRequest } from 'next/server'

import { GET } from '@/app/api/power-platform/usage/route'

const FLOW = '11111111-1111-4111-8111-111111111111'
const lookup = {
  status: 'complete',
  requested: 1,
  owners: { [FLOW]: { state: 'resolved', displayName: 'Avery Stone', ownerId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' } },
}
const call = (query: string) =>
  GET(new NextRequest(`http://localhost/api/power-platform/usage?from=2026-11-01&to=2026-11-30&${query}`))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.verifyAuth.mockResolvedValue({ user: { id: 'user-a', email: 'admin@example.test' } })
  mocks.hasPermission.mockReturnValue(true)
  mocks.loadOwners.mockResolvedValue(lookup)
  mocks.fetchUsage.mockResolvedValue({ ok: true, status: 200, payload: { value: [{ ResourceId: FLOW, ActiveUsers: 3 }] } })
})

describe('usage route flow owners', () => {
  it('adds the owner lookup for Power Automate summary rows and honors refresh', async () => {
    const body = await (await call('workload=powerAutomate&view=summary&refresh=true')).json()
    expect(body.owners).toEqual(lookup)
    expect(mocks.loadOwners).toHaveBeenCalledWith(expect.objectContaining({
      rows: [{ ResourceId: FLOW, ActiveUsers: 3 }],
      powerPlatformToken: 'token-fixture',
      forceRefresh: true,
    }))
  })

  it('does not look up owners for other workloads or the trend view', async () => {
    for (const query of ['workload=powerApps&view=summary', 'workload=powerAutomate&view=timeseries']) {
      const body = await (await call(query)).json()
      expect(body.owners).toBeUndefined()
    }
    expect(mocks.loadOwners).not.toHaveBeenCalled()
  })

  it('returns usage rows without names when the caller lacks portal.read', async () => {
    mocks.hasPermission.mockReturnValue(false)
    const body = await (await call('workload=powerAutomate&view=summary')).json()
    expect(body.value).toHaveLength(1)
    expect(body.owners).toBeUndefined()
    expect(mocks.loadOwners).not.toHaveBeenCalled()
  })
})
