import { NextRequest, NextResponse } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ verifyAuth: vi.fn(), getToken: vi.fn(), fetch: vi.fn() }))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  UNAUTHORIZED_RESPONSE: () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/graphClient', () => ({ getBapTokenForUser: mocks.getToken }))
import { GET, QUICK_ACTIONS } from '@/app/api/search/global/route'

const request = (query: string) => new NextRequest(`http://localhost:3100/api/search/global?${query}`)
describe('Power Platform-only live search', () => {
  beforeEach(() => {
    mocks.verifyAuth.mockResolvedValue({ user: { role: 'viewer' } })
    mocks.getToken.mockResolvedValue('test-only-token')
    mocks.fetch.mockReset()
    vi.stubGlobal('fetch', mocks.fetch)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('requires authentication and the existing Power Platform navigation grant', async () => {
    mocks.verifyAuth.mockResolvedValueOnce(null)
    expect((await GET(request('q=test'))).status).toBe(401)
    mocks.verifyAuth.mockResolvedValueOnce({ user: { navScopes: [] } })
    expect((await GET(request('q=test'))).status).toBe(403)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('rejects invalid limits before making live calls', async () => {
    expect((await GET(request('q=test&limit=1000'))).status).toBe(400)
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('returns live matching environments and explicitly marks truncated collections', async () => {
    mocks.fetch.mockResolvedValue(NextResponse.json({
      value: [{ name: 'live-env', properties: { displayName: 'Production Dataverse' } }],
      nextLink: 'https://api.bap.microsoft.com/next',
    }))
    const body = await (await GET(request('q=Production'))).json()
    expect(body.results).toEqual(expect.arrayContaining([expect.objectContaining({
      title: 'Production Dataverse', href: '/power-platform/environments?search=live-env',
    })]))
    expect(body.availability.sources.environments).toMatchObject({ available: true, complete: false, limitReached: true })
    expect(body.availability.complete).toBe(false)
    expect(mocks.fetch.mock.calls[0][0]).toMatch(/^https:\/\/api\.bap\.microsoft\.com\//)
  })

  it('keeps local pages usable but never disguises a live integration failure', async () => {
    mocks.fetch.mockResolvedValue(new Response(null, { status: 403 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const body = await (await GET(request('q=Dataverse'))).json()
    expect(body.results.length).toBeGreaterThan(0)
    expect(body.results.every((item: { href: string }) => item.href.startsWith('/power-platform'))).toBe(true)
    expect(body.availability.sources.environments).toMatchObject({ available: false, complete: false, status: 403 })
    expect(body.availability.complete).toBe(false)
    expect(QUICK_ACTIONS.every(action => action.href.startsWith('/power-platform'))).toBe(true)
  })
})
