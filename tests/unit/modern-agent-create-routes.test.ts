/**
 * "Create automatically" routes for the modern agent request flow.
 *
 * FIXTURES: every Dataverse response below is a synthetic fixture served at
 * the fetch boundary. No real Microsoft, Power Platform, Entra, or Azure
 * endpoint is called and no credential is used. The fixtures show how the
 * routes behave for the documented Dataverse response shapes; they are not
 * evidence of live behavior.
 */
import JSZip from 'jszip'
import { NextRequest } from 'next/server'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_MODERN_AGENT_DRAFT, resolveModernAgentRequest } from '@/lib/copilot-studio/modern-agent-defaults'
import type { ModernAgentRequest } from '@/lib/schemas/modern-agent-request'

const TENANT = '11111111-1111-4111-8111-111111111111'
const INSTANCE = 'https://fabrikamlabs.crm.dynamics.com'
const TOKEN = 'dataverse-token-that-must-not-leak'
const USER_ID = '22222222-2222-4222-8222-222222222222'
const ASYNC_ID = '33333333-3333-4333-8333-333333333333'
const BOT_ID = '44444444-4444-4444-8444-444444444444'

const mocks = vi.hoisted(() => {
  class TenantAccessError extends Error {
    constructor(message: string, readonly status: number, readonly requiredPermission?: string) { super(message) }
  }
  class DelegatedAuthRequiredError extends Error {
    readonly status = 401
    readonly code = 'reauth_required'
    readonly consentRequired: boolean
    constructor(readonly reason: string, message?: string, readonly requiredScopes?: string[], readonly clientDetail?: string) {
      super(message ?? reason)
      this.consentRequired = reason === 'consent_required'
    }
  }
  return {
    TenantAccessError,
    DelegatedAuthRequiredError,
    verifyAuth: vi.fn(),
    requirePermission: vi.fn(),
    requireCsrf: vi.fn(),
    authorizeTenant: vi.fn(),
    accountTenant: vi.fn(),
    rateLimit: vi.fn(),
    token: vi.fn(),
    auditSuccess: vi.fn(),
    auditFailure: vi.fn(),
  }
})

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  requirePermission: mocks.requirePermission,
  requireCsrf: mocks.requireCsrf,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
  reauthRequiredResponse: (reason: string) => Response.json({ error: 'reauth_required', reason }, { status: 401 }),
}))
vi.mock('@/lib/auth/errors', () => ({
  isDelegatedAuthRequiredError: (error: unknown) => error instanceof mocks.DelegatedAuthRequiredError,
}))
vi.mock('@/lib/dal/authorized-tenant', () => ({ authorizeTenant: mocks.authorizeTenant, TenantAccessError: mocks.TenantAccessError }))
vi.mock('@/lib/accountTenant', () => ({ requireAccountTenantId: mocks.accountTenant }))
vi.mock('@/lib/rateLimiter', () => ({ checkRateLimit: mocks.rateLimit }))
vi.mock('@/lib/dataverseToken', () => ({ getDataverseTokenForUser: mocks.token }))
vi.mock('@/lib/securityAudit', () => ({ logSensitiveActionSuccess: mocks.auditSuccess, logSensitiveActionFailure: mocks.auditFailure }))
vi.mock('@/lib/redis/client', () => ({ getRedisClient: async () => null }))

const environment = { environmentId: '00000000-0000-0000-0000-000000000001', displayName: 'Fabrikam Labs Sandbox', instanceUrl: INSTANCE }

function agent(overrides: Record<string, string> = {}): ModernAgentRequest {
  const result = resolveModernAgentRequest({
    ...EMPTY_MODERN_AGENT_DRAFT, environmentId: environment.environmentId, displayName: 'Support helper',
    purpose: 'Help Fabrikam Labs staff reset VPN access.', publisherPrefix: 'fbk', ...overrides,
  }, { environments: [environment], signedInName: 'Avery Sample' })
  if (!result.ok) throw new Error(JSON.stringify(result.errors))
  return result.request
}

