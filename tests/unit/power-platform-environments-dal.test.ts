import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  cache: <T>(fn: T) => fn,
}))

const mocks = vi.hoisted(() => ({
  verifyAuth: vi.fn(),
  getBapTokenForUser: vi.fn(),
}))
vi.mock('@/lib/api-auth', () => ({ verifyAuth: mocks.verifyAuth }))
vi.mock('@/lib/graphClient', () => ({ getBapTokenForUser: mocks.getBapTokenForUser }))
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import {
  getPowerPlatformEnvironments,
  loadPowerPlatformEnvironments,
} from '@/lib/dal/power-platform-environments'
import { toDataverseEnvironmentOptions } from '@/lib/power-platform/dataverseEnvironmentOptions'

const session = { user: { id: 'caller-1', tenantId: 'tenant-a' } }
const fetchMock = vi.fn<typeof fetch>()
const BASE = 'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments'

beforeEach(() => {
  vi.stubEnv('PORTAL360_RESPONSE_CACHE', '')
  vi.stubEnv('REDIS_URL', '')
  vi.stubEnv('AZURE_REDIS_HOST', '')
  vi.stubEnv('AZURE_REDIS_CONNECTION_STRING', '')
  globalThis.__responseCache_redis = undefined
  globalThis.__responseCache_initPromise = undefined
  globalThis.__responseCache_memory?.clear()
  globalThis.__responseCache_inflight?.clear()
  mocks.verifyAuth.mockReset().mockResolvedValue(session)
  mocks.getBapTokenForUser.mockReset().mockResolvedValue('delegated-token')
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const env = (name: string, url?: string) => ({
  id: `/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/${name}`,
  name,
  properties: { displayName: name.toUpperCase(), linkedEnvironmentMetadata: url ? { instanceUrl: url } : undefined },
})

describe('loadPowerPlatformEnvironments', () => {
  it('lists environments with the delegated token and never an app-only credential', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ value: [env('a', 'https://a.crm.dynamics.com/')] }))

    const result = await loadPowerPlatformEnvironments(false)

    expect(result).toMatchObject({ ok: true, truncated: false })
    expect(mocks.getBapTokenForUser).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('$expand=properties.linkedEnvironmentMetadata')
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer delegated-token')
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('login.microsoftonline.com'))).toBe(false)
  })

  it('follows nextLink so a second page is not dropped', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ value: [env('a', 'https://a.crm.dynamics.com')], nextLink: `${BASE}?page=2` }))
      .mockResolvedValueOnce(Response.json({ value: [env('b', 'https://b.crm.dynamics.com')] }))

    const result = await loadPowerPlatformEnvironments(false)

    expect(result).toMatchObject({ ok: true, truncated: false })
    expect(result.ok && result.environments).toHaveLength(2)
  })

  it('does not send the token to an untrusted nextLink and reports the list as truncated', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ value: [env('a', 'https://a.crm.dynamics.com')], nextLink: 'https://evil.example.com/next' })
    )

    const result = await loadPowerPlatformEnvironments(false)

    expect(result).toMatchObject({ ok: true, truncated: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reports a later-page failure as truncated rather than failing or pretending completeness', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ value: [env('a', 'https://a.crm.dynamics.com')], nextLink: `${BASE}?page=2` }))
      .mockResolvedValueOnce(new Response('', { status: 500 }))

    const result = await loadPowerPlatformEnvironments(false)

    expect(result).toMatchObject({ ok: true, truncated: true })
    expect(result.ok && result.environments).toHaveLength(1)
  })

  it.each([
    [401, 'permission'],
    [403, 'permission'],
    [429, 'throttled'],
    [500, 'unavailable'],
  ] as const)('maps upstream HTTP %i to the %s state, not an empty list', async (status, reason) => {
    fetchMock.mockResolvedValueOnce(new Response('upstream detail that must not leak', { status }))

    const result = await loadPowerPlatformEnvironments(false)

    expect(result).toEqual({ ok: false, reason })
  })

  it('distinguishes consent from an expired sign-in', async () => {
    mocks.getBapTokenForUser.mockRejectedValueOnce(new DelegatedAuthRequiredError('consent_required'))
    expect(await loadPowerPlatformEnvironments(true)).toEqual({ ok: false, reason: 'consent' })

    mocks.getBapTokenForUser.mockRejectedValueOnce(new DelegatedAuthRequiredError('token_expired'))
    expect(await loadPowerPlatformEnvironments(true)).toEqual({ ok: false, reason: 'reauth' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('treats a network failure as unavailable', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))
    expect(await loadPowerPlatformEnvironments(false)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('stops at the page cap and reports the list as truncated', async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ value: [env('a', 'https://a.crm.dynamics.com')], nextLink: `${BASE}?page=next` })
    )

    const result = await loadPowerPlatformEnvironments(false)

    expect(result).toMatchObject({ ok: true, truncated: true })
    expect(fetchMock).toHaveBeenCalledTimes(20)
  })

  it('still maps the status when cancelling the failed response body also fails', async () => {
    const failed = new Response('detail', { status: 403 })
    vi.spyOn(failed.body!, 'cancel').mockRejectedValue(new Error('already closed'))
    fetchMock.mockResolvedValueOnce(failed)

    expect(await loadPowerPlatformEnvironments(false)).toEqual({ ok: false, reason: 'permission' })
  })
  it('performs no upstream work for an unauthenticated caller', async () => {
    mocks.verifyAuth.mockResolvedValueOnce(null)
    expect(await loadPowerPlatformEnvironments(false)).toEqual({ ok: false, reason: 'reauth' })
    expect(mocks.getBapTokenForUser).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('serves a warm entry until refresh bypasses it', async () => {
    fetchMock.mockImplementation(async () => Response.json({ value: [env('a', 'https://a.crm.dynamics.com')] }))

    await loadPowerPlatformEnvironments(false)
    await loadPowerPlatformEnvironments(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await loadPowerPlatformEnvironments(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not cache a failure', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ value: [env('a', 'https://a.crm.dynamics.com')] }))

    expect(await loadPowerPlatformEnvironments(false)).toEqual({ ok: false, reason: 'unavailable' })
    expect(await loadPowerPlatformEnvironments(false)).toMatchObject({ ok: true })
  })
})

describe('getPowerPlatformEnvironments', () => {
  it('returns null on failure so callers cannot mistake it for an empty tenant', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 403 }))
    expect(await getPowerPlatformEnvironments()).toBeNull()
  })
})

describe('toDataverseEnvironmentOptions', () => {
  it('keeps only environments with a linked Dataverse database and counts the rest', () => {
    const result = toDataverseEnvironmentOptions([
      env('b', 'https://b.crm4.dynamics.com/'),
      env('no-dataverse'),
      env('a', 'https://a.crm.dynamics.com'),
      null,
    ])

    expect(result.total).toBe(4)
    expect(result.withoutDataverse).toBe(2)
    expect(result.options.map((o) => o.displayName)).toEqual(['A', 'B'])
    expect(result.options[1].instanceUrl).toBe('https://b.api.crm4.dynamics.com')
  })

  it('prefers the API instance URL when present', () => {
    const { options } = toDataverseEnvironmentOptions([
      {
        id: 'x',
        name: 'x',
        properties: { linkedEnvironmentMetadata: { instanceApiUrl: 'https://x.api.crm.dynamics.com/', instanceUrl: 'https://x.crm.dynamics.com' } },
      },
    ])
    expect(options[0].instanceUrl).toBe('https://x.api.crm.dynamics.com')
    expect(options[0].displayName).toBe('x')
  })
})
