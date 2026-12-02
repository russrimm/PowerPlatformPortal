import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  verifyAuth: vi.fn(), inventory: vi.fn(), bap: vi.fn(), authorize: vi.fn(), inventoryToken: vi.fn(), cacheKey: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/getServerToken', () => ({
  getServerTokens: async () => ({ accessToken: 'test-user-token' }),
}))
vi.mock('@/lib/ppToken', () => ({ getPowerPlatformDelegatedToken: mocks.inventoryToken }))
vi.mock('@/lib/graphClient', () => ({ getBapTokenForUser: mocks.bap }))
vi.mock('@/lib/power-platform/inventoryAccess.server', () => ({
  authorizeInventoryTenant: mocks.authorize,
  UnsupportedInventoryTenantError: class extends Error { readonly status = 409 },
}))
vi.mock('@/lib/dataverseToken', () => ({ getDataverseTokenForUser: vi.fn() }))
vi.mock('@/lib/graphFetch', () => ({ fetchWithRetry: mocks.inventory }))
vi.mock('@/lib/cache', () => ({
  scopeCacheKey: mocks.cacheKey,
  readCachedValue: async () => null,
  writeCachedValue: vi.fn(),
}))
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn() } }))

import { GET } from '@/app/api/power-platform/copilot-studio/agents/route'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { parseApiErrorResponse } from '@/lib/clientApiError'
import { describeAgentListIssues } from '@/lib/copilot-studio/agentListIssues'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { logger } from '@/lib/logger'

const TENANT = '11111111-1111-4111-8111-111111111111'

