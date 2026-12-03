import { describe, expect, it, vi } from 'vitest'

import { runSetupVerification } from '@/lib/setupVerification/runner'
import {
  DEFAULT_MAX_BYTES, ReadOnlyViolation, assertReadOnlyRequest, createReadOnlyHttp, isReadOnlyQueryBody,
  type ReadOnlyRequest,
} from '@/lib/setupVerification/readOnlyHttp'
import { SENTINEL, defaultResponses, makeDeps } from '../support/setupVerificationFixtures'

const QUERY = { TableName: 'PowerPlatformResources', Clauses: [{ $type: 'project', FieldList: ['name'] }, { $type: 'take', TakeCount: 1 }] }
const ENV_ID = 'Default-11111111-2222-4333-8444-555555555555'

const allowed: Array<[string, Pick<ReadOnlyRequest, 'method' | 'url' | 'body'>]> = [
  ['Graph /me', { method: 'GET', url: 'https://graph.microsoft.com/v1.0/me?$select=id' }],
  ['BAP environments', { method: 'GET', url: 'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=2021-04-01&$expand=properties.linkedEnvironmentMetadata' }],
  ['Resource Query', { method: 'POST', url: 'https://api.powerplatform.com/resourcequery/resources/query?api-version=2024-10-01', body: QUERY }],
  ['Flow list', { method: 'GET', url: `https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/${ENV_ID}/flows?api-version=2016-11-01&$top=1` }],
  ['ARM subscriptions', { method: 'GET', url: 'https://management.azure.com/subscriptions?api-version=2020-01-01' }],
  ['Dataverse WhoAmI', { method: 'GET', url: 'https://sentinelorg.crm4.dynamics.com/api/data/v9.2/WhoAmI' }],
]

