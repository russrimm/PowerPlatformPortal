import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  tokens: vi.fn(), flowToken: vi.fn(), environments: vi.fn(), readCached: vi.fn(), writeCached: vi.fn(), fetch: vi.fn(),
  forceSignout: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/authClient', () => ({ forceSignout: mocks.forceSignout }))
vi.mock('@/lib/getServerToken', () => ({ getServerTokens: mocks.tokens }))
vi.mock('@/lib/ppToken', () => ({ getPowerAutomateDelegatedToken: mocks.flowToken }))
vi.mock('@/lib/cache', () => ({
  scopeCacheKey: (prefix: string, _session: unknown, params: Record<string, string> = {}) => `${prefix}|${Object.values(params).join('|')}`,
  readCachedValue: mocks.readCached,
  writeCachedValue: mocks.writeCached,
}))
vi.mock('@/lib/power-platform/environment-telemetry/service.server', () => ({
  loadEnvironments: mocks.environments,
  TelemetryRequestError: class TelemetryRequestError extends Error {
    constructor(readonly status: 404 | 409, message: string) { super(message) }
  },
}))

import { buildDataTableCsv } from '@/lib/table/dataTableCsv'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { buildFlowNames, resolveFlowNames } from '@/lib/power-platform/environment-telemetry/flow-names.server'
import { flowIdFromOperation, flowIdsToResolve, shortId } from '@/lib/power-platform/environment-telemetry/flows'
import { parseFailingOperations } from '@/lib/power-platform/environment-telemetry/parsers'
import { CONSENT_DETAIL } from '@/lib/power-platform/environment-telemetry/consent.server'
import { MAX_FLOW_NAME_LOOKUPS, type FailingOperationRow, type FlowNameEntry } from '@/lib/power-platform/environment-telemetry/types'
import { DataTable } from '@/components/ui/data-table'
import { buildFailingColumns, NO_FLOW_NAMES, unresolvedFlowReason, type FlowNameView } from '@/app/power-platform/environment-telemetry/failingColumns'
import { requestFlowNames } from '@/app/power-platform/environment-telemetry/useFlowNames'

const ENV = 'aaaaaaaa-0000-4000-8000-000000000001'
const flowId = (n: number) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const flowBody = (name: string) => ({ name: 'x', properties: { displayName: name, definition: { large: 'payload' } } })
const urls = () => mocks.fetch.mock.calls.map(([url]) => String(url))

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset())
  vi.stubGlobal('fetch', mocks.fetch)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  mocks.tokens.mockResolvedValue({ accessToken: 'user-access', idToken: 'user-id', refreshToken: 'user-refresh' })
  mocks.flowToken.mockResolvedValue('flow-token-secret')
  mocks.readCached.mockResolvedValue(undefined)
  mocks.writeCached.mockResolvedValue(true)
  mocks.environments.mockResolvedValue([{ environmentId: ENV, displayName: 'Env' }])
})

describe('flow ID helpers', () => {
  it('only treats a GUID operation key as a flow ID, and shortens it for display', () => {
    expect(flowIdFromOperation(` ${flowId(1).toUpperCase()} `)).toBe(flowId(1))
    expect(flowIdFromOperation('Process invoices')).toBeNull()
    expect(flowIdFromOperation('(unknown flow)')).toBeNull()
    expect(shortId(flowId(1))).toBe('bbbbbbbb…')
    expect(shortId('abc')).toBe('abc')
  })

  it('marks flow rows with their ID and leaves other providers alone', () => {
    const rows = parseFailingOperations([
      { provider: 'cloudFlow', operation: flowId(1).toUpperCase(), operations: 10, failed: 4 },
      { provider: 'cloudFlow', operation: 'Display name fallback', operations: 5, failed: 1 },
      { provider: 'dataverse', operation: flowId(2), operations: 5, failed: 1 },
    ])
    expect(rows.map((row) => row.flowId)).toEqual([flowId(1), null, null])
  })

  it('picks the IDs to resolve in table order, without duplicates, and reports the ones past the limit', () => {
    const row = (provider: FailingOperationRow['provider'], id: string | null): FailingOperationRow => ({
      provider, operation: id ?? 'x', flowId: id, operations: 1, failed: 1, failureRatePct: 100, topResultCode: null, firstFailed: null, lastFailed: null,
    })
    const rows = [row('cloudFlow', flowId(1)), row('dataverse', null), row('cloudFlow', flowId(1)), row('cloudFlow', flowId(2)), row('cloudFlow', flowId(3)), row('copilotStudio', null)]
    const { ids, overLimit } = flowIdsToResolve(rows, 2)
    expect(ids).toEqual([flowId(1), flowId(2)])
    expect([...overLimit]).toEqual([flowId(3)])
  })
})

