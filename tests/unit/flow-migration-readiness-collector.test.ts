import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  tokens: vi.fn(),
  dataverseToken: vi.fn(),
  ppToken: vi.fn(),
  policies: vi.fn(),
  configurations: vi.fn(),
  acp: vi.fn(),
  certified: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/diagnosticsStore', () => ({ recordCall: vi.fn() }))
vi.mock('@/lib/graphClient', () => ({
  getDataverseTokenForUser: mocks.dataverseToken,
  getPowerPlatformTokenForUser: mocks.ppToken,
}))
vi.mock('@/lib/power-platform/dlp-impact-sources', () => ({
  getResourceTokens: mocks.tokens,
  fetchDlpPolicies: mocks.policies,
  fetchConnectorConfigurations: mocks.configurations,
  fetchAcpForEnvironment: mocks.acp,
  fetchCertifiedConnectorKeys: mocks.certified,
}))

import {
  collectSourceFlows,
  collectTargetDlp,
  FlowReadError,
  parseFlowConnectors,
  type ReadinessEnvironment,
} from '@/lib/power-platform/flow-migration-readiness.server'

const source: ReadinessEnvironment = {
  id: 'Default-00000000-1111-4111-8111-111111111111',
  displayName: 'Default',
  instanceUrl: 'https://org1.crm.dynamics.com',
}
const target: ReadinessEnvironment = {
  id: '33333333-3333-4333-8333-333333333333',
  displayName: 'Production',
  instanceUrl: 'https://org2.crm.dynamics.com',
}
const FLOW = 'https://api.flow.microsoft.com'
const envPath = `/providers/Microsoft.ProcessSimple/scopes/admin/environments/${encodeURIComponent(source.id)}/`

const fetchMock = vi.fn<typeof fetch>()

function listFlow(name: string, displayName: string, extra: Record<string, unknown> = {}) {
  return { name, properties: { displayName, state: 'Started', creator: { userPrincipalName: 'owner@example.test' }, ...extra } }
}

function detail(name: string, properties: Record<string, unknown>) {
  return { name, properties: { displayName: name, state: 'Started', ...properties } }
}

