import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  tenant: vi.fn(), ppToken: vi.fn(), environments: vi.fn(), envInfo: vi.fn(), pvaToken: vi.fn(), components: vi.fn(),
  readCached: vi.fn(), writeCached: vi.fn(), fetch: vi.fn(), forceSignout: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/authClient', () => ({ forceSignout: mocks.forceSignout }))
vi.mock('@/lib/accountTenant', () => ({ requireAccountTenantId: mocks.tenant }))
vi.mock('@/lib/graphClient', () => ({
  getPowerPlatformTokenForUser: mocks.ppToken, getAzureTokenForUser: vi.fn(), getBapTokenForUser: vi.fn(),
}))
vi.mock('@/lib/getServerToken', () => ({ getServerTokens: vi.fn() }))
vi.mock('@/lib/ppToken', () => ({ getPvaDelegatedToken: vi.fn() }))
vi.mock('@/lib/api-auth', () => ({ verifyAuth: vi.fn() }))
vi.mock('@/lib/fetchWithTimeout', () => ({ fetchWithTimeout: vi.fn() }))
vi.mock('@/lib/cache', () => ({
  scopeCacheKey: (prefix: string, _session: unknown, params: Record<string, string> = {}) => `${prefix}|${Object.values(params).join('|')}`,
  readCachedValue: mocks.readCached,
  writeCachedValue: mocks.writeCached,
  cache10min: <T,>(_key: string, load: () => Promise<T>) => load(),
}))
vi.mock('@/lib/copilotStudioAppInsights', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/copilotStudioAppInsights')>()),
  getCopilotStudioEnvInfo: mocks.envInfo,
  getCopilotStudioPvaToken: mocks.pvaToken,
}))
vi.mock('@/lib/power-platform/environment-telemetry/service.server', () => ({
  loadEnvironments: mocks.environments,
  TelemetryRequestError: class TelemetryRequestError extends Error {
    constructor(readonly status: 404 | 409, message: string) { super(message) }
  },
}))
vi.mock('@/lib/power-platform/environment-telemetry/sources.server', () => ({
  resolveComponentsByKeys: mocks.components,
  TelemetrySourceError: class TelemetrySourceError extends Error {
    constructor(readonly kind: 'forbidden' | 'unavailable', message: string) { super(message) }
  },
}))

import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { buildAgentConnections } from '@/lib/power-platform/environment-telemetry/agent-connections.server'
import { assembleAgentRows, type AgentSettingResult } from '@/lib/power-platform/environment-telemetry/agent-connections'
import { CONSENT_DETAIL } from '@/lib/power-platform/environment-telemetry/consent.server'
import { TelemetrySourceError, type ComponentKeyMatch } from '@/lib/power-platform/environment-telemetry/sources.server'
import { MAX_AGENT_SETTING_READS, type AgentConnectionsPayload } from '@/lib/power-platform/environment-telemetry/types'
import { AgentConnectionsTable, AgentSourceNotes } from '@/app/power-platform/environment-telemetry/AgentConnections'

const TENANT = '11111111-1111-4111-8111-111111111111'
const ENV = 'aaaaaaaa-0000-4000-8000-000000000001'
const SUB = '33333333-3333-4333-8333-333333333333'
const IKEY = ['11111111-aaaa-4bbb-8ccc-000000000001', '11111111-aaaa-4bbb-8ccc-000000000002', '11111111-aaaa-4bbb-8ccc-000000000003']
const APPID = ['22222222-aaaa-4bbb-8ccc-000000000001', '22222222-aaaa-4bbb-8ccc-000000000002', '22222222-aaaa-4bbb-8ccc-000000000003']
const agentId = (n: number) => `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`
const component = (name: string) => `/subscriptions/${SUB}/resourceGroups/rg-demo/providers/microsoft.insights/components/${name}`
const connectionString = (n: number, withAppId = true) =>
  `InstrumentationKey=${IKEY[n].toUpperCase()};IngestionEndpoint=https://eastus-8.in.applicationinsights.azure.com/;LiveEndpoint=https://eastus.livediagnostics.monitor.azure.com/${withAppId ? `;ApplicationId=${APPID[n].toUpperCase()}` : ''}`
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const match = (n: number, name: string): ComponentKeyMatch => ({ resourceId: component(name), name, instrumentationKey: IKEY[n], applicationId: APPID[n] })