type Handler = (url: URL, init: RequestInit) => Response | undefined | void | Promise<Response | undefined | void>
const fetchMock = vi.fn()
const calls = () => fetchMock.mock.calls.map(([url, init]) => ({ url: new URL(String(url)), init: (init ?? {}) as RequestInit }))
const upstreamPosts = () => calls().filter(call => call.init.method === 'POST')
const ok = (body: unknown, status = 200) => Response.json(body, { status })
const filterOf = (url: URL) => decodeURIComponent(url.searchParams.get('$filter') ?? '')

/** A healthy synthetic environment. `overrides` run first so a test can change any single answer. */
function dataverse(overrides: Handler[] = [], asyncState: { statecode: number; statuscode: number } = { statecode: 3, statuscode: 30 }, botFound = true) {
  fetchMock.mockImplementation(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    for (const override of overrides) {
      const response = await override(url, init)
      if (response) return response
    }
    const path = decodeURIComponent(url.pathname.replace('/api/data/v9.2/', ''))
    const filter = filterOf(url)
    if (path === 'WhoAmI') return ok({ UserId: USER_ID })
    if (path.startsWith('systemusers(')) return ok({ systemuserroles_association: [{ name: 'System Customizer' }] })
    if (path === 'bots' && filter.startsWith('schemaname eq')) {
      return ok({ value: url.searchParams.get('$select')?.includes('template') && botFound
        ? [{ botid: BOT_ID, template: 'cliagent-1.0.0', accesscontrolpolicy: 1, authenticationmode: 2, authenticationtrigger: 1, publishedon: null }] : [] })
    }
    if (path === 'bots') return ok({ value: [] })
    if (path === 'botcomponents') return ok({ value: [] })
    if (path === 'solutions' && filter === "uniquename eq 'Default'") return ok({ value: [{ publisherid: { customizationprefix: 'fbk' } }] })
    if (path === 'solutions') return ok({ value: [] })
    if (path === 'publishers') {
      return ok({ value: [{ uniquename: 'FabrikamLabsPublisher', friendlyname: 'Fabrikam Labs', customizationprefix: 'fbk', customizationoptionvalueprefix: 12345 }] })
    }
    if (path === 'ImportSolutionAsync') return ok({ AsyncOperationId: ASYNC_ID, ImportJobKey: 'ignored' })
    if (path.startsWith('asyncoperations(')) return ok(asyncState)
    if (path.startsWith('importjobs(')) return ok({ progress: 42.4 })
    return new Response(null, { status: 404 })
  })
}