describe('the read-only allowlist', () => {
  it.each(allowed)('allows %s', (_name, request) => {
    expect(() => assertReadOnlyRequest(request)).not.toThrow()
  })

  it.each(['PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'get'])('refuses %s even on an allowed URL', method => {
    for (const [, request] of allowed) {
      expect(() => assertReadOnlyRequest({ ...request, method: method as 'GET' }), `${method} ${request.url}`).toThrow(ReadOnlyViolation)
    }
  })

  it('allows POST only for the Resource Query', () => {
    for (const [name, request] of allowed.filter(([name]) => name !== 'Resource Query')) {
      expect(() => assertReadOnlyRequest({ ...request, method: 'POST', body: QUERY }), name).toThrow(ReadOnlyViolation)
    }
    expect(() => assertReadOnlyRequest({ method: 'POST', url: allowed[2][1].url })).toThrow(ReadOnlyViolation)
  })

  it('refuses the Copilot credit report endpoints, which submit, poll and download', () => {
    for (const url of [
      'https://api.powerplatform.com/copilotstudio/licensing/reports/FeatureDetailsPerResource?api-version=2024-10-01',
      'https://api.powerplatform.com/copilotstudio/licensing/reports/BillingDetailsPerEnvironment/operations/abc?api-version=2024-10-01',
      'https://api.powerplatform.com/copilotstudio/licensing/reports/FeatureDetailsPerResource/files/x.csv.gz?api-version=2024-10-01',
    ]) {
      expect(() => assertReadOnlyRequest({ method: 'POST', url, body: { startDate: '2026-01-01', endDate: '2026-01-02' } })).toThrow(ReadOnlyViolation)
      expect(() => assertReadOnlyRequest({ method: 'GET', url })).toThrow(ReadOnlyViolation)
    }
  })

  it.each([
    'https://graph.microsoft.com/v1.0/me/messages?$select=id',
    'https://graph.microsoft.com/v1.0/me?$select=id,mail',
    'https://graph.microsoft.com/beta/me?$select=id',
    'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/abc?api-version=2021-04-01',
    'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=2021-04-01&$expand=properties.capacity',
    'https://management.azure.com/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups?api-version=2020-01-01',
    'https://management.azure.com/subscriptions?api-version=2020-01-01&$top=1000',
    `https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/${ENV_ID}/flows/abc?api-version=2016-11-01&$top=1`,
    `https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/${ENV_ID}/flows?api-version=2016-11-01`,
    'https://sentinelorg.crm.dynamics.com/api/data/v9.2/accounts',
    'https://sentinelorg.crm.dynamics.com/api/data/v9.2/WhoAmI?$select=x',
  ])('refuses a path or query that is not on the list: %s', url => {
    expect(() => assertReadOnlyRequest({ method: 'GET', url })).toThrow(ReadOnlyViolation)
  })

  it.each([
    'http://graph.microsoft.com/v1.0/me?$select=id',
    'https://user:pw@graph.microsoft.com/v1.0/me?$select=id',
    'https://graph.microsoft.com:8443/v1.0/me?$select=id',
    'https://graph.microsoft.com/v1.0/me?$select=id#frag',
    'https://graph.microsoft.com.evil.example/v1.0/me?$select=id',
    'https://evil.example/graph.microsoft.com/v1.0/me?$select=id',
    'https://sentinelorg.crm.dynamics.com.evil.example/api/data/v9.2/WhoAmI',
    'https://evil.example/.crm.dynamics.com/api/data/v9.2/WhoAmI',
    'https://sentinelorg.dynamics.com/api/data/v9.2/WhoAmI',
    'not a url',
  ])('refuses a host or scheme that is not on the list: %s', url => {
    expect(() => assertReadOnlyRequest({ method: 'GET', url })).toThrow(ReadOnlyViolation)
  })

  it('refuses a GET with a body', () => {
    expect(() => assertReadOnlyRequest({ method: 'GET', url: allowed[0][1].url, body: {} })).toThrow(ReadOnlyViolation)
  })

  it('accepts a Resource Query body only when it can project and take a few rows', () => {
    expect(isReadOnlyQueryBody(QUERY)).toBe(true)
    expect(isReadOnlyQueryBody({ ...QUERY, TableName: 'Other' })).toBe(false)
    expect(isReadOnlyQueryBody({ ...QUERY, Clauses: [] })).toBe(false)
    expect(isReadOnlyQueryBody({ ...QUERY, Clauses: [{ $type: 'join' }] })).toBe(false)
    expect(isReadOnlyQueryBody({ ...QUERY, Clauses: [{ $type: 'summarize' }] })).toBe(false)
    expect(isReadOnlyQueryBody({ ...QUERY, Clauses: [{ $type: 'take', TakeCount: 500 }] })).toBe(false)
    expect(isReadOnlyQueryBody({ ...QUERY, Clauses: [{ $type: 'take', TakeCount: 0 }] })).toBe(false)
    expect(isReadOnlyQueryBody({ ...QUERY, Clauses: Array.from({ length: 4 }, () => ({ $type: 'take', TakeCount: 1 })) })).toBe(false)
    expect(isReadOnlyQueryBody({ ...QUERY, Clauses: [{ $type: 'project', FieldList: ['x'.repeat(3000)] }] })).toBe(false)
    expect(isReadOnlyQueryBody(null)).toBe(false)
  })
})

function response(body: string, init: ResponseInit = { status: 200 }) {
  return new Response(body, { headers: { 'content-type': 'application/json' }, ...init })
}

