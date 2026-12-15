import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ verifyAuth: vi.fn(), token: vi.fn(), audit: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  hasPermissionForSession: () => true,
  requireCsrf: () => null,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
  FORBIDDEN_RESPONSE: () => Response.json({ error: 'Forbidden' }, { status: 403 }),
  reauthRequiredResponse: () => Response.json({ error: 'reauth_required' }, { status: 401 }),
  createErrorResponse: (message: string, status: number) => Response.json({ error: message }, { status }),
}))
vi.mock('@/lib/graphClient', () => ({ getGraphClientForUser: vi.fn() }))
vi.mock('@/lib/dataverseDelegated', () => ({ getUserDataverseToken: mocks.token }))
vi.mock('@/lib/securityAudit', () => ({ logSensitiveAction: mocks.audit }))
vi.mock('@/lib/cache', () => ({
  scopeCacheKey: (prefix: string) => prefix,
  keyForRefresh: async (key: string) => key,
  isRefreshRequest: (request: { url: string }) => new URL(request.url).searchParams.get('refresh') === 'true',
  cache5min: <T,>(_key: string, load: () => Promise<T>) => load(),
}))

import { POST } from '@/app/api/power-platform/copilot-studio/analytics/route'

const BOT = '00000000-0000-4000-8000-0000000000b1'
const ORG = 'https://fabrikam-dev.crm.dynamics.com'

const call = (body: unknown = { instanceUrl: ORG, botId: BOT, windowDays: 30 }) =>
  POST(new Request('http://localhost/api/power-platform/copilot-studio/analytics', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }))

function stubDataverse(handler: (url: string) => Response) {
  const urls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = decodeURIComponent(String(input))
    urls.push(url)
    return handler(url)
  }))
  return urls
}

describe('Copilot Studio analytics route', () => {
  beforeEach(() => {
    mocks.verifyAuth.mockResolvedValue({ user: { id: 'user-a', email: 'user.a@example.test' } })
    mocks.token.mockResolvedValue('test-dataverse-token')
    mocks.audit.mockResolvedValue(undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('returns analytics with a sampling disclosure and the retention summary', async () => {
    const urls = stubDataverse((url) => {
      if (url.includes('/asyncoperations')) return Response.json({ value: [] })
      return Response.json({ value: [], '@odata.count': 0 })
    })

    const response = await call()
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.sampling).toMatchObject({ rowsRead: 0, truncated: false, stopReason: 'exhausted' })
    expect(body.retention).toMatchObject({ status: 'ok', jobFound: false })
    expect(body.analytics.quality).toBeDefined()
    expect(urls.every((url) => url.startsWith(`${ORG}/api/data/v9.2/`))).toBe(true)
    // The read filters on the conversation start and skips deactivated rows.
    expect(urls.find((url) => url.includes('$count=true'))).toMatch(/conversationstarttime ge .* and statecode eq 0/)
  })

  it('checks the caller can read transcripts first and answers a missing role with the shared role code', async () => {
    stubDataverse(() => Response.json({ error: { code: '0x80040220', message: 'Principal user alex@contoso.example is missing prvRead' } }, { status: 403 }))

    const response = await call()
    const body = await response.json()

    expect(response.status).toBe(403)
    expect(body).toMatchObject({ code: 'dataverse_role_required', requiredRole: 'Bot Transcript Viewer' })
    expect(JSON.stringify(body)).not.toMatch(/alex@|prvRead/)
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ resultStatus: 'failure' }))
  })

  it('says an environment without the transcript table has none, instead of an error', async () => {
    stubDataverse(() => new Response('', { status: 404 }))

    const response = await call()
    expect(response.status).toBe(404)
    expect((await response.json()).code).toBe('transcripts_unavailable')
  })

  it('rejects a body that is not a Dataverse organization and an agent GUID', async () => {
    mocks.token.mockClear()
    const response = await call({ instanceUrl: 'https://evil.example.test', botId: 'not-a-guid' })
    expect(response.status).toBe(400)
    expect(mocks.token).not.toHaveBeenCalled()
  })
})
