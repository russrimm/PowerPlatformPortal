import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import {
  getAuthCleanupCookieNames, getCsrfCookieCandidates, getSessionCookieCandidates,
} from '@/lib/authCookies'

describe('standalone cookie isolation', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_AUTH_COOKIE_NAMESPACE', 'power-platform-portal')
    vi.stubEnv('AUTH_COOKIE_NAMESPACE', 'power-platform-portal')
  })

  it('does not read or clear the source portal cookies', () => {
    for (const names of [
      getSessionCookieCandidates(), getCsrfCookieCandidates(), getAuthCleanupCookieNames(),
    ]) {
      expect(names.length).toBeGreaterThan(0)
      expect(names.every(name => name.includes('next-auth-power-platform-portal.'))).toBe(true)
    }
  })

  it('retains legacy recovery only for deployments without a namespace', () => {
    vi.stubEnv('NEXT_PUBLIC_AUTH_COOKIE_NAMESPACE', '')
    vi.stubEnv('AUTH_COOKIE_NAMESPACE', '')
    vi.stubEnv('NEXTAUTH_COOKIE_NAMESPACE', '')
    expect(getAuthCleanupCookieNames()).toContain('authjs.session-token')
  })
})

describe('canonical CSRF origin', () => {
  beforeEach(() => {
    vi.stubEnv('AUTH_URL', 'https://portal.example.test')
    vi.stubEnv('NEXT_PUBLIC_AUTH_COOKIE_NAMESPACE', 'power-platform-portal')
  })

  async function check(origin: string, extra: Record<string, string> = {}) {
    vi.resetModules()
    const { validateCsrf } = await import('@/lib/csrf')
    return validateCsrf(new NextRequest('https://portal.example.test/api/user-settings', {
      method: 'PUT',
      headers: {
        origin,
        cookie: 'next-auth-power-platform-portal.csrf-token=test-token|signature',
        'x-csrf-token': 'test-token',
        ...extra,
      },
    }))
  }

  it('accepts the canonical origin behind a proxy', async () => {
    expect((await check('https://portal.example.test', { host: 'internal:8080' })).ok).toBe(true)
  })

  it('does not let caller-controlled forwarding headers override the canonical origin', async () => {
    const result = await check('https://attacker.example', {
      'x-forwarded-host': 'attacker.example', 'x-forwarded-proto': 'https',
    })
    expect(result).toEqual({ ok: false, reason: 'origin-mismatch' })
  })

  it('rejects a missing token on a same-origin write', async () => {
    expect((await check('https://portal.example.test', { 'x-csrf-token': '' })).ok).toBe(false)
  })
})
