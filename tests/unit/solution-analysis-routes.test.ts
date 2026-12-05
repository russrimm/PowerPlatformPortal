/**
 * Route contracts for solution analysis: guards run before any upstream call,
 * errors map to the shared access states without raw upstream text, one run at a
 * time per user and tenant, and no token ever reaches a host other than the
 * validated organization or AI endpoint. Dataverse is a fixture at the HTTP
 * boundary; nothing here contacts a real service.
 */
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TENANT = '11111111-1111-4111-8111-111111111111'
const ENVIRONMENT = '22222222-2222-4222-8222-222222222222'
const SOLUTION = '33333333-3333-4333-8333-333333333333'
const ORIGIN = 'https://fabrikam.crm.dynamics.com'
const TOKEN = 'fixture-dataverse-token'

const mocks = vi.hoisted(() => ({
  session: { user: { email: 'analyst@fabrikam.example' } } as { user: { email: string } } | null,
  permission: null as Response | null,
  csrf: null as Response | null,
  authorize: vi.fn(),
  resolve: vi.fn(),
  run: vi.fn(),
  azureToken: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: async () => mocks.session,
  requirePermission: () => mocks.permission,
  requireCsrf: () => mocks.csrf,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  authorizeTenant: mocks.authorize,
  TenantAccessError: class TenantAccessError extends Error {
    constructor(message: string, readonly status: number, readonly requiredPermission?: string) { super(message) }
  },
}))
vi.mock('@/lib/tenants/solutions', () => ({ resolveTenantSolutionEnvironment: mocks.resolve }))
vi.mock('@/lib/power-platform/solution-analysis/pipeline.server', () => ({ runSolutionAnalysis: mocks.run }))
vi.mock('@/lib/graphClient', () => ({ getCognitiveServicesTokenForUser: vi.fn(), getAzureAiToken: mocks.azureToken }))

import { TenantAccessError } from '@/lib/dal/authorized-tenant'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { LiveReadError } from '@/lib/power-platform/solution-analysis/live-metadata.server'
import { resetInflightForTests } from '@/lib/power-platform/solution-analysis/route-support.server'
import { AnalysisCatalogSchema } from '@/lib/schemas/solutionAnalysis'
import { toAiRequest } from '@/lib/power-platform/solution-analysis/ai-disclosure'
import { analyzeMetadataOnly } from '@/lib/power-platform/solution-analysis/index'
import { makeFinding } from '@/lib/power-platform/solution-analysis/rules'
import { GET as catalogGet } from '@/app/api/power-platform/solutions/analyze/catalog/route'
import { POST as runPost } from '@/app/api/power-platform/solutions/analyze/run/route'
import { POST as aiPost } from '@/app/api/power-platform/solutions/analyze/ai/route'

const fetchMock = vi.fn()

function catalogRequest(query = `tenantId=${TENANT}&environmentId=${ENVIRONMENT}`) {
  return new NextRequest(`https://portal.example.test/api/power-platform/solutions/analyze/catalog?${query}`)
}

