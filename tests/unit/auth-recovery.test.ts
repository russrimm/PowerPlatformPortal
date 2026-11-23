import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const state = vi.hoisted(() => ({ deleted: vi.fn(), cookieDeleted: vi.fn(), get: vi.fn(), verify: vi.fn() }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: state.get, delete: state.cookieDeleted }),
}))
vi.mock('@/lib/tokenStore', () => ({ tokenStore: { delete: state.deleted } }))
vi.mock('@/lib/sessionCookieIdentity', () => ({ verifySessionCookieJti: state.verify }))
import { POST as clear, GET as clearGet } from '@/app/api/auth/force-clear/route'
import { POST as signout, GET as signoutGet } from '@/app/api/auth/force-signout/route'

describe('session recovery boundaries', () => {
  beforeEach(() => {
    vi.stubEnv('AUTH_URL', 'https://portal.example.test')
    vi.stubEnv('NEXT_PUBLIC_AUTH_COOKIE_NAMESPACE', 'power-platform-portal')
    state.get.mockReturnValue(undefined)
    state.verify.mockResolvedValue(null)
  })

  it.each([['clear', clear], ['signout', signout]] as const)(
    '%s rejects a forged forwarding origin before clearing cookies',
    async (_, handler) => {
      const request = new NextRequest('https://portal.example.test/api/auth/force-clear', {
        method: 'POST',
        headers: {
          origin: 'https://attacker.example',
          'x-forwarded-host': 'attacker.example',
          'x-forwarded-proto': 'https',
        },
      })
      expect((await handler(request)).status).toBe(403)
      expect(state.cookieDeleted).not.toHaveBeenCalled()
      expect(state.deleted).not.toHaveBeenCalled()
    },
  )

  it.each([['clear', clear], ['signout', signout]] as const)(
    '%s clears only this app on a canonical same-origin recovery',
    async (_, handler) => {
      const response = await handler(new NextRequest('https://portal.example.test/api/auth/force-clear', {
        method: 'POST', headers: { origin: 'https://portal.example.test' },
      }))
      expect(response.status).toBe(200)
      const names = response.cookies.getAll().map(cookie => cookie.name)
      expect(names.length).toBeGreaterThan(0)
      expect(names.every(name => name.includes('next-auth-power-platform-portal.'))).toBe(true)
    },
  )

  it('does not perform GET-triggered logout', async () => {
    expect((await clearGet()).status).toBe(405)
    expect((await signoutGet()).status).toBe(405)
  })

  it('does not delete another session using an unsigned cookie JTI', async () => {
    state.get.mockReturnValue({ value: `unsigned.${Buffer.from(JSON.stringify({ jti: 'victim-session' })).toString('base64url')}.invalid` })
    const response = await signout(new NextRequest('https://portal.example.test/api/auth/force-signout', {
      method: 'POST', headers: { origin: 'https://portal.example.test' },
    }))
    expect(response.status).toBe(200)
    expect(state.deleted).not.toHaveBeenCalled()
  })

  it('purges only the cryptographically verified session identity', async () => {
    state.get.mockReturnValue({ value: 'signed-cookie' })
    state.verify.mockResolvedValue('verified-session')
    const response = await signout(new NextRequest('https://portal.example.test/api/auth/force-signout', {
      method: 'POST', headers: { origin: 'https://portal.example.test' },
    }))
    expect(response.status).toBe(200)
    expect(state.verify).toHaveBeenCalledWith('signed-cookie')
    expect(state.deleted).toHaveBeenCalledExactlyOnceWith('verified-session')
  })
})