describe('flow name lookup', () => {
  it('keeps every client-facing consent message under the 300 characters the browser accepts', () => {
    for (const [key, text] of Object.entries(CONSENT_DETAIL)) expect(text.length, key).toBeLessThan(300)
  })

  it('reads the display name with the signed-in user token from the admin endpoint, and masks e-mail addresses in it', async () => {
    mocks.fetch.mockResolvedValue(json(flowBody('Notify jane@contoso.com on failure')))
    const payload = await resolveFlowNames(null, ENV, [flowId(1)])

    expect(payload).toMatchObject({ status: 'ok', note: null, confidence: 'undocumented', environmentId: ENV })
    expect(payload.entries).toEqual([{ flowId: flowId(1), name: 'Notify [email] on failure', status: 'ok' }])
    expect(urls()).toEqual([`https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/scopes/admin/environments/${ENV}/flows/${flowId(1)}?api-version=2016-11-01`])
    expect(mocks.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer flow-token-secret')
    expect(mocks.fetch.mock.calls[0][1].method).toBe('GET')
    expect(mocks.flowToken).toHaveBeenCalledWith({ userAccessToken: 'user-access', userIdToken: 'user-id', refreshToken: 'user-refresh' })
    expect(mocks.writeCached).toHaveBeenCalledTimes(1)
    expect(mocks.writeCached.mock.calls[0][2]).toBe(300)
  })

  it('falls back to the flows the user owns or shares when the admin endpoint refuses, and stops trying the admin endpoint', async () => {
    mocks.fetch.mockImplementation(async (url: string) => {
      if (url.includes('/scopes/admin/')) return json({ error: { code: 'Forbidden', message: 'tenant-specific detail' } }, 403)
      const id = decodeURIComponent(url).match(/name eq '([^']+)'/)![1]
      return json({ value: id === flowId(1) ? [{ name: id, properties: { displayName: 'Mine' } }] : [] })
    })
    const payload = await resolveFlowNames(null, ENV, [flowId(1), flowId(2)], { concurrency: 1 })

    expect(payload.entries).toEqual([
      { flowId: flowId(1), name: 'Mine', status: 'ok' },
      // A non-administrator cannot tell a deleted flow from one it cannot see, so this is never "not found".
      { flowId: flowId(2), name: null, status: 'no_access' },
    ])
    expect(urls().filter((url) => url.includes('/scopes/admin/'))).toHaveLength(1)
    const userCalls = urls().filter((url) => !url.includes('/scopes/admin/'))
    expect(userCalls).toHaveLength(2)
    expect(decodeURIComponent(userCalls[0])).toContain(`/environments/${ENV}/flows?api-version=2016-11-01&$filter=name eq '${flowId(1)}'`)
  })

  it('classifies every failure instead of swallowing it, and caches only answers that stay true', async () => {
    const outcomes: Record<string, Response | Error> = {
      [flowId(1)]: json({ error: { code: 'FlowNotFound', message: 'x' } }, 404),
      [flowId(2)]: json({}, 429),
      [flowId(3)]: json({}, 500),
      [flowId(4)]: Object.assign(new Error('aborted'), { name: 'TimeoutError' }),
      [flowId(5)]: json({}, 401),
      [flowId(6)]: json({ properties: {} }),
      [flowId(7)]: new TypeError('fetch failed'),
    }
    mocks.fetch.mockImplementation(async (url: string) => {
      const outcome = outcomes[Object.keys(outcomes).find((id) => url.includes(id))!]
      if (outcome instanceof Error) throw outcome
      return outcome.clone()
    })
    const payload = await resolveFlowNames(null, ENV, Object.keys(outcomes))

    expect(Object.fromEntries(payload.entries.map((entry) => [entry.flowId, entry.status]))).toEqual({
      [flowId(1)]: 'not_found', [flowId(2)]: 'throttled', [flowId(3)]: 'unavailable', [flowId(4)]: 'timeout',
      [flowId(5)]: 'rejected', [flowId(6)]: 'unavailable', [flowId(7)]: 'unavailable',
    })
    expect(payload.entries.every((entry) => entry.name === null)).toBe(true)
    expect(payload.note).toContain('HTTP 401')
    // Only the not-found answer is definitive; a throttle, outage, or timeout is retried next time.
    expect(mocks.writeCached).toHaveBeenCalledTimes(1)
    expect(mocks.writeCached.mock.calls[0][1]).toEqual({ name: null, status: 'not_found' })
  })

  it('reports a Power Automate 403 on the user endpoint as no access', async () => {
    mocks.fetch.mockImplementation(async () => json({ error: { code: 'Forbidden' } }, 403))
    const payload = await resolveFlowNames(null, ENV, [flowId(1)])
    expect(payload.entries[0]).toEqual({ flowId: flowId(1), name: null, status: 'no_access' })
    expect(mocks.writeCached).toHaveBeenCalledTimes(1)
  })

  it('answers a consent gap as consent_required with vetted text, without calling Power Automate', async () => {
    mocks.flowToken.mockRejectedValue(new DelegatedAuthRequiredError('consent_required', 'AADSTS65001 trace 1234'))
    const payload = await resolveFlowNames(null, ENV, [flowId(1), flowId(2)])

    expect(payload.status).toBe('consent_required')
    expect(payload.note).toBe(CONSENT_DETAIL.flows)
    expect(payload.note!.length).toBeLessThan(300)
    expect(payload.note).toContain('Flows.Read.All')
    expect(JSON.stringify(payload)).not.toContain('AADSTS')
    expect(payload.entries.map((entry) => entry.status)).toEqual(['consent_required', 'consent_required'])
    expect(mocks.fetch).not.toHaveBeenCalled()
    expect(mocks.writeCached).not.toHaveBeenCalled()
  })

  it('keeps a vetted consent detail the token helper already supplied', async () => {
    const detail = 'Admin consent required for the Microsoft Flow Service API. Grant Flows.Read.All.'
    mocks.flowToken.mockRejectedValue(new DelegatedAuthRequiredError('consent_required', 'raw', undefined, detail))
    expect((await resolveFlowNames(null, ENV, [flowId(1)])).note).toBe(detail)
  })

  it('lets a missing or expired sign-in through so the page recovers the session, and degrades on other token failures', async () => {
    mocks.flowToken.mockRejectedValueOnce(new DelegatedAuthRequiredError('token_expired'))
    await expect(resolveFlowNames(null, ENV, [flowId(1)])).rejects.toMatchObject({ reason: 'token_expired' })

    mocks.tokens.mockResolvedValueOnce({ accessToken: null, idToken: null, refreshToken: null })
    await expect(resolveFlowNames(null, ENV, [flowId(1)])).rejects.toMatchObject({ reason: 'no_user_token' })

    mocks.flowToken.mockRejectedValueOnce(new Error('Unable to get Power Automate delegated token'))
    const payload = await resolveFlowNames(null, ENV, [flowId(1)])
    expect(payload).toMatchObject({ status: 'unavailable', entries: [{ status: 'unavailable' }] })
    expect(payload.note).not.toContain('Unable to get')
  })

  it('is bounded: deduplicates, drops non-GUIDs, caps the batch, limits concurrency, and honors the time budget', async () => {
    let inFlight = 0
    let peak = 0
    mocks.fetch.mockImplementation(async () => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight -= 1
      return json(flowBody('Flow'))
    })
    const many = Array.from({ length: MAX_FLOW_NAME_LOOKUPS + 10 }, (_, index) => flowId(index + 1))
    const payload = await resolveFlowNames(null, ENV, [...many, flowId(1).toUpperCase(), 'not-a-guid'])
    expect(payload.entries).toHaveLength(MAX_FLOW_NAME_LOOKUPS)
    expect(mocks.fetch).toHaveBeenCalledTimes(MAX_FLOW_NAME_LOOKUPS)
    expect(peak).toBeLessThanOrEqual(4)

    mocks.fetch.mockClear()
    const expired = await resolveFlowNames(null, ENV, [flowId(90), flowId(91)], { budgetMs: 0 })
    expect(expired.entries.map((entry) => entry.status)).toEqual(['timeout', 'timeout'])
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('serves cached answers without a token or a request, and caches per user, environment, and flow', async () => {
    mocks.readCached.mockImplementation(async (key: string) =>
      key.endsWith(flowId(1)) ? { name: 'Cached flow', status: 'ok' } : undefined)
    mocks.fetch.mockResolvedValue(json(flowBody('Fresh flow')))

    const allCached = await resolveFlowNames(null, ENV, [flowId(1)])
    expect(allCached.entries).toEqual([{ flowId: flowId(1), name: 'Cached flow', status: 'ok' }])
    expect(mocks.flowToken).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()

    const mixed = await resolveFlowNames(null, ENV, [flowId(1), flowId(2)])
    expect(mixed.entries.map((entry) => entry.name)).toEqual(['Cached flow', 'Fresh flow'])
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
    expect(String(mocks.writeCached.mock.calls[0][0])).toContain(flowId(2))
  })

  it('logs only status and short error codes, never tokens, response bodies, or flow names', async () => {
    mocks.fetch.mockImplementation(async () => json({ error: { code: 'Forbidden', message: 'body-secret Contoso payroll' } }, 403))
    await resolveFlowNames(null, ENV, [flowId(1)])
    mocks.fetch.mockResolvedValue(json({ error: { code: 'InternalError', message: 'body-secret' } }, 500))
    await resolveFlowNames(null, ENV, [flowId(2)])

    const logged = [...vi.mocked(console.warn).mock.calls, ...vi.mocked(console.error).mock.calls].flat().map(String).join('\n')
    expect(logged).toContain('status=403 code=Forbidden')
    expect(logged).toContain('status=500 code=InternalError')
    for (const secret of ['flow-token-secret', 'user-access', 'body-secret', 'Contoso payroll']) expect(logged).not.toContain(secret)
  })

  it('refuses an environment the user cannot list', async () => {
    await expect(buildFlowNames(null, { environmentId: flowId(9), flowIds: [flowId(1)] })).rejects.toMatchObject({ status: 404 })
    expect(mocks.fetch).not.toHaveBeenCalled()
    mocks.fetch.mockResolvedValue(json(flowBody('Flow')))
    const payload = await buildFlowNames(null, { environmentId: ENV.toUpperCase(), flowIds: [flowId(1)] })
    expect(payload.entries[0].name).toBe('Flow')
    expect(payload.environmentId).toBe(ENV)
  })
})

describe('failing operations table', () => {
  const row = (overrides: Partial<FailingOperationRow>): FailingOperationRow => ({
    provider: 'cloudFlow', operation: flowId(1), flowId: flowId(1), operations: 50, failed: 25, failureRatePct: 50,
    topResultCode: '400', firstFailed: null, lastFailed: null, ...overrides,
  })
  const entry = (status: FlowNameEntry['status'], name: string | null = null): FlowNameEntry => ({ flowId: flowId(1), name, status })
  const view = (overrides: Partial<FlowNameView> = {}): FlowNameView => ({ ...NO_FLOW_NAMES, ...overrides })

  it('shows a resolved name with its shortened ID, and exports both the name and the full ID', () => {
    const resolved = view({ names: new Map([[flowId(1), entry('ok', 'Invoice approval')]]) })
    const rows = [row({}), row({ provider: 'dataverse', operation: 'GET /api/data/v9.0/accounts', flowId: null })]
    const columns = buildFailingColumns(resolved)
    const markup = renderToStaticMarkup(createElement(DataTable<FailingOperationRow>, {
      caption: 'Top failing operations', columns, rows, getRowKey: (r) => `${r.provider}|${r.operation}`,
    }))
    expect(markup).toContain('Invoice approval')
    expect(markup).toContain('bbbbbbbb…')
    expect(markup).toContain('Flow ID')
    expect(markup).toContain('GET /api/data/v9.0/accounts')

    const csv = buildDataTableCsv(rows, columns.map((column) => ({ header: String(column.header), value: (r: FailingOperationRow, index: number) => column.exportValue ? column.exportValue(r, index) : column.sortValue?.(r) })))
    const [header, flowLine, apiLine] = csv.split('\r\n')
    // Every CSV cell is quoted, and none of these values contains a quote or comma.
    const cells = (line: string) => line.slice(1, -1).split('","').slice(0, 3)
    expect(cells(header)).toEqual(['Source', 'Operation', 'Flow ID'])
    expect(cells(flowLine)).toEqual(['Cloud flows', 'Invoice approval', flowId(1)])
    expect(cells(apiLine)).toEqual(['Dataverse API', 'GET /api/data/v9.0/accounts', ''])
  })

  it('keeps the ID as the operation, and says why, when the name is not available', () => {
    const statuses = ['no_access', 'not_found', 'consent_required', 'timeout', 'throttled', 'rejected', 'unavailable'] as const
    for (const status of statuses) {
      const reason = unresolvedFlowReason(row({}), view({ names: new Map([[flowId(1), entry(status)]]) }))
      expect(reason, status).toBeTruthy()
    }
    expect(unresolvedFlowReason(row({}), view({ names: new Map([[flowId(1), entry('not_found')]]) }))).toContain('deleted')
    expect(unresolvedFlowReason(row({}), view({ loading: true }))).toContain('Looking up')
    expect(unresolvedFlowReason(row({}), view({ overLimit: new Set([flowId(1)]) }))).toContain('limit')
    expect(unresolvedFlowReason(row({}), view({ failed: true }))).toBe('Lookup failed')
    expect(unresolvedFlowReason(row({ provider: 'dataverse', flowId: null }), view({ failed: true }))).toBeNull()

    const columns = buildFailingColumns(view({ names: new Map([[flowId(1), entry('no_access')]]) }))
    const operation = columns.find((column) => column.key === 'operation')!
    expect(operation.exportValue!(row({}), 0)).toBe(flowId(1))
    const markup = renderToStaticMarkup(createElement(DataTable<FailingOperationRow>, {
      caption: 'Top failing operations', columns, rows: [row({})], getRowKey: (r) => r.operation,
    }))
    expect(markup).toContain(flowId(1))
    expect(markup).toContain('Not available to you')
  })
})

describe('flow name request', () => {
  const request = { environmentId: ENV, flowIds: [flowId(1)] }

  it('posts only the environment and flow IDs and returns the payload note', async () => {
    mocks.fetch.mockResolvedValue(json({ entries: [], note: 'Some flow names could not be read right now. Try again shortly.' }))
    const result = await requestFlowNames(request, new AbortController().signal)
    expect(result.note).toContain('Try again shortly')
    expect(result.payload).not.toBeNull()
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual(request)
  })

  it('turns request failures into a note, and recovers the session only for a genuine expiry', async () => {
    mocks.forceSignout.mockResolvedValue(undefined)
    mocks.fetch.mockResolvedValueOnce(json({ error: 'reauth_required', consentRequired: true, details: 'Grant Flows.Read.All.' }, 401))
    expect((await requestFlowNames(request, new AbortController().signal)).note).toBe('Grant Flows.Read.All.')
    expect(mocks.forceSignout).not.toHaveBeenCalled()

    mocks.fetch.mockResolvedValueOnce(json({ error: 'Unauthorized' }, 401))
    expect((await requestFlowNames(request, new AbortController().signal)).payload).toBeNull()
    expect(mocks.forceSignout).toHaveBeenCalledTimes(1)

    mocks.fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const failed = await requestFlowNames(request, new AbortController().signal)
    expect(failed.payload).toBeNull()
    expect(failed.note).toBeTruthy()
  })
})
