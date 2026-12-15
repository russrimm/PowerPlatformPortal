import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ verifyAuth: vi.fn(), token: vi.fn(), fetch: vi.fn() }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth,
  requirePermission: () => null,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/dataverseToken', () => ({ getDataverseTokenForUser: mocks.token }))
vi.mock('@/lib/securityAudit', () => ({ logSensitiveActionSuccess: vi.fn(), logSensitiveActionFailure: vi.fn() }))
vi.mock('@/lib/rbac', () => ({ getRoleFromSession: () => 'admin' }))
vi.mock('@/lib/dataverse/teamRoles', () => ({ getTeamSummary: vi.fn(), isEntraGroupTeam: () => false }))
vi.mock('@/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { NextRequest } from 'next/server'

import { GET } from '@/app/api/power-platform/dataverse/teams/members/route'

const ORG = 'https://fabrikam.crm.dynamics.com'
const TEAM = '11111111-1111-4111-8111-111111111111'
const call = (query: string) =>
  GET(new NextRequest(`http://localhost/api/power-platform/dataverse/teams/members?instanceUrl=${encodeURIComponent(ORG)}&${query}`))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', mocks.fetch)
  mocks.verifyAuth.mockResolvedValue({ user: { id: 'user-a', email: 'admin@example.test' } })
  mocks.token.mockResolvedValue('synthetic-token-not-a-credential')
})

describe('Dataverse team members list', () => {
  it.each([
    ['a missing team ID', ''],
    ['a team ID that is not a GUID', 'teamId=../systemusers'],
    ['a team ID that escapes the path', `teamId=${TEAM})/x(`],
    ['a page size above the Dataverse ceiling', `teamId=${TEAM}&$top=5001`],
    ['a non-numeric page size', `teamId=${TEAM}&$top=abc`],
  ])('rejects %s before any token or Dataverse call', async (_name, query) => {
    const response = await call(query)
    expect(response.status).toBe(400)
    expect(mocks.token).not.toHaveBeenCalled()
    expect(mocks.fetch).not.toHaveBeenCalled()
  })

  it('reads the membership of a valid team with the caller token', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ value: [{ systemuserid: '22222222-2222-4222-8222-222222222222' }] }))
    const response = await call(`teamId=${TEAM}&$top=50`)
    expect(response.status).toBe(200)
    const url = String(mocks.fetch.mock.calls[0][0])
    expect(url).toContain(`/api/data/v9.2/teams(${TEAM})/teammembership_association?`)
    expect(url).toContain('%24top=50')
  })

  it('does not return the Dataverse error body to the browser', async () => {
    mocks.fetch.mockResolvedValueOnce(Response.json({ error: { message: 'Principal alex@fabrikam.example is missing a privilege' } }, { status: 403 }))
    const response = await call(`teamId=${TEAM}`)
    expect(response.status).toBe(403)
    const text = JSON.stringify(await response.json())
    expect(text).not.toContain('alex@fabrikam.example')
    expect(text).toContain('Dataverse API error')
  })
})
