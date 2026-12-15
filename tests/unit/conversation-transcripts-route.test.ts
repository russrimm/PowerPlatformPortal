import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({ verifyAuth: vi.fn(), token: vi.fn(), hasPermission: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  hasPermissionForSession: mocks.hasPermission,
  requireCsrf: () => null,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
  FORBIDDEN_RESPONSE: () => Response.json({ error: 'Forbidden' }, { status: 403 }),
  reauthRequiredResponse: () => Response.json({ error: 'reauth_required' }, { status: 401 }),
  createErrorResponse: (message: string, status: number) => Response.json({ error: message }, { status }),
}))
vi.mock('@/lib/graphClient', () => ({ getGraphClientForUser: vi.fn() }))
vi.mock('@/lib/dataverseToken', () => ({ getDataverseTokenForUser: mocks.token }))

import { GET } from '@/app/api/power-platform/dataverse/conversationtranscripts/route'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { parseApiErrorResponse } from '@/lib/clientApiError'
import { logger } from '@/lib/logger'

// The real response cache runs here, so these tests also show what is and is not stored.
let environment = 0
let instanceUrl = ''
const call = () => GET(new NextRequest(
  `http://localhost/api/power-platform/dataverse/conversationtranscripts?instanceUrl=${encodeURIComponent(instanceUrl)}`,
))

const PRIVATE_MESSAGE =
  'Principal user (Id=00000000-0000-0000-0000-000000000000, type=8, roleCount=1) is missing prvReadconversationtranscript ' +
  'privilege (Id=00000000-0000-0000-0000-000000000001) on OTC=0 for entity conversationtranscript, alex.viewer@contoso.example'
const dataverseError = (status: number, code: string, message = PRIVATE_MESSAGE) =>
  Response.json({ error: { code, message } }, { status })