type Settings = Record<string, Response | Error | (() => Response)>

/** Routes the inventory POST and each agent's setting GET. */
function route(agents: Array<{ id: string; name: string; tenantId?: string }>, settings: Settings, inventory?: () => Response) {
  mocks.fetch.mockImplementation(async (url: string) => {
    if (url.includes('resourcequery')) {
      return inventory
        ? inventory()
        : json({ data: agents.map((agent) => ({ tenantId: agent.tenantId ?? TENANT, agentId: agent.id, agentName: agent.name })) })
    }
    const entry = settings[Object.keys(settings).find((id) => url.includes(id))!]
    if (entry instanceof Error) throw entry
    return typeof entry === 'function' ? entry() : entry.clone()
  })
}

const logs = () => [...vi.mocked(console.warn).mock.calls, ...vi.mocked(console.error).mock.calls, ...vi.mocked(console.log).mock.calls].flat().map(String).join('\n')

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset())
  vi.stubGlobal('fetch', mocks.fetch)
  for (const method of ['warn', 'error', 'log'] as const) vi.spyOn(console, method).mockImplementation(() => undefined)
  mocks.tenant.mockResolvedValue(TENANT)
  mocks.ppToken.mockResolvedValue('pp-token-secret')
  mocks.pvaToken.mockResolvedValue('pva-token-secret')
  mocks.envInfo.mockResolvedValue({ tenantId: TENANT, pvaHost: 'region.gateway.example.com' })
  mocks.environments.mockResolvedValue([{ environmentId: ENV, displayName: 'Production' }])
  mocks.readCached.mockResolvedValue(undefined)
  mocks.writeCached.mockResolvedValue(true)
  mocks.components.mockResolvedValue([])
})

describe('assembling agent rows', () => {
  const read = (agent: number, readValue: AgentSettingResult['read']): AgentSettingResult => ({ agentId: agentId(agent), agentName: `Agent ${agent}`, read: readValue })

  it('matches by instrumentation key first, then by application ID, and reports what it cannot match', () => {
    const rows = assembleAgentRows([
      read(1, { kind: 'connection', instrumentationKey: IKEY[0], applicationId: APPID[1] }),
      read(2, { kind: 'connection', instrumentationKey: null, applicationId: APPID[1] }),
      read(3, { kind: 'connection', instrumentationKey: IKEY[2], applicationId: null }),
      read(4, { kind: 'connection', instrumentationKey: null, applicationId: null }),
      read(5, { kind: 'not_set' }),
    ], [match(0, 'appi-one'), match(1, 'appi-two')])

    expect(rows.map((row) => [row.status, row.component?.name ?? null])).toEqual([
      ['connected', 'appi-one'], ['connected', 'appi-two'], ['unresolved', null], ['unresolved', null], ['not_set', null],
    ])
    expect(rows[2].note).toContain('cannot see through Azure Resource Graph')
    expect(rows[3].note).toContain('no recognizable instrumentation key')
  })

  it('says the lookup failed, rather than "no match", when Resource Graph could not be read', () => {
    const [row] = assembleAgentRows([read(1, { kind: 'connection', instrumentationKey: IKEY[0], applicationId: null })], null)
    expect(row).toMatchObject({ status: 'unresolved', component: null })
    expect(row.note).toContain('lookup did not complete')
  })

  it('keeps every unread status distinct and explained', () => {
    const rows = assembleAgentRows(
      (['no_access', 'not_found', 'unavailable', 'not_read'] as const).map((status, index) => read(index, { kind: 'failed', status })),
      [],
    )
    expect(rows.map((row) => row.status)).toEqual(['no_access', 'not_found', 'unavailable', 'not_read'])
    expect(rows.every((row) => row.note && row.component === null)).toBe(true)
  })
})