describe('the real read-only client', () => {
  const signal = new AbortController().signal

  it('sends a bearer token with no redirects and no caching, and refuses before any request for a bad call', async () => {
    const fetchImpl = vi.fn(async () => response('{}'))
    const http = createReadOnlyHttp(fetchImpl as unknown as typeof fetch)
    await http({ method: 'GET', url: allowed[0][1].url, token: 'tok' }, signal)
    const [, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit]
    expect(init.redirect).toBe('error')
    expect(init.cache).toBe('no-store')
    expect(init.method).toBe('GET')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')

    await expect(http({ method: 'POST', url: 'https://api.powerplatform.com/copilotstudio/licensing/reports/FeatureDetailsPerResource?api-version=2024-10-01', token: 't', body: {} }, signal))
      .rejects.toBeInstanceOf(ReadOnlyViolation)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('discards the body unless it is asked for, and never reads an error body', async () => {
    const cancel = vi.fn(async () => undefined)
    const fake = { status: 200, ok: true, body: { cancel } } as unknown as Response
    const http = createReadOnlyHttp((async () => fake) as unknown as typeof fetch)
    expect(await http({ method: 'GET', url: allowed[0][1].url, token: 't' }, signal)).toMatchObject({ status: 200, json: null })
    expect(cancel).toHaveBeenCalled()

    const errorText = vi.spyOn(Response.prototype, 'text')
    const failing = createReadOnlyHttp((async () => response(SENTINEL.rawError, { status: 403 })) as unknown as typeof fetch)
    expect(await failing({ method: 'GET', url: allowed[0][1].url, token: 't', readBody: true }, signal))
      .toEqual({ status: 403, json: null, truncated: false, invalid: false })
    expect(errorText).not.toHaveBeenCalled()
  })

  it('parses a small JSON body, and flags a large or unreadable one instead of returning it', async () => {
    const make = (text: string) => createReadOnlyHttp((async () => response(text)) as unknown as typeof fetch)
    const request: ReadOnlyRequest = { method: 'GET', url: allowed[0][1].url, token: 't', readBody: true, maxBytes: 64 }
    expect(await make('{"value":[1]}')({ ...request }, signal)).toMatchObject({ json: { value: [1] }, truncated: false, invalid: false })
    expect(await make('x'.repeat(200))({ ...request }, signal)).toEqual({ status: 200, json: null, truncated: true, invalid: false })
    expect(await make('not json')({ ...request }, signal)).toMatchObject({ json: null, invalid: true })
    expect(DEFAULT_MAX_BYTES).toBeLessThanOrEqual(1024 * 1024)
  })
})

describe('a whole run against fixtures', () => {
  it('sends only GET requests, plus the one read-only Resource Query POST', async () => {
    const requests: Array<{ method: string; url: URL; body: string | undefined; headers: Record<string, string> }> = []
    const answers = defaultResponses()
    const fakeFetch = (async (input: URL, init: RequestInit) => {
      requests.push({ method: String(init.method), url: input, body: init.body as string | undefined, headers: init.headers as Record<string, string> })
      const key = input.hostname.endsWith('.dynamics.com') ? 'GET dataverse' : `${init.method} ${input.hostname}`
      const answer = answers[key]
      return answer.json === undefined ? new Response(null, { status: answer.status }) : response(JSON.stringify(answer.json), { status: answer.status })
    }) as unknown as typeof fetch

    const fixture = makeDeps()
    fixture.deps.http = createReadOnlyHttp(fakeFetch)
    const report = await runSetupVerification(fixture.deps)

    expect(report.summary.overall).toBe('passed')
    expect(requests.length).toBeGreaterThanOrEqual(6)
    const mutating = requests.filter(request => request.method !== 'GET')
    expect(mutating.map(request => `${request.method} ${request.url.hostname}${request.url.pathname}`))
      .toEqual(['POST api.powerplatform.com/resourcequery/resources/query'])
    expect(JSON.parse(mutating[0].body as string)).toEqual(QUERY)
    for (const request of requests) {
      expect(request.url.protocol).toBe('https:')
      expect(request.headers.Authorization).toMatch(/^Bearer /)
    }
    // No request body for any GET, and no credit report endpoint.
    expect(requests.filter(request => request.method === 'GET').every(request => request.body === undefined)).toBe(true)
    expect(requests.some(request => request.url.pathname.includes('licensing'))).toBe(false)
  })

  it('never sends a request that is not on the allowlist, whatever the fixtures answer', async () => {
    const fetchImpl = vi.fn(async () => response('{"value":[]}', { status: 500 }))
    const fixture = makeDeps()
    fixture.deps.http = createReadOnlyHttp(fetchImpl as unknown as typeof fetch)
    await runSetupVerification(fixture.deps)
    for (const [input, init] of fetchImpl.mock.calls as unknown as Array<[URL, RequestInit]>) {
      expect(() => assertReadOnlyRequest({ method: init.method as 'GET', url: input.href, body: init.body ? JSON.parse(init.body as string) : undefined })).not.toThrow()
    }
  })
})
