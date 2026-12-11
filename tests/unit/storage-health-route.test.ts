import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), report: vi.fn() }))

vi.mock('server-only', () => ({}))
// The real api-auth guards run; only the session source and unrelated imports are replaced.
vi.mock('@/lib/auth', () => ({ auth: mocks.auth }))
vi.mock('@/lib/dal/tenant-context', () => ({ getRequestedTenantId: async () => null }))
vi.mock('@/lib/graphClient', () => ({ getGraphClientForUser: vi.fn() }))
vi.mock('@/lib/storageHealth/service', () => ({ getStorageHealth: mocks.report }))

import { GET } from '@/app/api/admin/storage-health/route'
import * as route from '@/app/api/admin/storage-health/route'

const sample = {
  checkedAt: '2026-12-02T00:00:00.000Z',
  cached: false,
  ageSeconds: 0,
  overall: { status: 'ok', summary: 'Every store is healthy and durable.' },
  backends: [],
  stores: [],
  observed: [],
  limits: [],
}

const HOME = '11111111-1111-4111-8111-111111111111'
const OTHER = '33333333-3333-4333-8333-333333333333'
const request = (query = '') => new NextRequest(`https://portal.example.test/api/admin/storage-health${query}`)
const signedInAs = (role: 'admin' | 'operator' | 'viewer', tenantId = HOME) =>
  mocks.auth.mockResolvedValue({ user: { email: `${role}@example.test`, role, tenantId } })

beforeEach(() => {
  vi.stubEnv('HOME_TENANT_ID', HOME)
  mocks.auth.mockReset()
  mocks.report.mockReset().mockResolvedValue(sample)
})

describe('GET /api/admin/storage-health authorization', () => {
  it('rejects an administrator issued by another tenant: deployment health is the operator tenant\'s', async () => {
    signedInAs('admin', OTHER)
    const response = await GET(request())
    expect(response.status).toBe(403)
    expect(mocks.report).not.toHaveBeenCalled()
  })

  it('rejects a signed-out caller with 401 and runs no probe', async () => {
    mocks.auth.mockResolvedValue(null)
    const response = await GET(request())
    expect(response.status).toBe(401)
    expect(mocks.report).not.toHaveBeenCalled()
  })

  it('rejects a session with an error as signed out', async () => {
    mocks.auth.mockResolvedValue({ user: { email: 'admin@example.test', role: 'admin' }, error: 'RefreshTokenError' })
    expect((await GET(request())).status).toBe(401)
    expect(mocks.report).not.toHaveBeenCalled()
  })

  it.each(['viewer', 'operator'] as const)('rejects a %s with 403 and runs no probe', async role => {
    signedInAs(role)
    const response = await GET(request())
    expect(response.status).toBe(403)
    expect(mocks.report).not.toHaveBeenCalled()
    expect(JSON.stringify(await response.json())).not.toContain('stores')
  })

  it('returns the report to an administrator, uncached', async () => {
    signedInAs('admin')
    const response = await GET(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(sample)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(mocks.report).toHaveBeenCalledWith({ refresh: false })
  })

  it('passes an explicit refresh through; the service decides whether it is allowed yet', async () => {
    signedInAs('admin')
    await GET(request('?refresh=1'))
    expect(mocks.report).toHaveBeenCalledWith({ refresh: true })
    await GET(request('?refresh=true'))
    expect(mocks.report).toHaveBeenLastCalledWith({ refresh: false })
  })

  it('exposes only a read-only method, so it needs no CSRF token and cannot change anything', () => {
    expect(Object.keys(route).filter(name => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(name))).toEqual([])
  })

  it('fails with a generic message and never echoes an unexpected error', async () => {
    signedInAs('admin')
    mocks.report.mockRejectedValue(new Error('connect to redis://:s3cret-password@cache.redis.cache.windows.net failed'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const response = await GET(request())
    expect(response.status).toBe(500)
    const text = JSON.stringify(await response.json()) + JSON.stringify(spy.mock.calls)
    expect(text).not.toContain('s3cret-password')
    expect(text).not.toContain('cache.redis')
  })
})
