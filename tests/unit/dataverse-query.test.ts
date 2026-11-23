import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const state = vi.hoisted(() => ({ authenticated: true }))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: async () => state.authenticated ? { user: { role: 'viewer' } } : null,
  UNAUTHORIZED_RESPONSE: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/dataverseToken', () => ({
  getDataverseTokenForUser: async () => 'private-delegated-token',
}))
vi.mock('server-only', () => ({}))

import { GET } from '@/app/api/power-platform/dataverse/query/route'

const instanceUrl = 'https://example.crm.dynamics.com'
function request(extra: Record<string, string> = {}) {
  const query = new URLSearchParams({ instanceUrl, entitySet: 'accounts', ...extra })
  return new NextRequest(`http://localhost:3100/api/power-platform/dataverse/query?${query}`)
}

describe('Dataverse query boundary', () => {
  beforeEach(() => {
    state.authenticated = true
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ value: [{ name: 'Example' }] })))
  })

  it('requires authentication before reading tenant data', async () => {
    state.authenticated = false
    expect((await GET(request())).status).toBe(401)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not expose delegated credentials in debug responses', async () => {
    const response = await GET(request({ debug: 'true' }))
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain('private-delegated-token')
    expect(text).not.toContain('Bearer ')
    expect(JSON.parse(text).debugInfo.valueLength).toBe(1)
  })

  it.each([
    `${instanceUrl}.attacker.example/api/data/v9.2/accounts`,
    `${instanceUrl}@attacker.example/api/data/v9.2/accounts`,
    'https://user:password@example.crm.dynamics.com/api/data/v9.2/accounts',
    `${instanceUrl}/api/data/v9.2/contacts`,
    `${instanceUrl}/outside`,
  ])('rejects a continuation outside the selected collection: %s', async next => {
    const response = await GET(request({ next: Buffer.from(next).toString('base64') }))
    expect(response.status).toBe(400)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('retains the selected collection continuation and refuses redirects', async () => {
    const next = `${instanceUrl}/api/data/v9.2/accounts?$skiptoken=opaque`
    const response = await GET(request({ next: Buffer.from(next).toString('base64') }))
    expect(response.status).toBe(200)
    expect(fetch).toHaveBeenCalledWith(next, expect.objectContaining({ redirect: 'error' }))
    expect((await response.json()).value).toEqual([{ name: 'Example' }])
  })

  it('does not represent a malformed provider response as an empty collection', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Gateway error</html>')))
    expect((await GET(request())).status).toBe(502)
  })
})