function post(path: string, body: unknown, init: { signal?: AbortSignal } = {}) {
  return new NextRequest(`https://portal.example.test/api/power-platform/solutions/analyze/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body), signal: init.signal,
  })
}

const runBody = { tenantId: TENANT, environmentId: ENVIRONMENT, solutionId: SOLUTION, includePackage: true }

async function events(response: Response): Promise<Record<string, unknown>[]> {
  const text = await response.text()
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
}

beforeEach(() => {
  vi.clearAllMocks()
  resetInflightForTests()
  mocks.session = { user: { email: 'analyst@fabrikam.example' } }
  mocks.permission = null
  mocks.csrf = null
  mocks.authorize.mockResolvedValue({ tenantId: TENANT, userId: 'analyst@fabrikam.example' })
  mocks.resolve.mockResolvedValue({ origin: ORIGIN, token: TOKEN })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('catalog route', () => {
  const rows = [
    { solutionid: SOLUTION, uniquename: 'FabrikamInspections', friendlyname: 'Fabrikam Inspections', version: '1.0.0.0', ismanaged: false, installedon: '2026-01-10T00:00:00Z', modifiedon: '2026-02-01T00:00:00Z', publisherid: { friendlyname: 'Fabrikam Labs', customizationprefix: 'fab' } },
  ]

  function dataverse(options: { aggregate?: 'ok' | 'fail'; nextLink?: string } = {}) {
    fetchMock.mockImplementation(async (input: string) => {
      const url = String(input)
      if (url.includes('/solutioncomponents')) {
        return options.aggregate === 'fail'
          ? new Response('{}', { status: 400 })
          : Response.json({ value: [{ s: SOLUTION, n: 12 }] })
      }
      return Response.json({ value: rows, ...(options.nextLink ? { '@odata.nextLink': options.nextLink } : {}) })
    })
  }

  it('answers 401, 403 and 400 before any authorization or upstream call', async () => {
    mocks.session = null
    expect((await catalogGet(catalogRequest())).status).toBe(401)
    mocks.session = { user: { email: 'a@fabrikam.example' } }
    mocks.permission = Response.json({ error: 'Forbidden' }, { status: 403 })
    expect((await catalogGet(catalogRequest())).status).toBe(403)
    mocks.permission = null
    expect((await catalogGet(catalogRequest(`tenantId=${TENANT}`))).status).toBe(400)
    expect((await catalogGet(catalogRequest(`tenantId=${TENANT}&environmentId=${ENVIRONMENT}&environmentId=${ENVIRONMENT}`))).status).toBe(400)
    expect((await catalogGet(catalogRequest('tenantId=not-a-guid&environmentId=x'))).status).toBe(400)
    expect(mocks.authorize).not.toHaveBeenCalled()
    expect(mocks.resolve).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('names the missing portal permission and never reaches Dataverse', async () => {
    mocks.authorize.mockRejectedValue(new TenantAccessError('Forbidden', 403, 'portal.read'))
    const response = await catalogGet(catalogRequest())
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'portal_permission_required', requiredPermission: 'portal.read' })
    expect(mocks.resolve).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('fails explicitly for a tenant that cannot use delegated Dataverse access, never using another tenant', async () => {
    mocks.resolve.mockRejectedValue(new TenantAccessError('Environment has no supported Dataverse organization.', 409))
    const response = await catalogGet(catalogRequest())
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'Environment has no supported Dataverse organization.' })
    expect(mocks.resolve).toHaveBeenCalledWith({ tenantId: TENANT, environmentId: ENVIRONMENT })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('lists solutions with publisher, dates and component counts, using only the organization origin and no redirects', async () => {
    dataverse()
    const response = await catalogGet(catalogRequest())
    expect(response.status).toBe(200)
    const catalog = AnalysisCatalogSchema.parse(await response.json())
    expect(catalog).toMatchObject({ complete: true, componentCounts: 'ok' })
    expect(catalog.solutions[0]).toMatchObject({ uniqueName: 'FabrikamInspections', publisher: 'Fabrikam Labs', managed: false, componentCount: 12, installedOn: '2026-01-10T00:00:00Z' })
    for (const call of fetchMock.mock.calls) {
      expect(new URL(String(call[0])).origin).toBe(ORIGIN)
      expect(call[1]).toMatchObject({ redirect: 'error', headers: expect.objectContaining({ Authorization: `Bearer ${TOKEN}` }) })
      expect(call[1].method ?? 'GET').toBe('GET')
    }
  })

  it('reports component counts as unavailable, never zero, when the aggregate is refused', async () => {
    dataverse({ aggregate: 'fail' })
    const catalog = AnalysisCatalogSchema.parse(await (await catalogGet(catalogRequest())).json())
    expect(catalog.componentCounts).toBe('unavailable')
    expect(catalog.solutions[0].componentCount).toBeUndefined()
  })

  it('refuses a continuation link on another host and never sends it the token', async () => {
    dataverse({ nextLink: 'https://attacker.example/api/data/v9.2/solutions?$skiptoken=x' })
    const response = await catalogGet(catalogRequest())
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ code: 'dataverse_unavailable' })
    expect(fetchMock.mock.calls.every((call) => !String(call[0]).includes('attacker.example'))).toBe(true)
  })

  it('does not reveal whether a solution exists: unreadable and missing look the same', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: { message: 'principal user is missing prvReadSolution privilege secret-detail' } }), { status: 403 }))
    const response = await catalogGet(catalogRequest())
    const body = JSON.stringify(await response.json())
    expect(body).not.toContain('prvReadSolution')
    expect(body).not.toContain('secret-detail')
  })
})

describe('run route', () => {
  it('runs the guards in order before authorization or any upstream call', async () => {
    mocks.session = null
    expect((await runPost(post('run', runBody))).status).toBe(401)
    mocks.session = { user: { email: 'a@fabrikam.example' } }
    mocks.csrf = Response.json({ error: 'CSRF' }, { status: 403 })
    expect((await runPost(post('run', runBody))).status).toBe(403)
    mocks.csrf = null
    mocks.permission = Response.json({ error: 'Forbidden' }, { status: 403 })
    expect((await runPost(post('run', runBody))).status).toBe(403)
    mocks.permission = null
    for (const bad of ['{', JSON.stringify({ ...runBody, extra: true }), JSON.stringify({ ...runBody, solutionId: 'nope' }), JSON.stringify({ ...runBody, includePackage: 'yes' }), JSON.stringify({ tenantId: TENANT })]) {
      expect((await runPost(post('run', bad))).status).toBe(400)
    }
    expect(mocks.authorize).not.toHaveBeenCalled()
    expect(mocks.run).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('denies an unauthorized tenant before the pipeline starts', async () => {
    mocks.authorize.mockRejectedValue(new TenantAccessError('Forbidden', 403))
    const response = await runPost(post('run', runBody))
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'You do not have access to this tenant or environment.' })
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('streams stages and then the result', async () => {
    const result = analyzeMetadataOnly({ source: 'dataverse-metadata', fileName: 'x.zip' })
    mocks.run.mockImplementation(async (input: { onStage: (stage: string, detail: string) => void }) => {
      input.onStage('connect', 'Checking access')
      input.onStage('done', 'Analysis complete')
      return result
    })
    const response = await runPost(post('run', runBody))
    expect(response.headers.get('content-type')).toContain('application/x-ndjson')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const lines = await events(response)
    expect(lines.map((line) => line.type)).toEqual(['stage', 'stage', 'result'])
    expect(mocks.run).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT, environmentId: ENVIRONMENT, solutionId: SOLUTION, includePackage: true }))
  })

  it('allows one analysis at a time per user and tenant, then frees the slot', async () => {
    let finish: (value: unknown) => void = () => undefined
    mocks.run.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const first = await runPost(post('run', runBody))
    const second = await runPost(post('run', runBody))
    expect(second.status).toBe(429)
    expect(second.headers.get('retry-after')).toBe('30')
    finish(analyzeMetadataOnly({ source: 'dataverse-metadata', fileName: 'x.zip' }))
    await events(first)
    mocks.run.mockResolvedValueOnce(analyzeMetadataOnly({ source: 'dataverse-metadata', fileName: 'x.zip' }))
    expect((await runPost(post('run', runBody))).status).toBe(200)
  })

  it('maps pipeline failures to safe error events the shared access states understand', async () => {
    const cases: [unknown, number, Record<string, unknown>][] = [
      [new LiveReadError('raw upstream: prvReadSolution missing for user', 404), 403, { code: 'dataverse_role_required' }],
      [new LiveReadError('raw upstream detail', 500), 502, { code: 'dataverse_unavailable' }],
      [new TenantAccessError('Environment has no supported Dataverse organization.', 409), 409, { error: 'Environment has no supported Dataverse organization.' }],
      [new DelegatedAuthRequiredError('consent_required'), 401, { error: 'reauth_required', reason: 'consent_required', consentRequired: true }],
    ]
    for (const [error, status, expected] of cases) {
      resetInflightForTests()
      mocks.run.mockRejectedValueOnce(error)
      const lines = await events(await runPost(post('run', runBody)))
      const failure = lines.find((line) => line.type === 'error')!
      expect(failure.status).toBe(status)
      expect(failure.body).toMatchObject(expected)
      expect(JSON.stringify(failure)).not.toMatch(/raw upstream|prvReadSolution/)
    }
  })

  it('aborts the pipeline when the client goes away and releases the slot', async () => {
    const controller = new AbortController()
    let seen: AbortSignal | undefined
    mocks.run.mockImplementationOnce(async (input: { signal: AbortSignal }) => {
      seen = input.signal
      await new Promise((resolve) => input.signal.addEventListener('abort', resolve))
      throw new Error('aborted')
    })
    const response = await runPost(post('run', runBody, { signal: controller.signal }))
    controller.abort()
    await events(response)
    expect(seen?.aborted).toBe(true)
    mocks.run.mockResolvedValueOnce(analyzeMetadataOnly({ source: 'dataverse-metadata', fileName: 'x.zip' }))
    expect((await runPost(post('run', runBody))).status).toBe(200)
  })
})

describe('AI route', () => {
  const analysis = analyzeMetadataOnly({ source: 'dataverse-metadata', fileName: 'x.zip' }).metadata
  analysis.findings.push(makeFinding('FX-PERF-001', { app: 'Fabrikam Inspections', screen: 'Home' }, { evidence: 'mail alex@fabrikam.example https://fabrikam.sharepoint.example/sites/a' }))
  const body = toAiRequest(analysis, { includeLocations: true, includeEvidence: true })

  it('rejects unknown rules, extra fields and oversized bodies without contacting anything', async () => {
    for (const bad of [{ ...body, rules: [{ ruleId: 'NOPE-1', severity: 'low', confidence: 'low', occurrences: 1 }] }, { ...body, extra: 1 }, { ...body, includeLocations: 'yes' }]) {
      expect((await aiPost(post('ai', bad))).status).toBe(400)
    }
    expect((await aiPost(post('ai', 'x'.repeat(300_000)))).status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.azureToken).not.toHaveBeenCalled()
  })

  it('answers 401 and 403 before reading the body', async () => {
    mocks.session = null
    expect((await aiPost(post('ai', body))).status).toBe(401)
    mocks.session = { user: { email: 'a@fabrikam.example' } }
    mocks.csrf = Response.json({ error: 'CSRF' }, { status: 403 })
    expect((await aiPost(post('ai', body))).status).toBe(403)
    mocks.csrf = null
    mocks.permission = Response.json({ error: 'Forbidden' }, { status: 403 })
    expect((await aiPost(post('ai', body))).status).toBe(403)
  })

  it('fails closed with "AI is not configured" and sends nothing when no endpoint is set', async () => {
    vi.stubEnv('AZURE_ENDPOINT', '')
    const response = await aiPost(post('ai', body))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ notConfigured: true, error: expect.stringContaining('AI is not configured') })
    expect(mocks.azureToken).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('never attaches a token to an unvalidated or GitHub Models host', async () => {
    for (const endpoint of ['https://attacker.example', 'https://models.inference.ai.azure.com', 'http://fab-ai.openai.azure.com']) {
      vi.stubEnv('AZURE_ENDPOINT', endpoint)
      const response = await aiPost(post('ai', body))
      expect(response.status).toBe(503)
    }
    expect(mocks.azureToken).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends only the redacted summary to the configured Azure endpoint and hides upstream error text', async () => {
    vi.stubEnv('AZURE_ENDPOINT', 'https://fab-ai.openai.azure.com')
    vi.stubEnv('AZURE_AI_DEPLOYMENT', 'fixture-model')
    mocks.azureToken.mockResolvedValue('fixture-ai-token')
    fetchMock.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'Start with App.OnStart.' } }], usage: { total_tokens: 42 } }))
    const response = await aiPost(post('ai', body))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ success: true, analysis: 'Start with App.OnStart.', tokensUsed: 42 })
    const [url, init] = fetchMock.mock.calls[0]
    expect(new URL(String(url)).hostname).toBe('fab-ai.openai.azure.com')
    expect(init).toMatchObject({ redirect: 'error', headers: expect.objectContaining({ Authorization: 'Bearer fixture-ai-token' }) })
    const sent = String(init.body)
    expect(sent).not.toMatch(/alex@fabrikam|sharepoint\.example/)
    expect(sent).toContain('FX-PERF-001')

    resetInflightForTests()
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'SECRET-UPSTREAM-DETAIL' } }), { status: 403 }))
    const denied = await aiPost(post('ai', body))
    expect(denied.status).toBe(403)
    expect(JSON.stringify(await denied.json())).not.toContain('SECRET-UPSTREAM-DETAIL')
  })
})
