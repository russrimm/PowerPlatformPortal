/**
 * Where a caller's Dataverse token may be sent. Routes that take a host or a
 * continuation link from the request must accept only a canonical Dataverse
 * environment (or the exact collection of the supplied one) and must refuse
 * redirects, so the token cannot be steered to another destination.
 */
import { NextRequest } from 'next/server'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { isSameCollectionUrl } from '@/lib/validators'

const INSTANCE = 'https://org123.crm.dynamics.com'
const TOKEN = 'dataverse-token-that-must-not-leak'
const GUID = '11111111-1111-4111-8111-111111111111'

const mocks = vi.hoisted(() => ({
  userToken: vi.fn(),
  delegatedToken: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: async () => ({ user: { email: 'user@example.test' } }),
  requirePermission: () => null,
  UNAUTHORIZED_RESPONSE: () => new Response(null, { status: 401 }),
}))
vi.mock('@/lib/dataverseToken', () => ({
  getDataverseTokenForUser: mocks.userToken,
  getDataverseDelegatedToken: vi.fn(),
}))
vi.mock('@/lib/ppToken', () => ({ getDataverseDelegatedToken: mocks.delegatedToken }))
vi.mock('@/lib/getServerToken', () => ({
  getServerTokens: async () => ({ accessToken: 'portal-access-token', idToken: null, refreshToken: null }),
}))
vi.mock('@/lib/securityAudit', () => ({
  logSensitiveActionSuccess: vi.fn(),
  logSensitiveActionFailure: vi.fn(),
  logSensitiveAction: vi.fn(),
}))

const fetchMock = vi.fn()

beforeAll(async () => {
  await import('@/app/api/power-platform/dataverse/elastic-table/route')
  await import('@/app/api/power-platform/dataverse/transcripts/route')
}, 90_000)

beforeEach(() => {
  mocks.userToken.mockReset()
  mocks.userToken.mockResolvedValue(TOKEN)
  mocks.delegatedToken.mockReset()
  mocks.delegatedToken.mockResolvedValue(TOKEN)
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('isSameCollectionUrl', () => {
  const collection = `${INSTANCE}/api/data/v9.2/conversationtranscripts`

  it('accepts the same collection with an opaque query', () => {
    expect(isSameCollectionUrl(collection, `${collection}?$skiptoken=%3Ccookie%3E`)).toBe(true)
  })

  it.each([
    ['credentials', `https://user:pw@org123.crm.dynamics.com/api/data/v9.2/conversationtranscripts`],
    ['a fragment', `${collection}#x`],
    ['another scheme', collection.replace('https:', 'http:')],
    ['another port', `https://org123.crm.dynamics.com:444/api/data/v9.2/conversationtranscripts`],
    ['another collection', `${INSTANCE}/api/data/v9.2/systemusers`],
  ])('rejects %s', (_name, candidate) => {
    expect(isSameCollectionUrl(collection, candidate)).toBe(false)
  })
})

describe('elastic table DeleteMultiple', () => {
  const post = (instanceUrl: string) =>
    new NextRequest('https://portal.example.test/api/power-platform/dataverse/elastic-table', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        instanceUrl,
        entitySetName: 'contoso_sensordatas',
        tableLogicalName: 'contoso_sensordata',
        primaryIdAttribute: 'contoso_sensordataid',
        rows: [{ id: GUID }],
      }),
    })

  it.each([
    ['a foreign host', 'https://attacker.example'],
    ['a look-alike host', 'https://org123.crm.dynamics.com.attacker.example'],
    ['a userinfo trick', 'https://org123.crm.dynamics.com@attacker.example'],
    ['plain http', 'http://org123.crm.dynamics.com'],
    ['a path on the real host', 'https://org123.crm.dynamics.com/other'],
  ])('refuses %s before any token is requested or sent', async (_name, instanceUrl) => {
    const { POST } = await import('@/app/api/power-platform/dataverse/elastic-table/route')

    const response = await POST(post(instanceUrl))

    expect(response.status).toBe(400)
    expect(mocks.delegatedToken).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(JSON.stringify(await response.json())).not.toContain(TOKEN)
  })

  it('sends the token only to the canonical host and refuses redirects', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    const { POST } = await import('@/app/api/power-platform/dataverse/elastic-table/route')

    const response = await POST(post(INSTANCE))

    expect(response.status).toBe(200)
    const [url, init] = fetchMock.mock.calls[0]
    expect(new URL(url).origin).toBe(INSTANCE)
    expect(init.redirect).toBe('error')
  })
})

describe('conversation transcripts paging', () => {
  const post = (nextLink: string) =>
    new NextRequest('https://portal.example.test/api/power-platform/dataverse/transcripts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ instanceUrl: INSTANCE, botId: GUID, nextLink }),
    })

  it('refuses a cursor for another host without sending a token', async () => {
    const { POST } = await import('@/app/api/power-platform/dataverse/transcripts/route')

    const response = await POST(post('https://attacker.example/api/data/v9.2/conversationtranscripts?$skiptoken=1'))

    expect(response.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.userToken).not.toHaveBeenCalled()
  })

  it('follows its own collection and refuses redirects', async () => {
    fetchMock.mockResolvedValue(Response.json({ value: [] }))
    const { POST } = await import('@/app/api/power-platform/dataverse/transcripts/route')

    const response = await POST(post(`https://org123.api.crm.dynamics.com/api/data/v9.2/conversationtranscripts?$skiptoken=abc`))

    expect(response.status).toBe(200)
    expect(fetchMock.mock.calls[0][1].redirect).toBe('error')
  })
})
