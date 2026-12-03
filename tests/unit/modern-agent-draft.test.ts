/**
 * Optional "draft the details for me". FIXTURES: the AI service is a mocked
 * fetch; no real Azure endpoint is called. The point under test is where the
 * content and the delegated token may go, and that nothing is sent without
 * a configured, validated endpoint.
 */
import { NextRequest } from 'next/server'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const TOKEN = 'cognitive-services-token-that-must-not-leak'
const mocks = vi.hoisted(() => ({
  verifyAuth: vi.fn(), requirePermission: vi.fn(), requireCsrf: vi.fn(), authorizeTenant: vi.fn(), accountTenant: vi.fn(),
  rateLimit: vi.fn(), cognitiveToken: vi.fn(),
  TenantAccessError: class TenantAccessError extends Error { constructor(m: string, readonly status: number) { super(m) } },
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth, requirePermission: mocks.requirePermission, requireCsrf: mocks.requireCsrf,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
  reauthRequiredResponse: () => Response.json({ error: 'reauth_required' }, { status: 401 }),
}))
vi.mock('@/lib/dal/authorized-tenant', () => ({ authorizeTenant: mocks.authorizeTenant, TenantAccessError: mocks.TenantAccessError }))
vi.mock('@/lib/accountTenant', () => ({ requireAccountTenantId: mocks.accountTenant }))
vi.mock('@/lib/rateLimiter', () => ({ checkRateLimit: mocks.rateLimit }))
vi.mock('@/lib/graphClient', () => ({ getCognitiveServicesTokenForUser: mocks.cognitiveToken }))

const fetchMock = vi.fn()
const body = { displayName: 'Support helper', purpose: 'Help Fabrikam Labs staff reset VPN access.', preset: 'support' }
const request = (payload: unknown = body) => new NextRequest('https://portal.example.test/api/power-platform/copilot-studio/modern-agent/draft', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
})
const goodDraft = {
  audience: 'Staff who cannot connect to the VPN.', instructions: 'Ask what error they see, then give one step at a time.',
  boundaries: 'Never ask for passwords.', escalation: 'Hand off to the help desk after two failed attempts.',
  acceptance: '1. A VPN reset request is answered with steps.',
}
const aiResponse = (content: unknown) => Response.json({ choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] })

let POST: typeof import('@/app/api/power-platform/copilot-studio/modern-agent/draft/route').POST
beforeAll(async () => { ;({ POST } = await import('@/app/api/power-platform/copilot-studio/modern-agent/draft/route')) }, 90_000)

beforeEach(() => {
  for (const mock of [mocks.verifyAuth, mocks.requirePermission, mocks.requireCsrf, mocks.authorizeTenant, mocks.accountTenant, mocks.rateLimit, mocks.cognitiveToken, fetchMock]) mock.mockReset()
  mocks.verifyAuth.mockResolvedValue({ user: { email: 'user@example.test' } })
  mocks.requirePermission.mockReturnValue(null)
  mocks.requireCsrf.mockReturnValue(null)
  mocks.authorizeTenant.mockResolvedValue({ tenantId: 't1', userId: 'user@example.test' })
  mocks.accountTenant.mockResolvedValue('t1')
  mocks.rateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 })
  mocks.cognitiveToken.mockResolvedValue(TOKEN)
  vi.stubGlobal('fetch', fetchMock)
  vi.stubEnv('AZURE_ENDPOINT', 'https://fabrikam-ai.openai.azure.com')
  vi.stubEnv('AZURE_AI_DEPLOYMENT', 'gpt-fixture')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

describe('modern agent draft', () => {
  it('fails closed with an AI-not-configured state and sends nothing when no endpoint is set', async () => {
    vi.stubEnv('AZURE_ENDPOINT', '')
    const response = await POST(request())
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ code: 'ai_not_configured' })
    expect(mocks.cognitiveToken).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    'https://attacker.example',
    'https://fabrikam-ai.openai.azure.com.attacker.example',
    'http://fabrikam-ai.openai.azure.com',
    'https://user:pw@fabrikam-ai.openai.azure.com',
  ])('refuses the endpoint %s before requesting a token or sending content', async endpoint => {
    vi.stubEnv('AZURE_ENDPOINT', endpoint)
    const response = await POST(request())
    expect(response.status).toBe(503)
    expect(mocks.cognitiveToken).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does nothing for an unauthenticated or unauthorized caller', async () => {
    mocks.verifyAuth.mockResolvedValue(null)
    expect((await POST(request())).status).toBe(401)
    mocks.verifyAuth.mockResolvedValue({ user: { email: 'user@example.test' } })
    mocks.requireCsrf.mockReturnValue(Response.json({ error: 'CSRF' }, { status: 403 }))
    expect((await POST(request())).status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends only the name and purpose, only to the validated host, and returns a draft to review', async () => {
    fetchMock.mockResolvedValue(aiResponse(goodDraft))
    const response = await POST(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ draft: goodDraft })
    const [url, init] = fetchMock.mock.calls[0]!
    expect(new URL(url).host).toBe('fabrikam-ai.openai.azure.com')
    expect(init.redirect).toBe('error')
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`)
    const sent = JSON.stringify(JSON.parse(init.body))
    expect(sent).toContain('Support helper')
    expect(sent).toContain('reset VPN access')
    expect(sent).not.toMatch(/instanceUrl|environment|owner|crm\.dynamics/i)
  })

  it('rejects an unusable or unsafe draft instead of passing it on', async () => {
    fetchMock.mockResolvedValue(aiResponse({ ...goodDraft, instructions: 'Open <script>alert(1)</script> first.' }))
    const unsafe = await POST(request())
    expect(unsafe.status).toBe(502)
    expect(await unsafe.json()).toMatchObject({ code: 'ai_unusable' })
    fetchMock.mockResolvedValue(aiResponse('not json at all'))
    expect((await POST(request())).status).toBe(502)
  })

  it('reports an AI failure without echoing the upstream body', async () => {
    fetchMock.mockResolvedValue(new Response('{"error":"raw upstream text"}', { status: 500 }))
    const response = await POST(request())
    const text = await response.text()
    expect(response.status).toBe(502)
    expect(text).not.toContain('raw upstream text')
    expect(JSON.parse(text)).toMatchObject({ code: 'ai_failed' })
  })

  it('requires a name and a purpose', async () => {
    expect((await POST(request({ displayName: '', purpose: '', preset: 'general' }))).status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
