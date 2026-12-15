import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ verifyAuth: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  requirePermission: () => null,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/getServerToken', () => ({
  getServerTokens: async () => ({ accessToken: 'a', idToken: 'i', refreshToken: 'r' }),
}))
vi.mock('@/lib/ppToken', () => ({ getPowerPlatformDelegatedToken: async () => 'test-pp-token' }))
vi.mock('@/lib/cache', () => ({
  scopeCacheKey: (prefix: string) => prefix,
  createScopedMemoryCache: () => ({ get: () => undefined, set: () => undefined }),
}))

import { GET, POST } from '@/app/api/power-platform/inventory/route'

const ENV = '00000000-0000-4000-8000-000000000001'

function stubInventory(options: { appsFail?: boolean } = {}) {
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const body = String(init.body)
    bodies.push(body)
    if (body.includes('startswith')) {
      if (options.appsFail) return new Response('', { status: 500 })
      return Response.json({
        data: [
          { type: 'microsoft.powerapps/canvasapps', subType: '', envId: ENV, resourceCount: 4 },
          { type: 'microsoft.powerapps/codeapps', subType: 'vibeApp', envId: ENV, resourceCount: 2 },
          { type: 'microsoft.powerapps/apps', subType: 'microsoftApp', envId: ENV, resourceCount: 1 },
        ],
      })
    }
    return Response.json({
      data: [
        { type: 'microsoft.powerpages/sites', envId: ENV, resourceCount: 3 },
        { type: 'microsoft.powerautomate/cloudflows', envId: ENV, resourceCount: 6 },
      ],
      value: [
        { type: 'microsoft.powerpages/sites', resourceCount: 3 },
        { type: 'microsoft.powerautomate/cloudflows', resourceCount: 6 },
      ],
    })
  }))
  return bodies
}

describe('Power Platform inventory summary', () => {
  beforeEach(() => {
    mocks.verifyAuth.mockResolvedValue({ user: { id: 'user-a', email: 'user.a@example.test' } })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('counts Power Pages sites by their real type and apps of every type separately', async () => {
    const bodies = stubInventory()

    const response = await GET(new Request('http://localhost/api/power-platform/inventory') as never)
    const body = await response.json()

    const summaryQuery = bodies.find(text => !text.includes('startswith')) ?? ''
    expect(summaryQuery).toContain('microsoft.powerpages/sites')
    expect(summaryQuery).not.toContain('microsoft.powerapps/powerpages')
    expect(summaryQuery).not.toContain('canvasapps')
    expect(body.counts).toMatchObject({
      powerPages: 3, flows: 6, canvasApps: 4, codeApps: 2, managedApps: 1, totalApps: 7,
    })
    expect(body.appTypeStatus).toMatchObject({ status: 'ok' })
    expect(body.partial).toBeUndefined()
  })

  it('marks the summary partial when the app count fails instead of reporting zero apps', async () => {
    stubInventory({ appsFail: true })

    const body = await (await GET(new Request('http://localhost/api/power-platform/inventory') as never)).json()

    expect(body.appTypeStatus).toMatchObject({ status: 'unavailable', reason: 'upstream_error' })
    expect(body.partial).toBe(true)
    expect(body.warning).toMatch(/not shown as zero/)
    expect(body.counts.totalApps).toBe(0)
  })

  it('returns per-environment counts that include code, managed and App Builder apps', async () => {
    stubInventory()

    const response = await POST(new Request('http://localhost/api/power-platform/inventory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ environmentId: ENV }),
    }) as never)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.counts).toMatchObject({ powerPages: 3, flows: 6, totalApps: 7, codeApps: 2 })
    expect(body.appTypeStatus.status).toBe('ok')
  })
})
