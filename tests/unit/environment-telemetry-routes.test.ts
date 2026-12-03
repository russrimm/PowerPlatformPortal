import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), permission: vi.fn(), csrf: vi.fn(), authorize: vi.fn(), account: vi.fn(),
  overview: vi.fn(), drilldown: vi.fn(), destinations: vi.fn(), flowNames: vi.fn(), agentConnections: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.auth, requirePermission: mocks.permission, requireCsrf: mocks.csrf,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  authorizeTenant: mocks.authorize,
  TenantAccessError: class TenantAccessError extends Error {
    constructor(message: string, readonly status: number) { super(message) }
  },
}))
vi.mock('@/lib/accountTenant', () => ({ requireAccountTenantId: mocks.account }))
vi.mock('@/lib/cache', () => ({
  isRefreshRequest: (request: { url: string }) => new URL(request.url).searchParams.get('refresh') === 'true',
}))
vi.mock('@/lib/appInsightsQuery', () => ({
  APP_INSIGHTS_ACCESS_MESSAGE: 'Insufficient access to this Application Insights resource.',
  AppInsightsAccessError: class AppInsightsAccessError extends Error { readonly status = 403 },
}))
vi.mock('@/lib/power-platform/environment-telemetry/service.server', () => ({
  buildOverview: mocks.overview, buildDrilldown: mocks.drilldown, listDestinationOptions: mocks.destinations,
  TelemetryRequestError: class TelemetryRequestError extends Error {
    constructor(readonly status: 404 | 409, message: string) { super(message) }
  },
}))
vi.mock('@/lib/power-platform/environment-telemetry/sources.server', () => ({
  TelemetrySourceError: class TelemetrySourceError extends Error {
    constructor(readonly kind: 'forbidden' | 'unavailable', message: string) { super(message) }
  },
}))
vi.mock('@/lib/power-platform/environment-telemetry/flow-names.server', () => ({ buildFlowNames: mocks.flowNames }))
vi.mock('@/lib/power-platform/environment-telemetry/agent-connections.server', () => ({ buildAgentConnections: mocks.agentConnections }))

import { AppInsightsAccessError } from '@/lib/appInsightsQuery'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { TenantAccessError } from '@/lib/dal/authorized-tenant'
import { TelemetryRequestError } from '@/lib/power-platform/environment-telemetry/service.server'
import { TelemetrySourceError } from '@/lib/power-platform/environment-telemetry/sources.server'
import { POST as agentConnections } from '@/app/api/power-platform/environment-telemetry/agent-connections/route'
import { GET as destinations } from '@/app/api/power-platform/environment-telemetry/destinations/route'
import { POST as drilldown } from '@/app/api/power-platform/environment-telemetry/drilldown/route'
import { POST as flowNames } from '@/app/api/power-platform/environment-telemetry/flow-names/route'
import { GET as overview } from '@/app/api/power-platform/environment-telemetry/overview/route'

const TENANT = '11111111-1111-4111-8111-111111111111'
const ENV = '22222222-2222-4222-8222-222222222222'
const FLOW = '44444444-4444-4444-8444-444444444444'
const RESOURCE = '/subscriptions/33333333-3333-4333-8333-333333333333/resourceGroups/rg-demo/providers/microsoft.insights/components/appi-demo'
const BASE = 'http://localhost/api/power-platform/environment-telemetry'
const session = { user: { email: 'admin@example.test' } }

const getOverview = (query = '') => overview(new NextRequest(`${BASE}/overview${query}`))
const post = (body: unknown, raw = false) => drilldown(new NextRequest(`${BASE}/drilldown`, {
  method: 'POST', body: raw ? String(body) : JSON.stringify(body),
}))
const postFlowNames = (body: unknown, raw = false) => flowNames(new NextRequest(`${BASE}/flow-names`, {
  method: 'POST', body: raw ? String(body) : JSON.stringify(body),
}))
const postAgents = (body: unknown, raw = false) => agentConnections(new NextRequest(`${BASE}/agent-connections`, {
  method: 'POST', body: raw ? String(body) : JSON.stringify(body),
}))

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset())
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  mocks.auth.mockResolvedValue(session)
  mocks.permission.mockReturnValue(null)
  mocks.csrf.mockReturnValue(null)
  mocks.authorize.mockResolvedValue({ tenantId: TENANT })
  mocks.account.mockResolvedValue(TENANT)
  mocks.overview.mockResolvedValue({ rows: [] })
  mocks.drilldown.mockResolvedValue({ environment: { environmentId: ENV } })
  mocks.destinations.mockResolvedValue({ components: [], truncated: false })
  mocks.flowNames.mockResolvedValue({ entries: [] })
  mocks.agentConnections.mockResolvedValue({ agents: [] })
})

