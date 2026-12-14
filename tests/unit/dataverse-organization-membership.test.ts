import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyAuth: vi.fn(),
  dataverseToken: vi.fn(),
  upstream: vi.fn<typeof fetch>(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/graphClient', () => ({ getDataverseTokenForUser: mocks.dataverseToken }))
vi.mock('@/lib/cache', () => ({
  scopeCacheKey: (key: string) => key,
  cache10min: <T,>(_key: string, load: () => Promise<T>) => load(),
}))

import { NextRequest } from 'next/server'

import { GET } from '@/app/api/power-platform/dataverse/organization/route'
import { ensureEnvDetails } from '@/app/power-platform/environments/services/dataFetchers'

const INSTANCE_URL = 'https://fabrikam.crm.dynamics.com'
const UPSTREAM_TEXT = 'The user is not a member of the organization. Fabrikam secret detail'

function callRoute() {
  return GET(new NextRequest(`http://localhost/api/power-platform/dataverse/organization?instanceUrl=${encodeURIComponent(INSTANCE_URL)}`))
}

describe('organization route: membership signal', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', mocks.upstream)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mocks.verifyAuth.mockResolvedValue({ user: { id: 'user-a', email: 'admin@example.test' } })
    mocks.dataverseToken.mockResolvedValue('synthetic-token-not-a-credential')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('answers 403 with a fixed reason and no upstream text when the caller is not a member', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    mocks.upstream.mockResolvedValue(
      Response.json({ error: { code: '0x80072560', message: UPSTREAM_TEXT } }, { status: 401 }),
    )

    const response = await callRoute()
    const body = await response.json()

    expect(response.status).toBe(403)
    expect(body).toEqual({ error: 'Request failed', reason: 'org_membership_required' })
    expect(JSON.stringify(body)).not.toContain('Fabrikam')
    vi.unstubAllEnvs()
  })

  it('adds no membership reason to other Dataverse failures', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    mocks.upstream.mockResolvedValue(
      Response.json({ error: { code: '0x8004a104', message: 'org is being restored' } }, { status: 500 }),
    )

    const response = await callRoute()
    const body = await response.json()

    expect(response.status).toBe(503)
    expect(body).toEqual({ error: 'Request failed' })
    vi.unstubAllEnvs()
  })
})

describe('ensureEnvDetails: organization access', () => {
  const env = { id: 'env-1', name: 'env-1' }
  const detail = { name: 'env-1', properties: { linkedEnvironmentMetadata: { instanceUrl: INSTANCE_URL } } }

  function install(orgResponse: Response) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/power-platform/dataverse/organization')) return orgResponse
      if (url.includes('/api/power-platform/environments')) return Response.json(detail)
      return new Response('{}', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)
  }

  async function loadOrgData() {
    let state: Record<string, { orgData?: Record<string, unknown> | null }> = {}
    await ensureEnvDetails(env, {}, (updater) => {
      state = updater(state)
    })
    return state['env-1']?.orgData
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('names the missing membership when the route sends the fixed reason', async () => {
    install(Response.json({ error: 'Request failed', reason: 'org_membership_required' }, { status: 403 }))
    expect(await loadOrgData()).toEqual({ accessDenied: true, reason: 'User is not a member of this organization' })
  })

  it('keeps the generic denial for a 403 without the membership reason', async () => {
    install(Response.json({ error: 'Request failed' }, { status: 403 }))
    expect(await loadOrgData()).toEqual({ accessDenied: true, reason: 'Access denied to Dataverse organization' })
  })

  it('does not flag access denied for unrelated failures', async () => {
    install(Response.json({ error: 'Request failed' }, { status: 503 }))
    expect(await loadOrgData()).toBeNull()
  })

  it('loads the organization when the route succeeds', async () => {
    install(Response.json({ version: '9.2.0.1' }))
    expect(await loadOrgData()).toEqual({ version: '9.2.0.1' })
  })
})
