import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), admin: vi.fn(), ready: vi.fn(), everReady: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({ verifyAuth: mocks.auth, isAdmin: mocks.admin }))
vi.mock('@/lib/redis/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/redis/client')>()),
  isRedisClientReady: mocks.ready, hasRedisBeenReady: mocks.everReady,
}))
import { GET } from '@/app/api/auth/check/route'

const request = (cookie = '') => new NextRequest('http://localhost:3100/api/auth/check', {
  headers: { cookie },
})

beforeEach(() => {
  mocks.auth.mockReset().mockResolvedValue({ user: { role: 'admin' } })
  mocks.admin.mockReset().mockReturnValue(true)
  mocks.ready.mockReset().mockReturnValue(false)
  mocks.everReady.mockReset().mockReturnValue(false)
  vi.stubEnv('ENABLE_DEBUG_ENDPOINTS', '1')
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('AUTH_URL', 'https://portal.example.test')
  vi.stubEnv('AUTH_SECRET', 'test-only-secret')
  vi.stubEnv('AZURE_CLIENT_ID', 'test-client')
  vi.stubEnv('AZURE_CLIENT_SECRET', 'test-only-client-secret')
  vi.stubEnv('NEXT_PUBLIC_AUTH_COOKIE_NAMESPACE', 'power-platform-portal')
  vi.stubEnv('REDIS_URL', '')
  vi.stubEnv('AZURE_REDIS_CONNECTION_STRING', '')
  vi.stubEnv('AZURE_REDIS_HOST', '')
  vi.stubEnv('AZURE_REDIS_USE_ENTRA_ID', '')
})

describe('operator auth diagnostics', () => {
  it.each(['signed-out', 'non-admin', 'debug-disabled'])('keeps %s liveness minimal and uncached', async mode => {
    if (mode === 'signed-out') mocks.auth.mockResolvedValue(null)
    if (mode === 'non-admin') mocks.admin.mockReturnValue(false)
    if (mode === 'debug-disabled') vi.stubEnv('ENABLE_DEBUG_ENDPOINTS', '')
    const response = await GET(request())
    expect(await response.json()).toEqual({ ok: true, timestamp: expect.any(String) })
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(mocks.ready).not.toHaveBeenCalled()
  })

  it('reports runtime Redis fallback instead of inferring connectivity from a configured URL', async () => {
    vi.stubEnv('REDIS_URL', 'redis://cache.example.test')
    mocks.everReady.mockReturnValue(true)
    const response = await GET(request())
    const body = await response.json()
    expect(body.tokenStore).toMatchObject({
      backend: 'in-memory', configured: true, runtimeEnabled: true,
      connectionReady: false, previouslyConnected: true, warning: expect.stringContaining('fallback'),
    })
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(JSON.stringify(body)).not.toContain('redis://cache.example.test')
    expect(JSON.stringify(body)).not.toContain('test-only-secret')
  })

  it('does not claim an Entra Redis connection when its enabling flag is false', async () => {
    vi.stubEnv('AZURE_REDIS_HOST', 'cache.example.test')
    vi.stubEnv('AZURE_REDIS_USE_ENTRA_ID', 'false')
    expect((await (await GET(request())).json()).tokenStore).toMatchObject({
      backend: 'in-memory', configured: false, runtimeEnabled: false, connectionReady: false,
    })
  })

  it('distinguishes disabled local Redis from an observed production connection', async () => {
    vi.stubEnv('REDIS_URL', 'redis://cache.example.test')
    vi.stubEnv('NODE_ENV', 'development')
    mocks.ready.mockReturnValue(true)
    expect((await (await GET(request())).json()).tokenStore).toMatchObject({
      backend: 'in-memory', configured: true, runtimeEnabled: false, connectionReady: false,
    })
    vi.stubEnv('NODE_ENV', 'production')
    expect((await (await GET(request())).json()).tokenStore).toMatchObject({
      backend: 'redis', configured: true, runtimeEnabled: true, connectionReady: true,
    })
  })

  it('ignores other applications and legitimate active-tenant Host cookies in recovery guidance', async () => {
    const body = await (await GET(request(
      '__Host-next-auth.csrf-token=source; __Secure-next-auth.session-token=source-session; ' +
      '__Host-portal-power-platform-portal_active_tenant=tenant',
    ))).json()
    expect(body.cookies).toMatchObject({
      present: [], hasSessionCookie: false, hasCsrfCookie: false, hasOldHostPrefix: false,
    })
    expect(body.hints.join(' ')).not.toMatch(/clear.*cookies|CSRF validation will fail/i)
  })

  it('recognizes only its own session chunks and legacy auth cookies without suggesting global cleanup', async () => {
    const body = await (await GET(request(
      '__Secure-next-auth-power-platform-portal.session-token.0=opaque; ' +
      '__Secure-next-auth-power-platform-portal.csrf-token=opaque; ' +
      '__Host-next-auth-power-platform-portal.csrf-token=old; unrelated=private',
    ))).json()
    expect(body.cookies).toMatchObject({ hasSessionCookie: true, hasCsrfCookie: true, hasOldHostPrefix: true })
    expect(body.cookies.present).not.toContain('unrelated')
    expect(body.hints.join(' ')).not.toMatch(/clear all cookies|CSRF validation will fail/i)
    expect(JSON.stringify(body)).not.toContain('opaque')
  })
})
