import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/clientCsrf', () => ({ getClientCsrfToken: async () => 'csrf-fixture' }))

import {
  asCreateStarted, asValidateResponse, followModernAgentImport, nextPollDelayMs, type FollowCallbacks,
} from '@/lib/copilot-studio/modern-agent-client'

// FIXTURES: the browser's fetch is mocked; no network is used.
const operation = {
  instanceUrl: 'https://fabrikamlabs.crm.dynamics.com', environmentId: '00000000-0000-0000-0000-000000000001',
  asyncOperationId: '33333333-3333-4333-8333-333333333333', importJobId: '55555555-5555-4555-8555-555555555555', schemaName: 'fbk_SupportHelper',
}
const agent = { botId: '44444444-4444-4444-8444-444444444444', schemaName: 'fbk_SupportHelper', studioUrl: 'https://copilotstudio.microsoft.com/x', readerPolicyApplied: true, published: false }

const fetchMock = vi.fn()
const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers })
const callbacks = (): FollowCallbacks & { events: unknown[] } => {
  const events: unknown[] = []
  return {
    events,
    onRunning: progress => events.push(['running', progress]),
    onSucceeded: value => events.push(['succeeded', value.botId]),
    onFailed: message => events.push(['failed', message]),
    onProblem: result => events.push(['problem', result.status]),
    onStalled: () => events.push(['stalled']),
  }
}
const waits: number[] = []
const options = { sleep: async (ms: number) => { waits.push(ms) } }

beforeEach(() => {
  fetchMock.mockReset()
  waits.length = 0
  vi.stubGlobal('fetch', fetchMock)
})

describe('nextPollDelayMs', () => {
  it('stays between 3 and 30 seconds and honors a longer provider hint', () => {
    expect(nextPollDelayMs(null, 0)).toBe(5000)
    expect(nextPollDelayMs(1, 0)).toBe(5000)
    expect(nextPollDelayMs(19, 0)).toBe(19_000)
    expect(nextPollDelayMs(9999, 0)).toBe(30_000)
    expect(nextPollDelayMs(null, 3)).toBe(7000)
    expect(nextPollDelayMs(null, 500)).toBe(30_000)
  })
})

describe('followModernAgentImport', () => {
  it('polls until the agent is confirmed, waiting between polls', async () => {
    fetchMock
      .mockResolvedValueOnce(reply({ state: 'running', retryAfterSeconds: 5, progress: 10 }))
      .mockResolvedValueOnce(reply({ state: 'running', retryAfterSeconds: 12, progress: 80 }))
      .mockResolvedValueOnce(reply({ state: 'succeeded', agent }))
    const events = callbacks()
    await followModernAgentImport(operation, events, new AbortController().signal, options)
    expect(events.events).toEqual([['running', null], ['running', 10], ['running', 80], ['succeeded', agent.botId]])
    expect(waits).toEqual([5000, 12_000])
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/power-platform/copilot-studio/modern-agent/status')
    expect(init.headers['x-csrf-token']).toBe('csrf-fixture')
    expect(JSON.parse(init.body)).toEqual({ operation })
  })

  it('only ever calls the status route, so following can never submit another import', async () => {
    fetchMock.mockResolvedValue(reply({ state: 'failed', reason: 'import_failed', message: 'Dataverse reported that the import failed.' }))
    await followModernAgentImport(operation, callbacks(), new AbortController().signal, options)
    expect(fetchMock.mock.calls.every(([url]) => String(url).endsWith('/modern-agent/status'))).toBe(true)
  })

  it('stops with a message after the time limit instead of polling forever', async () => {
    fetchMock.mockImplementation(async () => reply({ state: 'running', retryAfterSeconds: 5, progress: null }))
    let clock = 0
    const events = callbacks()
    await followModernAgentImport(operation, events, new AbortController().signal, { sleep: async ms => { clock += ms }, now: () => clock, giveUpMs: 60_000 })
    expect(events.events.at(-1)).toEqual(['stalled'])
    expect(fetchMock.mock.calls.length).toBeLessThan(20)
  })

  it('rides out brief throttling and outages, then tells the person', async () => {
    fetchMock
      .mockResolvedValueOnce(reply({ code: 'throttled' }, 429, { 'Retry-After': '14' }))
      .mockRejectedValueOnce(new TypeError('network'))
      .mockResolvedValueOnce(reply({ state: 'succeeded', agent }))
    const first = callbacks()
    await followModernAgentImport(operation, first, new AbortController().signal, options)
    expect(first.events).toEqual([['running', null], ['succeeded', agent.botId]])
    expect(waits[0]).toBe(14_000)

    fetchMock.mockReset()
    fetchMock.mockImplementation(async () => reply({ code: 'unavailable' }, 502))
    const second = callbacks()
    await followModernAgentImport(operation, second, new AbortController().signal, { ...options, maxTransient: 2 })
    expect(second.events).toEqual([['running', null], ['problem', 502]])
  })

  it.each([401, 403, 422])('reports a %s immediately and does not retry', async status => {
    fetchMock.mockResolvedValue(reply({ error: 'x' }, status))
    const events = callbacks()
    await followModernAgentImport(operation, events, new AbortController().signal, options)
    expect(events.events).toEqual([['running', null], ['problem', status]])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('never reports success for a response that is not a recognized state', async () => {
    fetchMock.mockResolvedValue(reply({ ok: true }))
    const events = callbacks()
    await followModernAgentImport(operation, events, new AbortController().signal, options)
    expect(events.events).toEqual([['running', null], ['problem', 502]])
  })

  it('stops when aborted, for example when the page is left', async () => {
    const controller = new AbortController()
    controller.abort()
    const events = callbacks()
    await followModernAgentImport(operation, events, controller.signal, options)
    expect(events.events).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('response guards', () => {
  it('accepts only complete check and create responses', () => {
    expect(asValidateResponse({ ok: true, fingerprint: 'a'.repeat(64), checks: [], defaultPublisherPrefix: null })).not.toBeNull()
    expect(asValidateResponse({ ok: true })).toBeNull()
    expect(asCreateStarted({ state: 'running', operation, retryAfterSeconds: 5 })).not.toBeNull()
    expect(asCreateStarted({ state: 'running', operation: { ...operation, instanceUrl: 'https://attacker.example' } })).toBeNull()
  })
})
