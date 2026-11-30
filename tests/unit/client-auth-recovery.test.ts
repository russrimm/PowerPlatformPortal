import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const recovery = vi.hoisted(() => ({ forceSignout: vi.fn() }))
vi.mock('@/lib/authClient', () => ({ forceSignout: recovery.forceSignout }))

import {
  classifyAuthFailure,
  currentCallbackUrl,
  describeFailureMessage,
  recoverPortalSession,
} from '@/lib/clientAuthRecovery'

describe('classifyAuthFailure', () => {
  it('treats a bare 401 and the legacy requiresAuth flag as an expired session', () => {
    expect(classifyAuthFailure(401, {}, 'flows')?.kind).toBe('session')
    expect(classifyAuthFailure(401, { requiresAuth: true }, 'flows')?.kind).toBe('session')
    expect(classifyAuthFailure(403, { requiresAuth: true }, 'flows')?.kind).toBe('session')
    expect(classifyAuthFailure(401, { error: 'reauth_required', reason: 'no_user_token' }, 'flows')?.kind).toBe('session')
  })

  it('keeps consent and interactive challenges distinct from session expiry', () => {
    const consent = classifyAuthFailure(401, { error: 'reauth_required', consentRequired: true }, 'apps')
    expect(consent?.kind).toBe('consent')
    expect(consent?.message).toContain('consent')

    const mfa = classifyAuthFailure(
      401,
      { error: 'reauth_required', interactionRequired: true, details: 'Complete multifactor authentication, then retry.' },
      'solutions',
    )
    expect(mfa).toEqual({ kind: 'interaction', message: 'Complete multifactor authentication, then retry.' })
  })

  it('accepts an error thrown by the shared fetcher', () => {
    const thrown = Object.assign(new Error('Interactive resource authentication required'), {
      status: 401,
      interactionRequired: true,
    })
    expect(classifyAuthFailure(thrown.status, thrown, 'flows')?.kind).toBe('interaction')
  })

  it('leaves separate identities and ordinary failures alone', () => {
    expect(classifyAuthFailure(401, { requiresDeviceAuth: true }, 'licensing')).toBeNull()
    expect(classifyAuthFailure(401, { requiresDevOpsAuth: true }, 'work items')).toBeNull()
    expect(classifyAuthFailure(403, { error: 'Forbidden' }, 'flows')).toBeNull()
    expect(classifyAuthFailure(500, { error: 'Failed to fetch flows' }, 'flows')).toBeNull()
    expect(classifyAuthFailure(200, null, 'flows')).toBeNull()
  })
})

describe('describeFailureMessage', () => {
  it('never shows a machine code or a raw upstream payload', () => {
    expect(describeFailureMessage(401, { error: 'reauth_required' }, 'flows')).toBe(
      'Your sign-in has expired. Sign in again to continue.',
    )
    expect(describeFailureMessage(500, { error: '{"odata.error":{"code":"x"}}' }, 'apps')).toBe(
      'Something went wrong with apps. Try again.',
    )
  })

  it('keeps a route-provided sentence', () => {
    expect(describeFailureMessage(404, { error: 'This environment was not found.' }, 'flows')).toBe(
      'This environment was not found.',
    )
  })

  it('names the consent gap instead of saying the sign-in expired', () => {
    const message = describeFailureMessage(401, { error: 'reauth_required', consentRequired: true }, 'Power Platform apps')
    expect(message).toMatch(/consent/i)
    expect(message).not.toMatch(/expired/i)
  })
})

describe('session recovery', () => {
  beforeEach(() => {
    recovery.forceSignout.mockReset()
    recovery.forceSignout.mockResolvedValue(undefined)
  })

  it('returns to the current page without nesting a previous callbackUrl', () => {
    vi.stubGlobal('window', {
      location: { href: 'https://portal.example.test/power-platform/environments?tab=apps&callbackUrl=%2Fold' },
    })
    expect(currentCallbackUrl()).toBe('/power-platform/environments?tab=apps')
  })

  it('starts one shared recovery that returns to the current page', () => {
    vi.stubGlobal('window', { location: { href: 'https://portal.example.test/power-platform/flows?environmentId=abc' } })
    recoverPortalSession()
    expect(recovery.forceSignout).toHaveBeenCalledExactlyOnceWith({
      callbackUrl: '/power-platform/flows?environmentId=abc',
    })
  })

  it('does not raise an unhandled rejection when recovery cannot start', async () => {
    vi.stubGlobal('window', { location: { href: 'https://portal.example.test/' } })
    recovery.forceSignout.mockRejectedValue(new Error('Session recovery requires a browser.'))
    expect(() => recoverPortalSession()).not.toThrow()
    await Promise.resolve()
  })
})

describe('page code does not bypass session recovery', () => {
  const root = path.resolve(__dirname, '..', '..', 'src')
  const NAVIGATION = /location\.(?:href|assign|replace)\s*(?:=|\()\s*\(?\s*[`'"]\/api\/auth\/sign(?:in|out)/
  const ANCHOR = /href="\/api\/auth\/sign(?:in|out)/

  function sourceFiles(directory: string): string[] {
    return readdirSync(directory).flatMap(entry => {
      const full = path.join(directory, entry)
      if (statSync(full).isDirectory()) return sourceFiles(full)
      return /\.(?:ts|tsx)$/.test(entry) ? [full] : []
    })
  }

  it('never sends the browser to /api/auth/signin or /api/auth/signout', () => {
    const offenders = sourceFiles(path.join(root, 'app'))
      .concat(sourceFiles(path.join(root, 'components')))
      .filter(file => {
        const text = readFileSync(file, 'utf8')
        return NAVIGATION.test(text) || ANCHOR.test(text)
      })
      .map(file => path.relative(root, file).replaceAll('\\', '/'))
    expect(offenders).toEqual([])
  })
})