/** Routes the Flow admin and Dataverse reads. Anything that is not a GET fails the test. */
function route(handlers: {
  all: () => Response
  nonSolution: () => Response
  detail: (id: string) => Response
  components?: () => Response
  solutions?: () => Response
}) {
  fetchMock.mockImplementation(async (input, init) => {
    expect((init?.method ?? 'GET').toUpperCase()).toBe('GET')
    const url = new URL(String(input))
    if (url.origin === FLOW && url.pathname === `${envPath}v2/flows`) {
      return url.searchParams.get('exclude') === 'excludeSolutionCloudFlows' ? handlers.nonSolution() : handlers.all()
    }
    if (url.origin === FLOW && url.pathname.startsWith(`${envPath}flows/`)) {
      return handlers.detail(decodeURIComponent(url.pathname.slice(`${envPath}flows/`.length)))
    }
    if (url.pathname.endsWith('/solutioncomponents')) return handlers.components?.() ?? Response.json({ value: [] })
    if (url.pathname.endsWith('/solutions')) return handlers.solutions?.() ?? Response.json({ value: [] })
    throw new Error(`Unexpected request ${url.pathname}`)
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  mocks.tokens.mockResolvedValue({ powerApps: 'fixture-token' })
  mocks.dataverseToken.mockResolvedValue('fixture-dataverse-token')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('collectSourceFlows', () => {
  it('follows paging, classifies solution awareness, and reads connectors, tiers, triggers, and solutions', async () => {
    route({
      all: () =>
        Response.json({
          value: [listFlow('flow-a', 'Alpha'), listFlow('flow-b', 'Bravo')],
          nextLink: `${FLOW}${envPath}v2/flows?api-version=2016-11-01&$skiptoken=page2`,
        }),
      nonSolution: () => Response.json({ value: [listFlow('flow-a', 'Alpha')] }),
      detail: (id) =>
        Response.json(
          id === 'flow-a'
            ? detail(id, {
                isManaged: false,
                connectionReferences: {
                  shared_sql: { id: '/providers/Microsoft.PowerApps/apis/shared_sql', displayName: 'SQL Server', tier: 'Premium' },
                  second: { id: '/providers/Microsoft.PowerApps/apis/shared_sql', tier: 'Standard' },
                },
                definitionSummary: {
                  triggers: [{ type: 'Request', kind: 'Http' }],
                  operations: [{ type: 'Workflow' }],
                },
              })
            : id === 'flow-c'
              ? detail(id, { category: 6, connectionReferences: {} })
              : detail(id, { isManaged: true, category: 5, connectionReferences: {}, definitionSummary: { triggers: [{ type: 'Recurrence' }], operations: [] } })
        ),
      components: () => Response.json({ value: [{ objectid: 'FLOW-B', _solutionid_value: 'sol-1' }] }),
      solutions: () => Response.json({ value: [{ solutionid: 'sol-1', uniquename: 'Staging', friendlyname: 'Staging', ismanaged: true }] }),
    })
    // The second page returns the remaining flows.
    const original = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      const url = new URL(String(input))
      if (url.searchParams.get('$skiptoken') === 'page2') return Response.json({ value: [listFlow('flow-c', 'Charlie', { category: 6 })] })
      return original(input, init)
    })

    const result = await collectSourceFlows(source, undefined)
    expect(result.list).toEqual({ complete: true, count: 3 })
    expect(result.nonSolutionList.complete).toBe(true)
    expect(result.solutions).toBe('complete')
    const byId = Object.fromEntries(result.flows.map((flow) => [flow.id, flow]))
    expect(byId['flow-a']).toMatchObject({ solutionAware: false, solutions: null, owner: 'owner@example.test' })
    // The higher tier wins when a connector appears twice.
    expect(byId['flow-a'].connectors).toEqual([{ id: '/providers/Microsoft.PowerApps/apis/shared_sql', displayName: 'SQL Server', tier: 'Premium' }])
    expect(byId['flow-a'].triggers?.[0]).toMatchObject({ category: 'http' })
    expect(byId['flow-a'].childFlows).toEqual({ state: 'detected', count: 1 })
    expect(byId['flow-b']).toMatchObject({
      solutionAware: true,
      isManaged: true,
      connectors: [],
      solutions: [{ uniqueName: 'Staging', displayName: 'Staging', isManaged: true }],
    })
    expect(byId['flow-b'].childFlows.state).toBe('none-detected')
    expect(byId['flow-c'].kind).toBe('desktop')
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
  })

  it('reports an incomplete list and unknown solution status when a continuation link leaves the host', async () => {
    route({
      all: () => Response.json({ value: [listFlow('flow-a', 'Alpha')], nextLink: 'https://evil.example.test/steal?token=1' }),
      nonSolution: () => Response.json({ value: [], nextLink: 'https://evil.example.test/steal' }),
      detail: (id) => Response.json(detail(id, { connectionReferences: {} })),
    })
    const result = await collectSourceFlows(source, undefined)
    expect(result.list.complete).toBe(false)
    expect(result.nonSolutionList.complete).toBe(false)
    expect(result.flows[0].solutionAware).toBeNull()
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('evil.example.test'))).toBe(false)
  })

  it('keeps a flow whose detail was denied or missing as Unknown data instead of dropping it', async () => {
    route({
      all: () => Response.json({ value: [listFlow('flow-a', 'Alpha'), listFlow('flow-b', 'Bravo'), listFlow('flow-c', 'Charlie')] }),
      nonSolution: () => Response.json({ value: [] }),
      detail: (id) =>
        id === 'flow-a'
          ? new Response('{"error":"secret upstream body"}', { status: 403 })
          : id === 'flow-b'
            ? new Response('', { status: 404 })
            : Response.json(detail(id, { connectionReferences: {} })),
    })
    const result = await collectSourceFlows(source, undefined)
    const byId = Object.fromEntries(result.flows.map((flow) => [flow.id, flow]))
    expect(byId['flow-a']).toMatchObject({ connectors: null, detailFailure: 'denied', childFlows: { state: 'unknown' } })
    expect(byId['flow-b']).toMatchObject({ connectors: null, detailFailure: 'unavailable' })
    expect(byId['flow-c'].connectors).toEqual([])
    expect(result.detail).toEqual({ requested: 3, failed: 2, throttled: 0, skipped: 0 })
    expect(JSON.stringify(result)).not.toContain('secret upstream body')
  })

  it('treats missing connection references as unknown, not as no connectors', () => {
    expect(parseFlowConnectors(undefined)).toBeNull()
    expect(parseFlowConnectors({})).toEqual([])
    expect(parseFlowConnectors([{ api: { id: '/apis/shared_x', tier: 'premium' } }])).toEqual([
      { id: '/apis/shared_x', displayName: undefined, tier: 'Premium' },
    ])
  })

  it('honors Retry-After, then surfaces a throttled list as a 429 error with the hint', async () => {
    vi.useFakeTimers()
    route({
      all: () => new Response('', { status: 429, headers: { 'Retry-After': '2' } }),
      nonSolution: () => Response.json({ value: [] }),
      detail: () => Response.json({}),
    })
    const pending = collectSourceFlows(source, undefined)
    const assertion = expect(pending).rejects.toMatchObject({ status: 429, retryAfterSeconds: 2 })
    await vi.advanceTimersByTimeAsync(10_000)
    await assertion
    expect(pending).rejects.toBeInstanceOf(FlowReadError)
  })

  it('marks a throttled detail read as throttled for that flow only', async () => {
    vi.useFakeTimers()
    route({
      all: () => Response.json({ value: [listFlow('flow-a', 'Alpha'), listFlow('flow-b', 'Bravo')] }),
      nonSolution: () => Response.json({ value: [] }),
      detail: (id) =>
        id === 'flow-a'
          ? new Response('', { status: 429, headers: { 'Retry-After': '1' } })
          : Response.json(detail(id, { connectionReferences: {} })),
    })
    const pending = collectSourceFlows(source, undefined)
    await vi.advanceTimersByTimeAsync(10_000)
    const result = await pending
    expect(result.flows.find((flow) => flow.id === 'flow-a')?.detailFailure).toBe('throttled')
    expect(result.flows.find((flow) => flow.id === 'flow-b')?.detailFailure).toBeNull()
    expect(result.detail.throttled).toBe(1)
  })

  it('does not call Dataverse when the source has no Dataverse database', async () => {
    route({
      all: () => Response.json({ value: [listFlow('flow-a', 'Alpha')] }),
      nonSolution: () => Response.json({ value: [listFlow('flow-a', 'Alpha')] }),
      detail: (id) => Response.json(detail(id, { connectionReferences: {} })),
    })
    const result = await collectSourceFlows({ ...source, instanceUrl: null }, undefined)
    expect(result.solutions).toBe('not-applicable')
    expect(mocks.dataverseToken).not.toHaveBeenCalled()
  })

  it('degrades to unavailable containing solutions when Dataverse denies access, without failing the run', async () => {
    route({
      all: () => Response.json({ value: [listFlow('flow-a', 'Alpha')] }),
      nonSolution: () => Response.json({ value: [] }),
      detail: (id) => Response.json(detail(id, { connectionReferences: {} })),
      components: () => new Response('', { status: 403 }),
    })
    const result = await collectSourceFlows(source, undefined)
    expect(result.solutions).toBe('unavailable')
    expect(result.flows[0]).toMatchObject({ solutionAware: true, solutions: null })
  })
})