describe('agent connection discovery', () => {
  const agents = [
    { id: agentId(1), name: 'Billing agent' },
    { id: agentId(2), name: 'HR agent' },
    { id: agentId(3), name: 'Unconfigured agent' },
  ]
  const happySettings = (): Settings => ({
    [agentId(1)]: json({ appInsightsConnectionString: connectionString(0), includeSensitiveInformation: true }),
    [agentId(2)]: json({ appInsightsConnectionString: connectionString(1) }),
    [agentId(3)]: json({ appInsightsConnectionString: '   ' }),
  })

  it('maps agents to the components they report to, labels each source, and never returns or logs the connection string or key', async () => {
    route(agents, happySettings())
    mocks.components.mockResolvedValue([match(0, 'appi-billing')])
    const payload = await buildAgentConnections(null, { environmentId: ENV })

    expect(payload.agents.map((row) => [row.agentName, row.status, row.component?.name ?? null])).toEqual([
      ['Billing agent', 'connected', 'appi-billing'],
      ['HR agent', 'unresolved', null],
      ['Unconfigured agent', 'not_set', null],
    ])
    expect(payload.agents[0].component).toEqual({ resourceId: component('appi-billing'), name: 'appi-billing' })
    expect(payload.sources.agents).toMatchObject({ status: 'ok', confidence: 'documented' })
    expect(payload.sources.settings).toMatchObject({ status: 'ok', confidence: 'undocumented' })
    expect(payload.sources.settings.note).toContain('undocumented')
    expect(payload.sources.components).toMatchObject({ status: 'ok', confidence: 'documented' })
    expect(payload).toMatchObject({ environment: { environmentId: ENV, displayName: 'Production' }, truncated: false })

    const everything = JSON.stringify(payload) + logs()
    for (const secret of [...IKEY, ...APPID, 'InstrumentationKey', 'IngestionEndpoint', 'ApplicationId', 'pva-token-secret', 'pp-token-secret']) {
      expect(everything.toLowerCase(), secret).not.toContain(secret.toLowerCase())
    }
    // Keys reach Resource Graph (via the helper) already lower-cased and de-duplicated.
    expect(mocks.components).toHaveBeenCalledWith({ instrumentationKeys: [IKEY[0], IKEY[1]], applicationIds: [APPID[0], APPID[1]] })
  })

  it('queries the inventory for one tenant and environment, and each agent with the Copilot Studio token', async () => {
    route(agents, happySettings())
    await buildAgentConnections(null, { environmentId: ENV.toUpperCase() })

    const inventory = mocks.fetch.mock.calls.find(([url]) => String(url).includes('resourcequery'))!
    expect(inventory[1]).toMatchObject({ method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer pp-token-secret' }) })
    const query = JSON.parse(inventory[1].body)
    expect(query.Options.Top).toBe(MAX_AGENT_SETTING_READS + 1)
    expect(JSON.stringify(query.Clauses)).toContain(TENANT)
    expect(JSON.stringify(query.Clauses)).toContain(ENV)
    expect(JSON.stringify(query.Clauses)).toContain('microsoft.copilotstudio/agents')

    const reads = mocks.fetch.mock.calls.filter(([url]) => String(url).includes('applicationinsightsconfiguration'))
    expect(reads).toHaveLength(3)
    expect(String(reads[0][0])).toBe(`https://region.gateway.example.com/api/botmanagement/2022-01-15/environments/${ENV}/bots/${agentId(1)}/applicationinsightsconfiguration`)
    expect(reads[0][1]).toMatchObject({ method: 'GET', headers: { Authorization: 'Bearer pva-token-secret', 'x-cci-tenantid': TENANT, Accept: 'application/json' } })
    expect(mocks.fetch.mock.calls.every(([, init]) => init.redirect === 'error')).toBe(true)
  })

  it('caches a complete answer for the user, serves it without re-reading, and bypasses it on refresh', async () => {
    route(agents, happySettings())
    mocks.components.mockResolvedValue([match(0, 'appi-billing'), match(1, 'appi-hr')])
    const payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(mocks.writeCached).toHaveBeenCalledTimes(1)
    expect(mocks.writeCached.mock.calls[0][2]).toBe(300)
    expect(JSON.stringify(mocks.writeCached.mock.calls[0][1])).not.toContain(IKEY[0])

    mocks.fetch.mockClear()
    mocks.readCached.mockResolvedValue(payload)
    expect(await buildAgentConnections(null, { environmentId: ENV })).toBe(payload)
    expect(mocks.fetch).not.toHaveBeenCalled()
    await buildAgentConnections(null, { environmentId: ENV, refresh: true })
    expect(mocks.fetch).toHaveBeenCalled()
  })

  it('classifies a refused, missing, or failing setting per agent, and does not cache the partial answer', async () => {
    route(agents, {
      [agentId(1)]: json({ error: { code: 'Forbidden', message: 'detail with connection string' } }, 403),
      [agentId(2)]: json({}, 404),
      [agentId(3)]: json({}, 500),
    })
    const payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(payload.agents.map((row) => row.status)).toEqual(['no_access', 'not_found', 'unavailable'])
    expect(payload.agents.every((row) => row.note)).toBe(true)
    expect(mocks.components).not.toHaveBeenCalled()
    expect(mocks.writeCached).not.toHaveBeenCalled()
    expect(logs()).toContain('status=403 code=Forbidden')
    expect(logs()).not.toContain('detail with connection string')
  })

  it('treats a timed-out, malformed, oversized, or error-bearing setting as unavailable, never as "no setting"', async () => {
    route(agents, {
      [agentId(1)]: Object.assign(new Error('aborted'), { name: 'TimeoutError' }),
      [agentId(2)]: new Response('not json', { status: 200 }),
      [agentId(3)]: new Response(JSON.stringify({ appInsightsConnectionString: 'x'.repeat(300 * 1024) }), { status: 200 }),
    })
    let payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(payload.agents.map((row) => row.status)).toEqual(['unavailable', 'unavailable', 'unavailable'])

    route(agents, {
      [agentId(1)]: json({ errors: 'The configuration could not be read.', appInsightsConnectionString: '' }),
      [agentId(2)]: json({ appInsightsConnectionString: '', errors: '' }),
      [agentId(3)]: json({ appInsightsConnectionString: '', errors: ['unexpected shape'] }),
    })
    payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(payload.agents.map((row) => row.status)).toEqual(['unavailable', 'not_set', 'unavailable'])
    expect(logs()).toContain('status=200 code=config_errors')
    expect(logs()).not.toContain('could not be read.')
    expect(mocks.writeCached).not.toHaveBeenCalled()
  })

  it('does not cache a rejected token (401) as "no access to the setting"', async () => {
    route(agents, {
      [agentId(1)]: json({}, 401),
      [agentId(2)]: json({}, 403),
      [agentId(3)]: json({ appInsightsConnectionString: '' }),
    })
    const payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(payload.agents.map((row) => row.status)).toEqual(['unavailable', 'no_access', 'not_set'])
    expect(mocks.writeCached).not.toHaveBeenCalled()
  })

  it('reads at most the cap, with bounded concurrency, and says the list was cut off', async () => {
    let inFlight = 0
    let peak = 0
    const many = Array.from({ length: MAX_AGENT_SETTING_READS + 1 }, (_, index) => ({ id: agentId(index + 1), name: `Agent ${String(index + 1).padStart(2, '0')}` }))
    mocks.fetch.mockImplementation(async (url: string) => {
      if (url.includes('resourcequery')) return json({ data: many.map((agent) => ({ tenantId: TENANT, agentId: agent.id, agentName: agent.name })) })
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 3))
      inFlight -= 1
      return json({ appInsightsConnectionString: '' })
    })
    const payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(payload.agents).toHaveLength(MAX_AGENT_SETTING_READS)
    expect(payload).toMatchObject({ truncated: true, agentsFound: MAX_AGENT_SETTING_READS + 1 })
    expect(mocks.fetch.mock.calls.filter(([url]) => String(url).includes('applicationinsightsconfiguration'))).toHaveLength(MAX_AGENT_SETTING_READS)
    expect(peak).toBeLessThanOrEqual(4)
  })

  it('reports agents it ran out of time for as not read, and does not cache that', async () => {
    route(agents, happySettings())
    const payload = await buildAgentConnections(null, { environmentId: ENV }, { budgetMs: 0 })
    expect(payload.agents.map((row) => row.status)).toEqual(['not_read', 'not_read', 'not_read'])
    expect(mocks.fetch.mock.calls.filter(([url]) => String(url).includes('applicationinsightsconfiguration'))).toHaveLength(0)
    expect(mocks.writeCached).not.toHaveBeenCalled()
  })

  it('degrades honestly when the agent list cannot be read, and never reads settings then', async () => {
    mocks.ppToken.mockRejectedValueOnce(new DelegatedAuthRequiredError('consent_required', 'AADSTS65001 raw'))
    let payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(payload.sources.agents).toMatchObject({ status: 'consent_required', note: CONSENT_DETAIL.powerPlatformApi })
    expect(payload.sources.agents.note.length).toBeLessThan(300)
    expect(payload.agents).toEqual([])
    expect(payload.sources.settings.status).toBe('unavailable')

    const cases: Array<[Response, string]> = [
      [json({}, 403), 'no_access'],
      [json({ error: 'AADSTS65001: not consented' }, 401), 'consent_required'],
      [json({ error: 'AADSTS50076: mfa' }, 401), 'unavailable'],
      [json({}, 500), 'unavailable'],
      [json({ data: [{ tenantId: '99999999-9999-4999-8999-999999999999', agentId: agentId(1), agentName: 'Other tenant' }] }), 'unavailable'],
    ]
    for (const [response, status] of cases) {
      route(agents, {}, () => response.clone())
      payload = await buildAgentConnections(null, { environmentId: ENV })
      expect(payload.sources.agents.status, String(response.status)).toBe(status)
      expect(payload.agents).toEqual([])
    }
    expect(mocks.fetch.mock.calls.some(([url]) => String(url).includes('applicationinsightsconfiguration'))).toBe(false)
    expect(mocks.writeCached).not.toHaveBeenCalled()
    expect(logs()).not.toContain('AADSTS65001: not consented')
  })

  it('lets a missing or expired sign-in through so the page recovers the session', async () => {
    mocks.ppToken.mockRejectedValueOnce(new DelegatedAuthRequiredError('token_expired'))
    await expect(buildAgentConnections(null, { environmentId: ENV })).rejects.toMatchObject({ reason: 'token_expired' })
    route(agents, happySettings())
    mocks.pvaToken.mockRejectedValueOnce(new DelegatedAuthRequiredError('no_session'))
    await expect(buildAgentConnections(null, { environmentId: ENV })).rejects.toMatchObject({ reason: 'no_session' })
  })

  it('explains a Copilot Studio endpoint, consent, or token problem instead of showing empty agents', async () => {
    route(agents, happySettings())
    mocks.envInfo.mockRejectedValueOnce(new Error('BAP environment lookup failed (403). The service principal may need the Power Platform Administrator role.'))
    let payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(payload.sources.settings.status).toBe('no_access')
    expect(payload.sources.settings.note).not.toContain('service principal')
    expect(payload.agents.map((row) => row.status)).toEqual(['not_read', 'not_read', 'not_read'])

    mocks.envInfo.mockResolvedValueOnce({ tenantId: TENANT, pvaHost: 'not a host/with path' })
    payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(payload.sources.settings.status).toBe('unavailable')

    mocks.pvaToken.mockRejectedValueOnce(new DelegatedAuthRequiredError('consent_required', 'AADSTS65001 raw'))
    payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(payload.sources.settings).toMatchObject({ status: 'consent_required', note: CONSENT_DETAIL.pva, confidence: 'undocumented' })
    expect(payload.sources.settings.note.length).toBeLessThan(300)

    mocks.pvaToken.mockRejectedValueOnce(new Error('Unable to get PVA delegated token. Errors: AADSTS50076 trace'))
    payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(payload.sources.settings.status).toBe('unavailable')
    expect(JSON.stringify(payload)).not.toContain('AADSTS')

    expect(mocks.fetch.mock.calls.some(([url]) => String(url).includes('applicationinsightsconfiguration'))).toBe(false)
  })

  it('keeps the settings it read and says so when Resource Graph cannot match them', async () => {
    route(agents, happySettings())
    mocks.components.mockRejectedValueOnce(new TelemetrySourceError('forbidden', 'Azure Resource Graph did not accept this account. Reader access to a subscription is required.'))
    let payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(payload.sources.components).toMatchObject({ status: 'no_access', confidence: 'documented' })
    expect(payload.agents.map((row) => row.status)).toEqual(['unresolved', 'unresolved', 'not_set'])
    expect(payload.agents[0].note).toContain('lookup did not complete')

    mocks.components.mockRejectedValueOnce(new DelegatedAuthRequiredError('consent_required', 'raw', undefined, CONSENT_DETAIL.arm))
    payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(payload.sources.components).toMatchObject({ status: 'consent_required', note: CONSENT_DETAIL.arm })

    mocks.components.mockRejectedValueOnce(new Error('boom'))
    payload = await buildAgentConnections(null, { environmentId: ENV })
    expect(payload.sources.components.status).toBe('unavailable')
    expect(mocks.writeCached).not.toHaveBeenCalled()
  })

  it('refuses an environment the user cannot list', async () => {
    await expect(buildAgentConnections(null, { environmentId: agentId(9) })).rejects.toMatchObject({ status: 404 })
    expect(mocks.fetch).not.toHaveBeenCalled()
  })
})