const post = (path: string, body: unknown, init: Record<string, unknown> = {}) =>
  new NextRequest(`https://portal.example.test/api/power-platform/copilot-studio/modern-agent/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body), ...init,
  })

let fingerprintRequest: (request: ModernAgentRequest) => string
let validate: typeof import('@/app/api/power-platform/copilot-studio/modern-agent/validate/route').POST
let create: typeof import('@/app/api/power-platform/copilot-studio/modern-agent/create/route').POST
let status: typeof import('@/app/api/power-platform/copilot-studio/modern-agent/status/route').POST

beforeAll(async () => {
  ;({ fingerprintRequest } = await import('@/lib/copilot-studio/modern-agent-dataverse.server'))
  ;({ POST: validate } = await import('@/app/api/power-platform/copilot-studio/modern-agent/validate/route'))
  ;({ POST: create } = await import('@/app/api/power-platform/copilot-studio/modern-agent/create/route'))
  ;({ POST: status } = await import('@/app/api/power-platform/copilot-studio/modern-agent/status/route'))
}, 90_000)

beforeEach(() => {
  for (const mock of [mocks.verifyAuth, mocks.requirePermission, mocks.requireCsrf, mocks.authorizeTenant, mocks.accountTenant, mocks.rateLimit, mocks.token, mocks.auditSuccess, mocks.auditFailure, fetchMock]) mock.mockReset()
  mocks.verifyAuth.mockResolvedValue({ user: { email: 'user@example.test' } })
  mocks.requirePermission.mockReturnValue(null)
  mocks.requireCsrf.mockReturnValue(null)
  mocks.authorizeTenant.mockResolvedValue({ tenantId: TENANT, userId: 'user@example.test' })
  mocks.accountTenant.mockResolvedValue(TENANT)
  mocks.rateLimit.mockResolvedValue({ allowed: true, limit: 30, remaining: 29, retryAfterSeconds: 0, fallback: false })
  mocks.token.mockResolvedValue(TOKEN)
  mocks.auditSuccess.mockResolvedValue(undefined)
  mocks.auditFailure.mockResolvedValue(undefined)
  ;(globalThis as { __modernAgentCreateLocks?: unknown }).__modernAgentCreateLocks = new Map()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  dataverse()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const reviewed = () => { const request = agent(); return { request, fingerprint: fingerprintRequest(request), confirm: true } }
const operation = () => ({ instanceUrl: INSTANCE, environmentId: environment.environmentId, asyncOperationId: ASYNC_ID, importJobId: '55555555-5555-4555-8555-555555555555', schemaName: 'fbk_SupportHelper' })

describe('guards run before any upstream call', () => {
  const routes = [
    ['validate', () => validate(post('validate', { request: agent() }))],
    ['create', () => create(post('create', reviewed()))],
    ['status', () => status(post('status', { operation: operation() }))],
  ] as const

  it.each(routes)('%s: 401 without a session', async (_name, call) => {
    mocks.verifyAuth.mockResolvedValue(null)
    expect((await call()).status).toBe(401)
    expect(mocks.token).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(routes)('%s: 403 without portal.write', async (_name, call) => {
    mocks.requirePermission.mockReturnValue(Response.json({ error: 'Forbidden', code: 'portal_permission_required', requiredPermission: 'portal.write' }, { status: 403 }))
    const response = await call()
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ requiredPermission: 'portal.write' })
    expect(mocks.token).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(routes)('%s: 403 when CSRF validation fails', async (_name, call) => {
    mocks.requireCsrf.mockReturnValue(Response.json({ error: 'CSRF validation failed' }, { status: 403 }))
    expect((await call()).status).toBe(403)
    expect(mocks.token).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(routes)('%s: an unauthorized or unknown tenant is refused', async (_name, call) => {
    mocks.authorizeTenant.mockRejectedValue(new mocks.TenantAccessError('Forbidden', 403, 'portal.write'))
    const response = await call()
    expect(response.status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(routes)('%s: a selected secondary tenant fails explicitly instead of using the home tenant', async (_name, call) => {
    mocks.accountTenant.mockResolvedValue('99999999-9999-4999-8999-999999999999')
    const response = await call()
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'secondary_tenant' })
    expect(mocks.token).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(routes)('%s: rate limiting answers 429 with Retry-After', async (_name, call) => {
    mocks.rateLimit.mockResolvedValue({ allowed: false, limit: 30, remaining: 0, retryAfterSeconds: 12, fallback: false })
    const response = await call()
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('12')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['a foreign host', 'https://attacker.example'],
    ['a look-alike host', 'https://fabrikamlabs.crm.dynamics.com.attacker.example'],
    ['a userinfo trick', 'https://fabrikamlabs.crm.dynamics.com@attacker.example'],
    ['plain http', 'http://fabrikamlabs.crm.dynamics.com'],
  ])('refuses %s before a token is requested or sent', async (_name, instanceUrl) => {
    const request = { ...agent(), environment: { ...environment, instanceUrl } }
    for (const response of [await validate(post('validate', { request })), await create(post('create', { request, fingerprint: 'a'.repeat(64), confirm: true }))]) {
      expect(response.status).toBe(400)
    }
    expect((await status(post('status', { operation: { ...operation(), instanceUrl } }))).status).toBe(400)
    expect(mocks.token).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects oversized and malformed bodies', async () => {
    expect((await validate(post('validate', 'not json'))).status).toBe(400)
    expect((await validate(post('validate', JSON.stringify({ request: agent(), pad: 'x'.repeat(70_000) })))).status).toBe(400)
    expect((await create(post('create', { ...reviewed(), confirm: false }))).status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('validate (read-only dry run)', () => {
  it('passes a clean environment, reads only, and sends the token to the one validated host', async () => {
    const response = await validate(post('validate', { request: agent() }))
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body).toMatchObject({ ok: true, defaultPublisherPrefix: 'fbk', fingerprint: fingerprintRequest(agent()) })
    expect(body.checks.map((check: { id: string }) => check.id)).toEqual([
      'access', 'roles', 'copilot_studio', 'agent_schema', 'agent_name', 'solution_name', 'component_names', 'publisher', 'solution_layer',
    ])
    expect(body.checks.every((check: { status: string }) => check.status === 'pass')).toBe(true)
    expect(JSON.stringify(body)).not.toContain(TOKEN)
    for (const { url, init } of calls()) {
      expect(url.origin).toBe(INSTANCE)
      expect(init.method ?? 'GET').toBe('GET')
      expect(init.redirect).toBe('error')
      expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
    }
    expect(mocks.token).toHaveBeenCalledWith(INSTANCE)
    expect(mocks.auditSuccess).not.toHaveBeenCalled()
  })

  it.each([
    ['agent_schema', (url: URL) => url.pathname.endsWith('/bots') && filterOf(url) === "schemaname eq 'fbk_SupportHelper'"],
    ['solution_name', (url: URL) => url.pathname.endsWith('/solutions') && filterOf(url) === "uniquename eq 'fbk_SupportHelper'"],
    ['component_names', (url: URL) => url.pathname.endsWith('/botcomponents')],
  ])('blocks a name collision (%s) and never offers to overwrite', async (id, matches) => {
    dataverse([url => (matches(url) ? ok({ value: [{ botid: BOT_ID, uniquename: 'x', schemaname: 'fbk_SupportHelper.skill.procedure' }] }) : undefined)])
    const body = await (await validate(post('validate', { request: agent() }))).json()
    expect(body.ok).toBe(false)
    expect(body.checks.find((check: { id: string }) => check.id === id)).toMatchObject({ status: 'block' })
  })

  it('warns, without blocking, when only the display name is shared', async () => {
    dataverse([url => (url.pathname.endsWith('/bots') && filterOf(url) === "name eq 'Support helper'" ? ok({ value: [{ botid: BOT_ID }] }) : undefined)])
    const body = await (await validate(post('validate', { request: agent() }))).json()
    expect(body.ok).toBe(true)
    expect(body.checks.find((check: { id: string }) => check.id === 'agent_name')).toMatchObject({ status: 'warn' })
  })

  it('blocks when no publisher uses the prefix and names the environment default', async () => {
    dataverse([url => (url.pathname.endsWith('/publishers') ? ok({ value: [] }) : undefined)])
    const body = await (await validate(post('validate', { request: agent({ publisherPrefix: 'zzz', schemaName: 'zzz_SupportHelper' }) }))).json()
    expect(body.ok).toBe(false)
    expect(body.defaultPublisherPrefix).toBe('fbk')
    expect(body.checks.find((check: { id: string }) => check.id === 'publisher')).toMatchObject({ status: 'block' })
  })

  it('warns when the security role cannot be confirmed, and blocks when Copilot Studio is missing', async () => {
    dataverse([
      url => (url.pathname.includes('/systemusers(') ? ok({ systemuserroles_association: [{ name: 'Basic User' }] }) : undefined),
      url => (url.pathname.endsWith('/bots') ? new Response(null, { status: 404 }) : undefined),
    ])
    const body = await (await validate(post('validate', { request: agent() }))).json()
    expect(body.checks.find((check: { id: string }) => check.id === 'roles')).toMatchObject({ status: 'warn' })
    expect(body.checks.find((check: { id: string }) => check.id === 'copilot_studio')).toMatchObject({ status: 'block' })
    expect(body.ok).toBe(false)
  })

  it.each([
    [403, 403, 'dataverse_role_required'],
    [401, 401, undefined],
    [429, 429, 'throttled'],
    [503, 502, 'unavailable'],
    [504, 504, 'timeout'],
  ])('maps a Dataverse %s to a safe %s response', async (upstream, expected, code) => {
    dataverse([url => (url.pathname.endsWith('/WhoAmI')
      ? new Response('{"error":{"message":"raw upstream detail fabrikamlabs token abc"}}', { status: upstream, headers: upstream === 429 ? { 'Retry-After': '17' } : {} }) : undefined)])
    const response = await validate(post('validate', { request: agent() }))
    const text = await response.text()
    expect(response.status).toBe(expected)
    if (code) expect(JSON.parse(text).code).toBe(code)
    if (upstream === 429) expect(response.headers.get('Retry-After')).toBe('17')
    expect(text).not.toMatch(/raw upstream|fabrikamlabs|token abc|11111111-1111/)
    // A bare 403 is never presented as a portal role claim.
    expect(text).not.toContain('portal_permission_required')
  })

  it('treats a transport failure as unavailable and never as a pass', async () => {
    dataverse([url => { if (url.pathname.endsWith('/WhoAmI')) throw new TypeError('fetch failed') }])
    const response = await validate(post('validate', { request: agent() }))
    expect([502, 504]).toContain(response.status)
    expect(await response.json()).not.toHaveProperty('ok')
  })

  it('refuses a redirect instead of following it with the token', async () => {
    dataverse([url => { if (url.pathname.endsWith('/WhoAmI')) throw Object.assign(new TypeError('fetch failed'), { cause: new Error('unexpected redirect') }) }])
    expect((await validate(post('validate', { request: agent() }))).status).toBe(502)
  })

  it('maps a consent gap to the shared reauth_required response', async () => {
    mocks.token.mockRejectedValue(new mocks.DelegatedAuthRequiredError('consent_required', undefined, undefined, 'Dataverse delegated consent is required.'))
    const response = await validate(post('validate', { request: agent() }))
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ error: 'reauth_required', reason: 'consent_required', consentRequired: true })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('create', () => {
  const sentFile = async () => {
    const post = upstreamPosts()[0]!
    const body = JSON.parse(String(post.init.body))
    return { body, zip: await JSZip.loadAsync(Buffer.from(body.CustomizationFile, 'base64')) }
  }

  it('imports the reviewed package after a required audit record and reports a running job', async () => {
    const response = await create(post('create', reviewed()))
    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({ state: 'running', retryAfterSeconds: 5, operation: { asyncOperationId: ASYNC_ID, schemaName: 'fbk_SupportHelper', instanceUrl: INSTANCE } })

    expect(upstreamPosts()).toHaveLength(1)
    const { body, zip } = await sentFile()
    expect(upstreamPosts()[0]!.url.pathname).toBe('/api/data/v9.2/ImportSolutionAsync')
    expect(body).toMatchObject({ OverwriteUnmanagedCustomizations: false, PublishWorkflows: false })
    expect(Object.keys(zip.files)).toContain('bots/fbk_SupportHelper/bot.xml')
    // Microsoft documents these actions as internal, so the portal never calls them.
    expect(calls().every(call => !/Pva(Publish|Provision|CreateBotComponents)/.test(call.url.pathname))).toBe(true)
    for (const { url, init } of calls()) {
      expect(url.origin).toBe(INSTANCE)
      expect(init.redirect).toBe('error')
    }
    const importCall = fetchMock.mock.calls.findIndex(([url]) => String(url).includes('ImportSolutionAsync'))
    expect(mocks.auditSuccess.mock.invocationCallOrder[0]!).toBeLessThan(fetchMock.mock.invocationCallOrder[importCall]!)
    expect(mocks.auditSuccess.mock.calls[0]![0]).toMatchObject({ requirePersistence: true, operation: 'powerplatform.copilotStudio.modernAgent.createRequested', tenantId: TENANT })
    // Free text such as the name, purpose, instructions, and owner is never recorded.
    expect(JSON.stringify(mocks.auditSuccess.mock.calls)).not.toMatch(/Support helper|VPN|Avery/)
  })

  it('fails closed when the required audit record cannot be saved, before anything is uploaded', async () => {
    mocks.auditSuccess.mockRejectedValue(new Error('audit store down'))
    const response = await create(post('create', reviewed()))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'audit_unavailable', auditUnavailable: true })
    expect(upstreamPosts()).toHaveLength(0)
    // The lock was released, so a retry is possible once audit storage is back.
    mocks.auditSuccess.mockResolvedValue(undefined)
    expect((await create(post('create', reviewed()))).status).toBe(202)
  })

  it('does not accept a request that changed after it was reviewed', async () => {
    const response = await create(post('create', { ...reviewed(), request: agent({ displayName: 'Another helper' }) }))
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'review_changed' })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.auditSuccess).not.toHaveBeenCalled()
  })

  it('re-runs the checks on the server and creates nothing when one blocks', async () => {
    dataverse([url => (url.pathname.endsWith('/bots') && filterOf(url).startsWith('schemaname') ? ok({ value: [{ botid: BOT_ID }] }) : undefined)])
    const response = await create(post('create', reviewed()))
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'checks_failed' })
    expect(upstreamPosts()).toHaveLength(0)
    expect(mocks.auditSuccess).not.toHaveBeenCalled()
  })

  it('allows one create in flight per person and tenant, and lets another tab resume it', async () => {
    expect((await create(post('create', reviewed()))).status).toBe(202)
    const second = await create(post('create', reviewed()))
    expect(second.status).toBe(409)
    expect(await second.json()).toMatchObject({ code: 'create_in_progress', operation: { asyncOperationId: ASYNC_ID } })
    expect(upstreamPosts()).toHaveLength(1)
  })

  it('reports a rejected import as nothing created, records the failure, and frees the lock', async () => {
    dataverse([url => (url.pathname.endsWith('/ImportSolutionAsync') ? new Response('{"error":{"message":"raw schema detail"}}', { status: 400 }) : undefined)])
    const response = await create(post('create', reviewed()))
    const text = await response.text()
    expect(response.status).toBe(422)
    expect(JSON.parse(text)).toMatchObject({ code: 'import_rejected' })
    expect(text).not.toContain('raw schema detail')
    expect(mocks.auditFailure.mock.calls[0]![0]).toMatchObject({ operation: 'powerplatform.copilotStudio.modernAgent.createFinished', details: { status: 'failed', indeterminate: false } })
    dataverse()
    expect((await create(post('create', reviewed()))).status).toBe(202)
  })

  it('treats a timeout after the import was sent as unconfirmed, not failed', async () => {
    dataverse([url => { if (url.pathname.endsWith('/ImportSolutionAsync')) throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }) }])
    const response = await create(post('create', reviewed()))
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ code: 'import_unconfirmed', creationUnconfirmed: true })
    expect(mocks.auditFailure.mock.calls[0]![0]).toMatchObject({ details: { status: 'unknown', indeterminate: true } })
  })

  it('maps Dataverse 403 and throttling on the import to safe responses', async () => {
    dataverse([url => (url.pathname.endsWith('/ImportSolutionAsync') ? new Response(null, { status: 403 }) : undefined)])
    const denied = await create(post('create', reviewed()))
    expect(denied.status).toBe(403)
    expect(await denied.json()).toMatchObject({ code: 'dataverse_role_required' })
    dataverse([url => (url.pathname.endsWith('/ImportSolutionAsync') ? new Response(null, { status: 429, headers: { 'Retry-After': '31' } }) : undefined)])
    const throttled = await create(post('create', reviewed()))
    expect(throttled.status).toBe(429)
    expect(throttled.headers.get('Retry-After')).toBe('31')
  })

  it('does not treat an accepted request with no operation id as a success', async () => {
    dataverse([url => (url.pathname.endsWith('/ImportSolutionAsync') ? ok({}) : undefined)])
    const response = await create(post('create', reviewed()))
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ code: 'import_unconfirmed' })
  })

  it('still reports a started import when the follow-up audit record cannot be saved', async () => {
    mocks.auditSuccess.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('audit store down'))
    const response = await create(post('create', reviewed()))
    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({ state: 'running', auditWarning: true })
  })
})

describe('status', () => {
  const poll = () => status(post('status', { operation: operation() }))

  it('reports a running job with progress and a retry hint', async () => {
    dataverse([], { statecode: 1, statuscode: 20 })
    expect(await (await poll()).json()).toEqual({ state: 'running', retryAfterSeconds: 5, progress: 42 })
  })

  it('honors a Retry-After hint when Dataverse throttles the poll', async () => {
    dataverse([url => (url.pathname.includes('/asyncoperations(') ? new Response(null, { status: 429, headers: { 'Retry-After': '19' } }) : undefined)])
    expect(await (await poll()).json()).toEqual({ state: 'running', retryAfterSeconds: 19, progress: null })
    dataverse([url => (url.pathname.includes('/asyncoperations(') ? new Response(null, { status: 429, headers: { 'Retry-After': '9999' } }) : undefined)])
    expect((await (await poll()).json()).retryAfterSeconds).toBe(30)
  })

  it('reports success only after the import completed and the agent is read back', async () => {
    const response = await poll()
    expect(await response.json()).toEqual({
      state: 'succeeded',
      agent: { botId: BOT_ID, schemaName: 'fbk_SupportHelper', readerPolicyApplied: true, published: false,
        studioUrl: `https://copilotstudio.microsoft.com/environments/${environment.environmentId}/bots/${BOT_ID}` },
    })
  })

  it('does not report success when the agent cannot be found after a completed import', async () => {
    dataverse([], { statecode: 3, statuscode: 30 }, false)
    expect(await (await poll()).json()).toMatchObject({ state: 'failed', reason: 'agent_not_found' })
  })

  it('flags an agent whose reader policy was not applied instead of hiding it', async () => {
    dataverse([url => (url.pathname.endsWith('/bots') && url.searchParams.get('$select')?.includes('template')
      ? ok({ value: [{ botid: BOT_ID, template: 'cliagent-1.0.0', accesscontrolpolicy: 0, authenticationmode: 2, authenticationtrigger: 1 }] }) : undefined)])
    expect(await (await poll()).json()).toMatchObject({ state: 'succeeded', agent: { readerPolicyApplied: false } })
  })

  it.each([
    [31, 'import_failed'],
    [32, 'canceled'],
    [10, 'import_failed'],
  ])('reports a finished job with status %s as failed (%s)', async (statuscode, reason) => {
    dataverse([], { statecode: 3, statuscode })
    const body = await (await poll()).json()
    expect(body).toMatchObject({ state: 'failed', reason })
    expect(body).not.toHaveProperty('agent')
  })

  it('never treats an empty or malformed job as success', async () => {
    dataverse([url => (url.pathname.includes('/asyncoperations(') ? ok({}) : undefined)])
    const response = await poll()
    expect(response.status).toBe(502)
    expect(await response.json()).not.toHaveProperty('state')
  })

  it('releases the create lock and records the outcome once, however often a finished job is polled', async () => {
    expect((await create(post('create', reviewed()))).status).toBe(202)
    mocks.auditSuccess.mockClear()
    expect((await poll()).status).toBe(200)
    expect((await poll()).status).toBe(200)
    expect(mocks.auditSuccess).toHaveBeenCalledTimes(1)
    expect(mocks.auditSuccess.mock.calls[0]![0]).toMatchObject({ operation: 'powerplatform.copilotStudio.modernAgent.createFinished', targetId: BOT_ID, details: { status: 'succeeded' } })
    // The person can create again once the import is final.
    const next = agent({ displayName: 'Next helper' })
    expect((await create(post('create', { request: next, fingerprint: fingerprintRequest(next), confirm: true }))).status).toBe(202)
  })

  it('says the job was not found instead of blaming Copilot Studio', async () => {
    dataverse([url => (url.pathname.includes('/asyncoperations(') ? new Response(null, { status: 404 }) : undefined)])
    const response = await poll()
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ code: 'job_not_found' })
  })

  it('maps expired sign-in and missing permission on the poll to the shared responses', async () => {
    dataverse([url => (url.pathname.includes('/asyncoperations(') ? new Response(null, { status: 401 }) : undefined)])
    const expired = await poll()
    expect(expired.status).toBe(401)
    expect(await expired.json()).toMatchObject({ error: 'reauth_required' })
    dataverse([url => (url.pathname.includes('/asyncoperations(') ? new Response(null, { status: 403 }) : undefined)])
    expect((await poll()).status).toBe(403)
  })
})