const stubFetch = (...responses: Array<Response | Error>) => {
  const fetchMock = vi.fn(async () => {
    const next = responses.shift()
    if (!next) throw new Error('unexpected extra fetch')
    if (next instanceof Error) throw next
    return next
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('Dataverse conversation transcripts route', () => {
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    environment += 1
    instanceUrl = `https://contoso-${environment}.crm.dynamics.com`
    mocks.verifyAuth.mockResolvedValue({ user: { id: 'user-a', email: 'user.a@example.test' } })
    mocks.hasPermission.mockReturnValue(true)
    mocks.token.mockResolvedValue('test-dataverse-token')
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => vi.unstubAllGlobals())

  const logged = () => JSON.stringify([...warn.mock.calls, ...vi.mocked(console.error).mock.calls])

  it('reports a missing Bot Transcript Viewer role as 403 with what to ask for, and leaks no Dataverse text', async () => {
    stubFetch(dataverseError(403, '0x80040220'))

    const response = await call()
    const body = await response.clone().json()
    const displayed = await parseApiErrorResponse(response, 'conversation transcripts')

    expect(response.status).toBe(403)
    expect(body).toMatchObject({ code: 'dataverse_role_required', requiredRole: 'Bot Transcript Viewer' })
    expect(body.error).toContain('Bot Transcript Viewer')
    expect(body.error).toMatch(/administrator/)
    // describeClientApiError drops server text of 300 characters or more and shows a generic message instead.
    expect(body.error.length).toBeLessThan(300)
    expect(displayed.message).toBe(body.error)
    expect(displayed.kind).toBe('forbidden')
    for (const secret of ['prvRead', 'Principal user', 'alex.viewer', '00000000-0000']) {
      expect(JSON.stringify(body)).not.toContain(secret)
      expect(logged()).not.toContain(secret)
    }
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('403 0x80040220'))
  })

  it('keeps the consent shape for a delegated-auth gap so sign-in recovery and the consent notice still work', async () => {
    mocks.token.mockRejectedValue(new DelegatedAuthRequiredError(
      'consent_required',
      'AADSTS65001: private token diagnostic, Trace ID 00000000-0000-0000-0000-000000000000',
      ['https://contoso-1.crm.dynamics.com/.default'],
      'An administrator must grant this portal the delegated Dataverse permission.',
    ))
    const fetchMock = stubFetch()

    const response = await call()
    const body = await response.json()

    expect(response.status).toBe(401)
    expect(body).toMatchObject({
      error: 'reauth_required', reason: 'consent_required', consentRequired: true,
      details: 'An administrator must grant this portal the delegated Dataverse permission.',
    })
    expect(JSON.stringify(body)).not.toContain('AADSTS65001')
    expect(logged()).not.toContain('private token diagnostic')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('asks for a new sign-in when Dataverse rejects the token', async () => {
    stubFetch(dataverseError(401, '0x80072560'))

    const response = await call()
    const body = await response.json()

    expect(response.status).toBe(401)
    expect(body.requiresAuth).toBe(true)
    expect(body.error).toMatch(/sign in again/i)
  })

  it('treats a missing table as an empty result, not an error, and does not store it', async () => {
    const fetchMock = stubFetch(dataverseError(404, '0x80060888'), dataverseError(404, '0x80060888'))

    const first = await call()
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ value: [], notApplicable: true })
    await call()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('answers any other failure with one generic message and never the upstream text', async () => {
    stubFetch(
      dataverseError(400, '0x80060888', 'Could not find a property named secret_column on conversationtranscript'),
      new TypeError('fetch failed: connect ECONNREFUSED 10.0.0.1:443'),
    )

    for (const name of ['400', 'TypeError']) {
      const response = await call()
      const body = await response.json()
      expect(response.status, name).toBe(502)
      expect(body).toEqual({
        error: 'Dataverse returned an error or did not respond, so conversation transcripts could not be read. Try again in a few minutes.',
        code: 'dataverse_unavailable',
      })
      expect(logged(), name).not.toMatch(/secret_column|ECONNREFUSED|10\.0\.0\.1/)
      expect(warn).toHaveBeenLastCalledWith(expect.stringContaining(`(${name}`))
    }
  })

  it('also answers 502 when no Dataverse token could be acquired', async () => {
    mocks.token.mockResolvedValue(null)
    const fetchMock = stubFetch()

    const response = await call()

    expect(response.status).toBe(502)
    expect((await response.json()).code).toBe('dataverse_unavailable')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not cache a failure, then caches the success per user', async () => {
    const rows = { value: [{ conversationtranscriptid: 'transcript-1', content: '{}' }] }
    const fetchMock = stubFetch(dataverseError(403, '0x80040220'), Response.json(rows), Response.json({ value: [] }))

    expect((await call()).status).toBe(403)
    // The next request reads Dataverse again instead of replaying the refusal.
    const retried = await call()
    expect(retried.status).toBe(200)
    expect(await retried.json()).toEqual({ ...rows, truncated: false })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // The success is now served from the cache.
    expect(await (await call()).json()).toEqual({ ...rows, truncated: false })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // Another user never sees it: the key is per user, so Dataverse is asked with that user's own token.
    mocks.verifyAuth.mockResolvedValue({ user: { id: 'user-b', email: 'user.b@example.test' } })
    expect(await (await call()).json()).toEqual({ value: [], truncated: false })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  describe('query validation', () => {
    beforeEach(() => mocks.token.mockClear())

    const callWith = (query: string) => GET(new NextRequest(
      `http://localhost/api/power-platform/dataverse/conversationtranscripts?instanceUrl=${encodeURIComponent(instanceUrl)}&${query}`,
    ))

    it.each([
      ['an $expand', '$expand=bot_conversationtranscript'],
      ['an unknown parameter', 'foo=bar'],
      ['a $select column outside the allow-list', '$select=conversationtranscriptid,secret_column'],
      ['a free-form $filter', `$filter=${encodeURIComponent("contains(content,'x')")}`],
      ['an $orderby on another column', '$orderby=name desc'],
      ['a non-numeric $top', '$top=abc'],
    ])('rejects %s before any Dataverse read', async (_name, query) => {
      const fetchMock = stubFetch()
      const response = await callWith(query)
      expect(response.status).toBe(400)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(mocks.token).not.toHaveBeenCalled()
    })

    it('rebuilds an accepted $filter and clamps $top, never forwarding the caller text', async () => {
      const fetchMock = stubFetch(Response.json({ value: [] }))
      const bot = '11111111-1111-4111-8111-111111111111'
      const filter = `_bot_conversationtranscriptid_value eq ${bot} and createdon ge 2026-11-01T00:00:00.000Z`
      const response = await callWith(`$filter=${encodeURIComponent(filter)}&$top=5000`)
      expect(response.status).toBe(200)
      const url = decodeURIComponent(String((fetchMock.mock.calls[0] as unknown[])[0]))
      expect(url).toContain('$top=100')
      expect(url).toContain('$count=true')
      expect(url).toContain(`_bot_conversationtranscriptid_value eq ${bot} and createdon ge 2026-11-01T00:00:00Z`)
    })

    it('marks a read with more rows than returned as truncated and drops the continuation link', async () => {
      stubFetch(Response.json({
        value: [{ conversationtranscriptid: 't1' }],
        '@odata.count': 3,
        '@odata.nextLink': 'https://elsewhere.example.test/next',
      }))
      const body = await (await callWith('$top=1')).json()
      expect(body).toEqual({ value: [{ conversationtranscriptid: 't1' }], '@odata.count': 3, truncated: true })
      expect(JSON.stringify(body)).not.toContain('elsewhere')
    })
  })
})