describe('environment telemetry routes: guards', () => {
  it('returns 401 without a session and calls nothing', async () => {
    mocks.auth.mockResolvedValue(null)
    expect((await getOverview()).status).toBe(401)
    expect((await destinations()).status).toBe(401)
    expect((await post({ environmentId: ENV })).status).toBe(401)
    expect((await postFlowNames({ environmentId: ENV, flowIds: [FLOW] })).status).toBe(401)
    expect((await postAgents({ environmentId: ENV })).status).toBe(401)
    expect(mocks.overview).not.toHaveBeenCalled()
    expect(mocks.destinations).not.toHaveBeenCalled()
    expect(mocks.drilldown).not.toHaveBeenCalled()
    expect(mocks.flowNames).not.toHaveBeenCalled()
    expect(mocks.agentConnections).not.toHaveBeenCalled()
  })

  it('returns 403 without the portal.read permission', async () => {
    mocks.permission.mockReturnValue(Response.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await getOverview()).status).toBe(403)
    expect((await destinations()).status).toBe(403)
    expect((await post({ environmentId: ENV })).status).toBe(403)
    expect((await postFlowNames({ environmentId: ENV, flowIds: [FLOW] })).status).toBe(403)
    expect((await postAgents({ environmentId: ENV })).status).toBe(403)
    expect(mocks.overview).not.toHaveBeenCalled()
    expect(mocks.flowNames).not.toHaveBeenCalled()
    expect(mocks.agentConnections).not.toHaveBeenCalled()
  })

  it('requires CSRF on every POST body before anything else is read or queried', async () => {
    mocks.csrf.mockReturnValue(Response.json({ error: 'CSRF validation failed' }, { status: 403 }))
    for (const response of [await post({ environmentId: ENV }), await postFlowNames({ environmentId: ENV, flowIds: [FLOW] }), await postAgents({ environmentId: ENV })]) {
      expect(response.status).toBe(403)
    }
    expect(mocks.drilldown).not.toHaveBeenCalled()
    expect(mocks.flowNames).not.toHaveBeenCalled()
    expect(mocks.agentConnections).not.toHaveBeenCalled()
    expect(mocks.permission).not.toHaveBeenCalled()
  })

  it('refuses a selected tenant that is not the signed-in organization instead of using the wrong identity', async () => {
    mocks.account.mockResolvedValue('99999999-9999-4999-8999-999999999999')
    const response = await getOverview()
    expect(response.status).toBe(409)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(mocks.overview).not.toHaveBeenCalled()
  })

  it('maps tenant authorization failures to their status', async () => {
    mocks.authorize.mockRejectedValue(new TenantAccessError('Forbidden', 403))
    expect((await getOverview()).status).toBe(403)
  })
})

describe('environment telemetry routes: requests', () => {
  it('validates the range preset and forwards the refresh flag', async () => {
    expect((await getOverview('?range=90d')).status).toBe(400)
    expect(mocks.overview).not.toHaveBeenCalled()

    const response = await getOverview('?range=24h&refresh=true')
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(mocks.overview).toHaveBeenCalledWith(session, '24h', true)
    await getOverview()
    expect(mocks.overview).toHaveBeenLastCalledWith(session, '7d', false)
  })

  it('accepts only validated identifiers and never raw KQL in the drilldown body', async () => {
    const rejected: unknown[] = [
      { environmentId: 'not-a-guid' },
      { environmentId: ENV, range: '1y' },
      { environmentId: ENV, resourceId: '/subscriptions/x/providers/Microsoft.Storage/storageAccounts/a' },
      { environmentId: ENV, query: 'exceptions | take 5' },
      { environmentId: ENV, kql: 'requests' },
    ]
    for (const body of rejected) expect((await post(body)).status, JSON.stringify(body)).toBe(400)
    expect((await post('{not json', true)).status).toBe(400)
    expect(mocks.drilldown).not.toHaveBeenCalled()

    const ok = await post({ environmentId: ENV, range: '30d', resourceId: RESOURCE })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('Cache-Control')).toBe('private, no-store')
    expect(mocks.drilldown).toHaveBeenCalledWith(session, { environmentId: ENV, range: '30d', resourceId: RESOURCE })
    await post({ environmentId: `Default-${ENV}` })
    expect(mocks.drilldown).toHaveBeenLastCalledWith(session, { environmentId: `Default-${ENV}`, range: '7d' })
  })

  it('accepts only an environment ID and a bounded list of flow GUIDs for flow names', async () => {
    const rejected: unknown[] = [
      { environmentId: ENV },
      { environmentId: ENV, flowIds: [] },
      { environmentId: ENV, flowIds: ['not-a-guid'] },
      { environmentId: ENV, flowIds: Array.from({ length: 26 }, () => FLOW) },
      { environmentId: 'not-a-guid', flowIds: [FLOW] },
      { environmentId: ENV, flowIds: [FLOW], url: 'https://example.test' },
    ]
    for (const body of rejected) expect((await postFlowNames(body)).status, JSON.stringify(body).slice(0, 80)).toBe(400)
    expect((await postFlowNames('{not json', true)).status).toBe(400)
    expect(mocks.flowNames).not.toHaveBeenCalled()

    const ok = await postFlowNames({ environmentId: ENV, flowIds: Array.from({ length: 25 }, () => FLOW) })
    expect(ok.status).toBe(200)
    expect(ok.headers.get('Cache-Control')).toBe('private, no-store')
    expect(mocks.flowNames).toHaveBeenCalledWith(session, { environmentId: ENV, flowIds: Array.from({ length: 25 }, () => FLOW) })
  })

  it('accepts only an environment ID and a refresh flag for agent connections', async () => {
    const rejected: unknown[] = [
      {},
      { environmentId: 'not-a-guid' },
      { environmentId: ENV, refresh: 'yes' },
      { environmentId: ENV, botId: FLOW },
      { environmentId: ENV, connectionString: 'InstrumentationKey=x' },
    ]
    for (const body of rejected) expect((await postAgents(body)).status, JSON.stringify(body)).toBe(400)
    expect(mocks.agentConnections).not.toHaveBeenCalled()

    expect((await postAgents({ environmentId: ENV })).status).toBe(200)
    expect(mocks.agentConnections).toHaveBeenLastCalledWith(session, { environmentId: ENV })
    await postAgents({ environmentId: ENV, refresh: true })
    expect(mocks.agentConnections).toHaveBeenLastCalledWith(session, { environmentId: ENV, refresh: true })
  })
})

