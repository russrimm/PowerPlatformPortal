import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ purview: vi.fn(), arm: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/graphClient', () => ({
  getPurviewDataGovernanceTokenForUser: mocks.purview,
  getAzureTokenForUser: mocks.arm,
}))

import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import {
  PURVIEW_CONSENT_DETAIL,
  acquirePurviewToken,
  purviewRequest,
} from '@/lib/power-platform/purview/client.server'
import {
  extractErrorCode,
  noteForFailure,
  statusForFailure,
  worstStatus,
} from '@/lib/power-platform/purview/failure'
import { getSection } from '@/lib/power-platform/purview/registry'

const jsonResponse = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers })

beforeEach(() => {
  mocks.purview.mockReset()
  mocks.arm.mockReset()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => vi.unstubAllGlobals())

describe('Purview failure classification', () => {
  it('treats an upstream refusal as a section status, never as an expired portal session', () => {
    expect(statusForFailure({ kind: 'http', httpStatus: 401, errorCode: null })).toBe('no_access')
    expect(statusForFailure({ kind: 'http', httpStatus: 403, errorCode: 'Unauthorized' })).toBe('no_access')
    expect(statusForFailure({ kind: 'http', httpStatus: 404, errorCode: null })).toBe('not_provisioned')
    expect(statusForFailure({ kind: 'dns', httpStatus: null, errorCode: null })).toBe('not_provisioned')
    for (const status of [400, 429, 500, 503]) expect(statusForFailure({ kind: 'http', httpStatus: status, errorCode: null })).toBe('unavailable')
    for (const kind of ['timeout', 'network', 'redirect', 'too_large', 'bad_body'] as const) {
      expect(statusForFailure({ kind, httpStatus: null, errorCode: null })).toBe('unavailable')
    }
  })

  it('names the role a refused user needs and what is unavailable, without echoing upstream text', () => {
    const refused = noteForFailure(getSection('datasources'), { kind: 'http', httpStatus: 403, errorCode: 'Unauthorized' })
    expect(refused).toContain('Data Source Administrator')
    expect(noteForFailure(getSection('policies'), { kind: 'http', httpStatus: 403, errorCode: null })).toContain('Collection Admin')
    expect(noteForFailure(getSection('dataProducts'), { kind: 'http', httpStatus: 403, errorCode: null })).toContain('Global Catalog Reader')
    expect(noteForFailure(getSection('assets'), { kind: 'http', httpStatus: 403, errorCode: null })).toContain('Data Reader')
    expect(noteForFailure(getSection('domains'), { kind: 'http', httpStatus: 404, errorCode: null })).toContain('Unified Catalog')
    expect(noteForFailure(getSection('collections'), { kind: 'dns', httpStatus: null, errorCode: null })).toContain('could not find this account')
    expect(noteForFailure(getSection('workflows'), { kind: 'http', httpStatus: 429, errorCode: null })).toContain('throttling')
    expect(noteForFailure(getSection('workflows'), { kind: 'timeout', httpStatus: null, errorCode: null })).toContain('timed out')
  })

  it('reads only a short error code from the body shapes Purview uses', () => {
    expect(extractErrorCode({ error: { code: 'Unauthorized', message: 'Not authorized to access account' } })).toBe('Unauthorized')
    expect(extractErrorCode({ code: 'BadRequest', message: 'x' })).toBe('BadRequest')
    expect(extractErrorCode({ errorCode: 'Forbidden' })).toBe('Forbidden')
    expect(extractErrorCode({ error: { code: 'has spaces and a token eyJ...' } })).toBeNull()
    expect(extractErrorCode('text')).toBeNull()
    expect(extractErrorCode([])).toBeNull()
  })

  it('lets an access gap win over an outage when a section merges several calls', () => {
    expect(worstStatus(['available', 'unavailable', 'no_access'])).toBe('no_access')
    expect(worstStatus(['available', 'unavailable'])).toBe('unavailable')
    expect(worstStatus(['empty', 'available'])).toBe('available')
    expect(worstStatus(['empty'])).toBe('empty')
  })
})

describe('Purview consent', () => {
  it('adds a short, vetted detail to a missing grant that has none', async () => {
    mocks.purview.mockRejectedValue(new DelegatedAuthRequiredError('consent_required', 'AADSTS65001 raw text', ['https://purview.azure.net/.default']))
    const error = await acquirePurviewToken().then(() => null, (caught: unknown) => caught as DelegatedAuthRequiredError)
    expect(error).toBeInstanceOf(DelegatedAuthRequiredError)
    expect(error?.consentRequired).toBe(true)
    expect(error?.clientDetail).toBe(PURVIEW_CONSENT_DETAIL)
    expect(PURVIEW_CONSENT_DETAIL.length).toBeLessThan(300)
    expect(PURVIEW_CONSENT_DETAIL).not.toContain('AADSTS')
  })

  it('passes other delegated failures through unchanged', async () => {
    const original = new DelegatedAuthRequiredError('no_session', 'No user tokens')
    mocks.purview.mockRejectedValue(original)
    await expect(acquirePurviewToken()).rejects.toBe(original)
  })
})

describe('Purview requests', () => {
  const token = 'tok-secret-value'

  it('sends the user token only to an allowed Purview host and refuses anything else', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { value: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const ok = await purviewRequest(token, 'demo-account.purview.azure.com', '/scan/datasources?api-version=2023-09-01', { label: 'test' })
    expect(ok).toMatchObject({ ok: true, status: 200 })
    expect(fetchMock.mock.calls[0][0]).toBe('https://demo-account.purview.azure.com/scan/datasources?api-version=2023-09-01')
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'GET', redirect: 'manual', cache: 'no-store' })

    for (const [host, path] of [['evil.test', '/x'], ['demo-account.purview.azure.com.evil.test', '/x'], ['demo-account.purview.azure.com', '//evil.test'], ['demo-account.purview.azure.com', 'relative']]) {
      await expect(purviewRequest(token, host, path, { label: 'test' })).rejects.toThrow('outside the Purview endpoints')
    }
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reports a refusal with only its status and short code, and never logs the body or token', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(403, { error: { code: 'Unauthorized', message: 'secret tenant detail' } })))
    const result = await purviewRequest(token, 'api.purview-service.microsoft.com', '/datagovernance/catalog/terms?api-version=x', { label: 'catalog:terms' })
    expect(result).toEqual({ ok: false, kind: 'http', httpStatus: 403, errorCode: 'Unauthorized' })
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls)
    expect(logged).toContain('HTTP 403')
    expect(logged).not.toContain('secret tenant detail')
    expect(logged).not.toContain(token)
  })

  it('classifies a body Purview sends without a content type, a redirect, an unreadable success, and an unknown host', async () => {
    const text = JSON.stringify({ error: { code: 'Unauthorized' } })
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(new TextEncoder().encode(text), { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: 'https://evil.test' } }))
      .mockResolvedValueOnce(jsonResponse(200, 'not json'))
      .mockRejectedValueOnce(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }))
      .mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    const call = () => purviewRequest(token, 'demo-account.purview.azure.com', '/x', { label: 'test' })
    expect(await call()).toMatchObject({ ok: false, kind: 'http', httpStatus: 403, errorCode: 'Unauthorized' })
    expect(await call()).toMatchObject({ ok: false, kind: 'redirect' })
    expect(await call()).toMatchObject({ ok: false, kind: 'bad_body' })
    expect(await call()).toMatchObject({ ok: false, kind: 'dns' })
    expect(await call()).toMatchObject({ ok: false, kind: 'timeout' })
  })

  it('sends a documented read-only query as a JSON POST', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { value: [] }))
    vi.stubGlobal('fetch', fetchMock)
    await purviewRequest(token, 'api.purview-service.microsoft.com', '/datamap/api/search/query?api-version=2023-09-01', { label: 'search', method: 'POST', body: { keywords: '*' } })
    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"keywords":"*"}')
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
  })
})
