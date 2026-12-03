/**
 * The tables route follows a `nextLink` that the browser sends back. It must
 * only ever follow the EntityDefinitions collection of the supplied
 * environment, and must never put the caller's Dataverse token on a request to
 * any other destination.
 */
import { NextRequest } from 'next/server'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const INSTANCE = 'https://org123.crm.dynamics.com'
const COLLECTION = `${INSTANCE}/api/data/v9.2/EntityDefinitions`
const TOKEN = 'dataverse-token-that-must-not-leak'

const mocks = vi.hoisted(() => ({ getToken: vi.fn() }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: async () => ({ user: { email: 'user@example.test' } }),
  UNAUTHORIZED_RESPONSE: () => new Response(null, { status: 401 }),
}))
vi.mock('@/lib/dataverseToken', () => ({
  getDataverseTokenForUser: mocks.getToken,
  getDataverseDelegatedToken: vi.fn(),
}))
vi.mock('@/lib/getServerToken', () => ({ getServerTokens: async () => ({ accessToken: null }) }))

const fetchMock = vi.fn()

// The first import compiles the whole route graph, which can exceed the default timeout on a cold cache.
beforeAll(async () => {
  await import('@/app/api/power-platform/dataverse/tables/route')
}, 60_000)

function request(nextLink: string) {
  const url = new URL('https://portal.example.test/api/power-platform/dataverse/tables')
  url.searchParams.set('instanceUrl', INSTANCE)
  url.searchParams.set('nextLink', nextLink)
  return new NextRequest(url)
}

beforeEach(() => {
  mocks.getToken.mockReset()
  mocks.getToken.mockResolvedValue(TOKEN)
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const REJECTED: Array<[string, string]> = [
  ['a foreign host', 'https://attacker.example/api/data/v9.2/EntityDefinitions?$skiptoken=1'],
  ['a different scheme', `http://org123.crm.dynamics.com/api/data/v9.2/EntityDefinitions?$skiptoken=1`],
  ['a userinfo trick that moves the host', 'https://org123.crm.dynamics.com@attacker.example/api/data/v9.2/EntityDefinitions?$skiptoken=1'],
  ['credentials on the real host', 'https://user:secret@org123.crm.dynamics.com/api/data/v9.2/EntityDefinitions?$skiptoken=1'],
  ['a different port', 'https://org123.crm.dynamics.com:8443/api/data/v9.2/EntityDefinitions?$skiptoken=1'],
  ['a look-alike suffix host', 'https://org123.crm.dynamics.com.attacker.example/api/data/v9.2/EntityDefinitions?$skiptoken=1'],
  ['a look-alike prefix host', 'https://xorg123.crm.dynamics.com/api/data/v9.2/EntityDefinitions?$skiptoken=1'],
  ['another environment', 'https://other.crm.dynamics.com/api/data/v9.2/EntityDefinitions?$skiptoken=1'],
  ['a different collection', `${INSTANCE}/api/data/v9.2/systemusers?$skiptoken=1`],
  ['a path that climbs out of the collection', `${COLLECTION}/../systemusers?$skiptoken=1`],
  ['an encoded dot-dot path', `${COLLECTION}/%2e%2e/systemusers`],
  ['a fragment', `${COLLECTION}?$skiptoken=1#frag`],
  ['a relative URL', '/api/data/v9.2/EntityDefinitions?$skiptoken=1'],
  ['text that is not a URL', 'not a url'],
]

describe('dataverse tables nextLink', () => {
  it.each(REJECTED)('refuses %s without acquiring or sending a token', async (_name, nextLink) => {
    const { GET } = await import('@/app/api/power-platform/dataverse/tables/route')

    const response = await GET(request(nextLink))
    const text = await response.text()

    expect(response.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.getToken).not.toHaveBeenCalled()
    expect(text).not.toContain('attacker')
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain('secret')
  })

  it('follows a nextLink for the same collection and refuses redirects', async () => {
    const nextLink = `${COLLECTION}?$skiptoken=abc`
    fetchMock.mockResolvedValue(Response.json({ value: [{ LogicalName: 'account', EntitySetName: 'accounts' }] }))
    const { GET } = await import('@/app/api/power-platform/dataverse/tables/route')

    const response = await GET(request(nextLink))

    expect(response.status).toBe(200)
    expect((await response.json()).value).toMatchObject([{ logicalName: 'account', entitySetName: 'accounts' }])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(nextLink)
    expect(init.redirect).toBe('error')
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`)
  })

  it('does not follow a redirect from a legitimate-looking link to another host', async () => {
    // With redirect: 'error' the runtime rejects instead of re-sending the Authorization header.
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      if (init.redirect === 'error') throw new TypeError('fetch failed: unexpected redirect')
      return new Response(null, { status: 302, headers: { location: 'https://attacker.example/collect' } })
    })
    const { GET } = await import('@/app/api/power-platform/dataverse/tables/route')

    const response = await GET(request(`${COLLECTION}?$skiptoken=abc`))
    const text = await response.text()

    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls.every(([, init]) => init.redirect === 'error')).toBe(true)
    expect(text).not.toContain('attacker')
    expect(text).not.toContain(TOKEN)
  })
})