describe('collectTargetDlp', () => {
  const policy = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    displayName: `Policy ${name}`,
    environmentType: 'AllEnvironments',
    defaultConnectorsClassification: 'General',
    connectorGroups: [],
    ...extra,
  })

  beforeEach(() => {
    mocks.ppToken.mockResolvedValue('fixture-pp')
    mocks.certified.mockResolvedValue(new Set(['shared_sql']))
    mocks.configurations.mockResolvedValue(null)
    mocks.acp.mockResolvedValue({ assigned: false, enforcementMode: 'Mixed', allowedConnectors: [], policyIds: [] })
  })

  it('keeps only the policies that apply to the target and reports a complete read', async () => {
    mocks.policies.mockResolvedValue([
      policy('all'),
      policy('only-other', { environmentType: 'OnlyEnvironments', environments: [{ name: 'other' }] }),
      policy('except-target', { environmentType: 'ExceptEnvironments', environments: [{ name: target.id }] }),
    ])
    const dlp = await collectTargetDlp('tenant-1', target, undefined)
    expect(dlp.state).toBe('complete')
    expect(dlp.policies.map((entry) => entry.policy.name)).toEqual(['all'])
    expect(mocks.configurations).toHaveBeenCalledTimes(1)
    expect(dlp.certifiedKeys.has('shared_sql')).toBe(true)
  })

  it('is unavailable, not clean, when the policies cannot be read', async () => {
    mocks.policies.mockRejectedValue(new Error('upstream detail'))
    const dlp = await collectTargetDlp('tenant-1', target, undefined)
    expect(dlp).toMatchObject({ state: 'unavailable', note: 'Data policies in the target could not be read.', policies: [] })
  })

  it('is partial when advanced policy state, rule configuration, or an unrecognized scope could not be read', async () => {
    mocks.policies.mockResolvedValue([policy('all'), policy('single', { environmentType: 'SingleEnvironment' })])
    mocks.configurations.mockRejectedValue(new Error('boom'))
    mocks.acp.mockRejectedValue(new Error('boom'))
    const dlp = await collectTargetDlp('tenant-1', target, undefined)
    expect(dlp.state).toBe('partial')
    expect(dlp.note).toContain('scope this page does not evaluate')
    expect(dlp.note).toContain('Action and endpoint rules could not be read')
    expect(dlp.note).toContain('Advanced connector policy state in the target could not be read')
    expect(dlp.note).not.toContain('boom')
    expect(dlp.policies).toHaveLength(1)
  })
})