describe('environment telemetry routes: failures are reported honestly', () => {
  it('reports a flow-name or agent-connection consent gap as a flagged 401 with a short vetted detail', async () => {
    const detail = 'Power Automate consent is missing. An administrator must grant Flows.Read.All.'
    mocks.flowNames.mockRejectedValue(new DelegatedAuthRequiredError('consent_required', 'AADSTS65001 raw', undefined, detail))
    const flows = await postFlowNames({ environmentId: ENV, flowIds: [FLOW] })
    expect(flows.status).toBe(401)
    expect(await flows.json()).toMatchObject({ error: 'reauth_required', consentRequired: true, details: detail })

    mocks.agentConnections.mockRejectedValue(new DelegatedAuthRequiredError('token_expired'))
    const agents = await postAgents({ environmentId: ENV })
    expect(agents.status).toBe(401)
    expect(await agents.json()).toMatchObject({ error: 'reauth_required', reason: 'token_expired' })
  })

  it('answers an unknown environment with 404 and an unexpected failure with a generic message', async () => {
    mocks.flowNames.mockRejectedValueOnce(new TelemetryRequestError(404, 'Environment not found.'))
    const missing = await postFlowNames({ environmentId: ENV, flowIds: [FLOW] })
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: 'Environment not found.' })

    mocks.agentConnections.mockRejectedValueOnce(new Error('unexpected'))
    const failed = await postAgents({ environmentId: ENV })
    expect(failed.status).toBe(500)
    expect((await failed.json()).error).toBe('Failed to load environment telemetry')
  })

  it('reports a consent gap as a 401 flagged consentRequired with a short vetted detail', async () => {
    const detail = 'Azure Monitor Logs consent is missing. An administrator must grant Data.Read.'
    mocks.overview.mockRejectedValue(new DelegatedAuthRequiredError('consent_required', 'AADSTS65001 raw text', ['https://api.loganalytics.io/.default'], detail))
    const response = await getOverview()
    const body = await response.json()
    expect(response.status).toBe(401)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(body).toMatchObject({ error: 'reauth_required', consentRequired: true, details: detail })
    expect(body.details.length).toBeLessThan(300)
    expect(JSON.stringify(body)).not.toContain('AADSTS65001')
  })

  it('reports insufficient Application Insights access as a permission error, not an empty result', async () => {
    mocks.drilldown.mockRejectedValue(new AppInsightsAccessError('denied'))
    const response = await post({ environmentId: ENV, resourceId: RESOURCE })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ permissionError: true, error: 'Insufficient access to this Application Insights resource.' })
  })

  it('maps request, source, and unexpected failures without leaking upstream text', async () => {
    mocks.drilldown.mockRejectedValueOnce(new TelemetryRequestError(409, 'No destination. Choose a resource.'))
    expect(await (await post({ environmentId: ENV })).json()).toEqual({ error: 'No destination. Choose a resource.' })

    mocks.drilldown.mockRejectedValueOnce(new TelemetrySourceError('unavailable', 'The destination could not be queried right now.'))
    expect((await post({ environmentId: ENV })).status).toBe(502)

    mocks.destinations.mockRejectedValueOnce(new TelemetrySourceError('forbidden', 'Azure Resource Graph did not accept this account.'))
    expect((await destinations()).status).toBe(403)

    mocks.overview.mockRejectedValueOnce(new Error('token=secret-value'))
    const response = await getOverview()
    expect(response.status).toBe(500)
    expect((await response.json()).error).toBe('Failed to load environment telemetry')
  })
})