describe('Copilot Studio agent inventory failures', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyAuth.mockResolvedValue({ user: { email: 'admin@example.test', role: 'admin' } })
    mocks.authorize.mockResolvedValue({ tenantId: TENANT })
    mocks.bap.mockResolvedValue('test-bap-token')
    mocks.inventoryToken.mockResolvedValue('test-inventory-token')
    mocks.cacheKey.mockReturnValue('test-agent-list')
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ value: [] })))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('reports an upstream permission denial as 403 with actionable guidance, not a transient outage', async () => {
    mocks.inventory.mockResolvedValue(Response.json({
      error: { code: 'AccessDenied', message: 'Private upstream diagnostic' },
    }, { status: 403 }))

    const response = await GET(new NextRequest('http://localhost/api/power-platform/copilot-studio/agents'))
    const body = await response.clone().json()
    const displayed = await parseApiErrorResponse(response, 'Copilot Studio agents')

    expect(response.status).toBe(403)
    expect(body.code).toBe('inventory_forbidden')
    expect(body.requiresAdminRole).toBe(true)
    expect(body.error).toMatch(/tenant/i)
    expect(body.error).toMatch(/Power Platform Administrator/)
    expect(body.error).toMatch(/sign out.*back in/i)
    expect(body.error).not.toContain('Try again shortly')
    expect(JSON.stringify(body)).not.toContain('Private upstream diagnostic')
    expect(body.agents).toBeUndefined()
    expect(displayed.message).toMatch(/Power Platform Administrator/)
    expect(displayed.message).toMatch(/sign out.*sign back in/)
  })

  it('keeps a genuine service outage distinct from missing inventory permissions', async () => {
    mocks.inventory.mockResolvedValue(new Response(null, { status: 503 }))

    const response = await GET(new NextRequest('http://localhost/api/power-platform/copilot-studio/agents'))
    const body = await response.json()

    expect(response.status).toBe(502)
    expect(body.code).toBe('inventory_unavailable')
    expect(body.requiresAdminRole).toBeUndefined()
    expect(body.agents).toBeUndefined()
  })

  it('still returns a successfully read empty inventory as complete', async () => {
    mocks.inventory.mockResolvedValue(Response.json({ data: [], count: 0, totalRecords: 0 }))

    const response = await GET(new NextRequest('http://localhost/api/power-platform/copilot-studio/agents'))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.agents).toEqual([])
    expect(body.meta).toEqual({ complete: true, issues: [] })
    const query = JSON.parse(mocks.inventory.mock.calls[0][1].body)
    expect(query.Clauses).toContainEqual({ $type: 'where', FieldName: 'tenantId', Operator: '=~', Values: [JSON.stringify(TENANT)] })
    expect(mocks.authorize).toHaveBeenCalledWith(undefined)
    expect(mocks.cacheKey.mock.calls[0][2]).toMatchObject({ tenantId: TENANT })
  })

  it('rejects rows from another tenant instead of substituting an old home-tenant list', async () => {
    mocks.inventory.mockResolvedValue(Response.json({ data: [{
      tenantId: '22222222-2222-4222-8222-222222222222', agentId: 'agent-a', environmentId: 'env-a',
    }] }))
    const response = await GET(new NextRequest('http://localhost/api/power-platform/copilot-studio/agents'))
    expect(response.status).toBe(502)
    expect((await response.json()).agents).toBeUndefined()
  })

  it('explains the observed BAP consent gap without exposing raw diagnostics or displaying reauth_required', async () => {
    mocks.bap.mockRejectedValue(new DelegatedAuthRequiredError(
      'consent_required', 'AADSTS65001: Private token diagnostic', ['https://service.powerapps.com/.default'],
    ))
    mocks.inventory.mockResolvedValue(Response.json({ data: [] }))
    const response = await GET(new NextRequest('http://localhost/api/power-platform/copilot-studio/agents'))
    const body = await response.clone().json()
    const displayed = await parseApiErrorResponse(response, 'Copilot Studio agents')
    expect(response.status).toBe(401)
    expect(body).toMatchObject({
      error: 'reauth_required', reason: 'consent_required', consentRequired: true,
      requiredScopes: ['https://service.powerapps.com/.default'],
    })
    expect(displayed.kind).toBe('consent')
    expect(displayed.message).toMatch(/administrator.*consent/i)
    expect(displayed.message).toMatch(/Power Apps.*environment discovery/)
    expect(displayed.message).toMatch(/signed-in tenant/)
    expect(displayed.message).not.toContain('reauth_required')
    expect(JSON.stringify(body)).not.toContain('Private token diagnostic')
    expect(body.agents).toBeUndefined()
  })

  it.each(['no_session', 'token_expired', 'invalid_grant'] as const)('offers safe sign-in recovery for %s', async reason => {
    mocks.inventoryToken.mockRejectedValue(new DelegatedAuthRequiredError(reason, 'Private token diagnostic'))
    const response = await GET(new NextRequest('http://localhost/api/power-platform/copilot-studio/agents'))
    const displayed = await parseApiErrorResponse(response.clone(), 'Copilot Studio agents')
    expect(response.status).toBe(401)
    expect(displayed.message).toMatch(/sign out.*sign back in/i)
    expect(displayed.message).not.toContain('Private token diagnostic')
    expect((await response.json()).consentRequired).toBeUndefined()
  })

  it('distinguishes an MFA step-up from consent and session expiry', async () => {
    mocks.inventoryToken.mockRejectedValue(new DelegatedAuthRequiredError('obo_failed', 'AADSTS50076: Private token diagnostic'))
    const response = await GET(new NextRequest('http://localhost/api/power-platform/copilot-studio/agents'))
    const body = await response.clone().json()
    expect(response.status).toBe(401)
    expect(body.interactionRequired).toBe(true)
    expect(body.consentRequired).toBeUndefined()
    expect((await parseApiErrorResponse(response, 'Copilot Studio agents')).message).toMatch(/MFA/)
    expect(JSON.stringify(body)).not.toContain('Private token diagnostic')
  })

  it('preserves an upstream MFA challenge as interactive recovery, not an outage or an empty list', async () => {
    mocks.inventory.mockResolvedValue(new Response('S2S33107 AADSTS50076 private diagnostic', { status: 400 }))
    const response = await GET(new NextRequest('http://localhost/api/power-platform/copilot-studio/agents'))
    const body = await response.clone().json()
    expect(response.status).toBe(401)
    expect(body.interactionRequired).toBe(true)
    expect(body.agents).toBeUndefined()
    expect((await parseApiErrorResponse(response, 'Copilot Studio agents')).message).toMatch(/MFA/)
    expect(JSON.stringify(body)).not.toContain('private diagnostic')
  })

  it('does not make token or inventory requests for an unsupported tenant selection', async () => {
    mocks.authorize.mockRejectedValue(Object.assign(new Error('Unsupported tenant'), { status: 409 }))
    const response = await GET(new NextRequest('http://localhost/api/power-platform/copilot-studio/agents'))
    expect(response.status).toBe(409)
    expect(mocks.inventoryToken).not.toHaveBeenCalled()
    expect(mocks.inventory).not.toHaveBeenCalled()
  })

  it.each([
    ['consent_required', 'consent_required'],
    ['token_expired', 'reauth_required'],
  ] as const)('reports a Dataverse %s failure as %s and words the guidance to match', async (reason, code) => {
    mocks.inventory.mockResolvedValue(Response.json({ data: [{
      tenantId: TENANT, agentId: 'agent-a', agentName: 'Agent A', environmentId: 'env-a',
    }] }))
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ value: [{
      name: 'env-a',
      properties: { displayName: 'Dev', linkedEnvironmentMetadata: { instanceUrl: 'https://org00000000.crm.dynamics.com' } },
    }] })))
    vi.mocked(getDataverseTokenForUser).mockRejectedValue(new DelegatedAuthRequiredError(reason, 'AADSTS65001: Private token diagnostic'))

    const response = await GET(new NextRequest('http://localhost/api/power-platform/copilot-studio/agents'))
    const body = await response.json()
    const guidance = describeAgentListIssues(body.meta).join(' ')

    expect(response.status).toBe(200)
    expect(body.agents).toHaveLength(1)
    expect(body.meta.issues).toEqual([{ scope: 'dataverse', code, environmentId: 'env-a', environmentName: 'Dev' }])
    expect(JSON.stringify(body)).not.toContain('Private token diagnostic')
    if (code === 'consent_required') {
      expect(guidance).toMatch(/Dev need administrator consent/)
      expect(guidance).toMatch(/user_impersonation/)
      expect(guidance).not.toMatch(/Sign in again to load/)
    } else {
      expect(guidance).toBe('Sign in again to load Dataverse details for Dev.')
    }
  })

  describe('conversation transcript read', () => {
    const DATAVERSE_DENIAL = {
      error: {
        code: '0x80040220',
        message: 'Principal user (Id=00000000-0000-0000-0000-000000000000) is missing prvReadconversationtranscript privilege.',
      },
    }

    function stubDataverse(transcripts: () => Response | Promise<Response>) {
      mocks.inventory.mockResolvedValue(Response.json({ data: [{
        tenantId: TENANT, agentId: 'agent-a', agentName: 'Agent A', environmentId: 'env-a',
      }] }))
      vi.mocked(getDataverseTokenForUser).mockResolvedValue('test-dataverse-token')
      vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
        const url = String(input)
        if (url.includes('api.bap.microsoft.com')) {
          return Response.json({ value: [{
            name: 'env-a',
            properties: { displayName: 'Dev', linkedEnvironmentMetadata: { instanceUrl: 'https://org00000000.crm.dynamics.com' } },
          }] })
        }
        if (url.includes('/conversationtranscripts')) return transcripts()
        return Response.json({ value: [{ botid: 'agent-a', name: 'Agent A' }] })
      }))
    }

    async function readAgents() {
      const response = await GET(new NextRequest('http://localhost/api/power-platform/copilot-studio/agents'))
      return { response, body: await response.json() }
    }

    it('names the missing role for a 403 without exposing the Dataverse message', async () => {
      stubDataverse(() => Response.json(DATAVERSE_DENIAL, { status: 403 }))
      const { response, body } = await readAgents()
      const guidance = describeAgentListIssues(body.meta)

      expect(response.status).toBe(200)
      expect(body.meta).toEqual({
        complete: false,
        issues: [{ scope: 'transcripts', code: 'forbidden', environmentId: 'env-a', environmentName: 'Dev' }],
      })
      expect(body.agents[0]).toMatchObject({ transcriptCount30d: null, transcriptsByDay: null })
      expect(guidance).toEqual([
        expect.stringMatching(/no read access to conversation transcripts in Dev.*Bot Transcript Viewer security role/),
      ])
      expect(JSON.stringify(body)).not.toContain('prvReadconversationtranscript')
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('transcripts read failed (403 0x80040220)'))
    })

    it('asks for a new sign-in on a 401', async () => {
      stubDataverse(() => new Response('{}', { status: 401 }))
      const { body } = await readAgents()
      expect(body.meta.issues).toEqual([{ scope: 'transcripts', code: 'reauth_required', environmentId: 'env-a', environmentName: 'Dev' }])
      expect(describeAgentListIssues(body.meta)).toEqual(['Sign in again to load conversation counts for Dev.'])
    })

    it('stays quiet for an environment without the transcript table', async () => {
      stubDataverse(() => new Response('{}', { status: 404 }))
      const { body } = await readAgents()
      expect(body.meta).toEqual({ complete: true, issues: [] })
      expect(body.agents[0].transcriptCount30d).toBeNull()
    })

    it.each([
      ['a 400', () => new Response('{}', { status: 400 })],
      ['a network failure', () => { throw new TypeError('fetch failed') }],
    ])('keeps %s as a generic unavailable state', async (_label, transcripts) => {
      stubDataverse(transcripts)
      const { body } = await readAgents()
      expect(body.meta.issues).toEqual([{ scope: 'transcripts', code: 'unavailable', environmentId: 'env-a', environmentName: 'Dev' }])
      expect(describeAgentListIssues(body.meta)).toEqual([
        expect.stringMatching(/Conversation counts for Dev could not be read because Dataverse returned an error or did not respond/),
      ])
    })

    it('still counts readable transcripts without reporting an issue', async () => {
      stubDataverse(() => Response.json({ value: [{ _bot_conversationtranscriptid_value: 'agent-a', createdon: new Date().toISOString() }] }))
      const { body } = await readAgents()
      expect(body.meta).toEqual({ complete: true, issues: [] })
      expect(body.agents[0]).toMatchObject({ transcriptCount30d: 1, transcriptCountTruncated: false })
    })
  })
})