describe('agent connections table', () => {
  const payload: AgentConnectionsPayload = {
    generatedAt: '2026-12-02T10:00:00Z',
    environment: { environmentId: ENV, displayName: 'Production' },
    agentsFound: 3,
    truncated: false,
    agents: [
      { agentId: agentId(1), agentName: 'Billing agent', status: 'connected', note: null, component: { resourceId: component('appi-billing'), name: 'appi-billing' } },
      { agentId: agentId(2), agentName: 'HR agent', status: 'unresolved', note: 'Reports to an Application Insights resource you cannot see through Azure Resource Graph.', component: null },
      { agentId: agentId(3), agentName: 'Quiet agent', status: 'not_set', note: 'This agent has no Application Insights connection of its own.', component: null },
    ],
    sources: {
      agents: { status: 'ok', confidence: 'documented', note: 'Agents come from the Power Platform inventory.' },
      settings: { status: 'consent_required', confidence: 'undocumented', note: CONSENT_DETAIL.pva },
      components: { status: 'ok', confidence: 'documented', note: 'Settings are matched to resources you can read through Azure Resource Graph.' },
    },
  }

  it('shows each agent, its resource name, status, and a way to query a connected resource', () => {
    const markup = renderToStaticMarkup(createElement(AgentConnectionsTable, { payload, chosenId: null, onChoose: () => undefined }))
    for (const text of ['Billing agent', 'HR agent', 'Quiet agent', 'appi-billing', 'Reports to a resource you can read', 'Resource not identified', 'No agent-level setting', 'Query appi-billing', 'Undocumented API']) {
      expect(markup, text).toContain(text)
    }
    expect(markup).toContain('cccccccc…')
    expect(markup).not.toContain('Query appi-hr')
  })

  it('marks the resource already being queried instead of offering it again', () => {
    const markup = renderToStaticMarkup(createElement(AgentConnectionsTable, { payload, chosenId: component('appi-billing'), onChoose: () => undefined }))
    expect(markup).toContain('Querying this resource')
    expect(markup).not.toContain('Query appi-billing')
  })

  it('names the confidence and state of every source, so a degraded source is never implied', () => {
    const markup = renderToStaticMarkup(createElement(AgentSourceNotes, { sources: payload.sources }))
    for (const text of ['Agent list', 'Agent setting', 'Resource match', 'Documented API', 'Undocumented API', 'Needs administrator consent', 'Power Virtual Agents']) {
      expect(markup, text).toContain(text)
    }
  })
})
