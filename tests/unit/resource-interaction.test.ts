import { afterEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ signout: vi.fn() }))
vi.mock('@/lib/authClient', () => ({ forceSignout: mocks.signout }))
import { installCsrfFetchInterceptor } from '@/lib/csrf-client'
import { parseApiErrorResponse } from '@/lib/clientApiError'
import { fetcher } from '@/lib/apiClient'

afterEach(() => { vi.unstubAllGlobals(); mocks.signout.mockReset() })

describe('resource step-up versus portal session expiry', () => {
  it('uses this app’s CSRF cookie rather than the source portal cookie for writes', async () => {
    vi.stubEnv('NEXT_PUBLIC_AUTH_COOKIE_NAMESPACE', 'power-platform-portal')
    vi.stubGlobal('document', {
      cookie: 'next-auth.csrf-token=source-token%7Csignature; next-auth-power-platform-portal.csrf-token=standalone-token%7Csignature',
    })
    const request = vi.fn().mockResolvedValue(Response.json({ ok: true }))
    const browser = { fetch: request, location: new URL('http://localhost:3100/power-platform/environments') }
    vi.stubGlobal('window', browser)
    installCsrfFetchInterceptor()
    await browser.fetch('/api/user-settings', { method: 'PUT', body: '{}' })
    expect(new Headers(request.mock.calls[0][1].headers).get('x-csrf-token')).toBe('standalone-token')
  })

  for (const body of [
    { error: 'reauth_required', interactionRequired: true, reason: 'obo_failed' },
    { error: 'reauth_required', consentRequired: true, reason: 'consent_required' },
  ]) {
    it(`preserves the valid portal session for ${body.reason} recovery guidance`, async () => {
      const browser = {
        fetch: vi.fn().mockResolvedValue(Response.json(body, { status: 401 })),
        location: new URL('http://localhost:3101/power-platform/copilot-studio'),
      }
      vi.stubGlobal('window', browser)
      installCsrfFetchInterceptor()
      const response = await browser.fetch('/api/power-platform/copilot-studio/agents')
      expect(response.status).toBe(401)
      expect(mocks.signout).not.toHaveBeenCalled()
    })
  }

  it('still clears a genuinely expired portal session once without an infinite redirect loop', async () => {
    const browser = {
      fetch: vi.fn().mockResolvedValue(Response.json({ error: 'reauth_required', reason: 'no_session' }, { status: 401 })),
      location: new URL('http://localhost:3101/power-platform/copilot-studio'),
    }
    vi.stubGlobal('window', browser)
    installCsrfFetchInterceptor()
    await browser.fetch('/api/power-platform/copilot-studio/agents')
    await browser.fetch('/api/power-platform/copilot-studio/agents')
    expect(mocks.signout).toHaveBeenCalledTimes(1)
  })

  it('distinguishes resource authentication from a portal sign-in failure in the error UI', async () => {
    await expect(parseApiErrorResponse(Response.json({
      interactionRequired: true, error: 'reauth_required',
      details: 'Complete Azure authentication in the signed-in organization, then retry.',
    }, { status: 401 }), 'agent inventory')).resolves.toMatchObject({
      kind: 'interaction', message: 'Complete Azure authentication in the signed-in organization, then retry.',
    })

  })

  it('does not refresh or sign out the portal when the shared API client receives resource step-up', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({
      interactionRequired: true, details: 'Complete interactive resource authentication.',
    }, { status: 401 }))
    vi.stubGlobal('fetch', fetch)
    await expect(fetcher('/api/power-platform/copilot-studio/agents')).rejects.toMatchObject({
      status: 401, noRetry: true, interactionRequired: true,
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(mocks.signout).not.toHaveBeenCalled()
  })
})
