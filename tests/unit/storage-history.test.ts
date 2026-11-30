import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TENANT_A = '11111111-1111-4111-8111-111111111111'
const TENANT_B = '22222222-2222-4222-8222-222222222222'

const state = vi.hoisted(() => ({ tenant: '', signedIn: true, role: 'write' as 'read' | 'write' }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: async () => (state.signedIn ? { user: { email: 'admin@example.test' } } : null),
  requirePermission: () => (state.role === 'write' ? null : new Response(null, { status: 403 })),
  UNAUTHORIZED_RESPONSE: () => new Response(null, { status: 401 }),
}))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  authorizeTenant: async () => ({ tenantId: state.tenant, userId: 'admin@example.test' }),
  TenantAccessError: class TenantAccessError extends Error {
    constructor(message: string, readonly status: number) { super(message) }
  },
}))
vi.mock('@/lib/securityAudit', () => ({
  logSensitiveActionSuccess: vi.fn(),
  logSensitiveActionFailure: vi.fn(),
}))

import { GET, POST } from '@/app/api/power-platform/storage-history/route'

const today = new Date().toISOString().split('T')[0]

function post(snapshots: unknown[]) {
  return POST(new NextRequest('https://portal.example.test/api/power-platform/storage-history', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ snapshots }),
  }))
}

function get(query = '') {
  return GET(new NextRequest(`https://portal.example.test/api/power-platform/storage-history${query}`))
}

describe('storage history is scoped to the signed-in tenant', () => {
  let directory: string

  beforeEach(() => {
    directory = mkdtempSync(path.join(os.tmpdir(), 'storage-history-test-'))
    vi.stubEnv('PORTAL_STORAGE_HISTORY_DIR', directory)
    state.tenant = TENANT_A
    state.signedIn = true
    state.role = 'write'
  })

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true })
  })

  it('does not show one tenant the snapshots another tenant recorded', async () => {
    const saved = await post([{ envId: 'env-1', envName: 'Contoso Production', database: 10, log: 2, file: 5 }])
    expect(saved.status).toBe(200)

    const own = await (await get()).json()
    expect(own.environments['env-1']).toEqual([
      { date: today, envName: 'Contoso Production', database: 10, log: 2, file: 5 },
    ])

    state.tenant = TENANT_B
    expect(await (await get()).json()).toEqual({ environments: {} })
    expect(await (await get('?envId=env-1')).json()).toEqual({ envId: 'env-1', data: [] })

    await post([{ envId: 'env-1', envName: 'Fabrikam', database: 99, log: 1, file: 1 }])
    state.tenant = TENANT_A
    const afterOther = await (await get('?envId=env-1')).json()
    expect(afterOther.data).toEqual([{ date: today, envName: 'Contoso Production', database: 10, log: 2, file: 5 }])
  })

  it('keeps each tenant in its own directory', async () => {
    await post([{ envId: 'env-1', database: 1 }])
    state.tenant = TENANT_B
    await post([{ envId: 'env-1', database: 2 }])
    expect(readdirSync(directory).sort()).toEqual([TENANT_A, TENANT_B])
  })

  it('ignores keys that could replace built-in object members instead of failing the request', async () => {
    const response = await post([
      { envId: '__proto__', database: 1 },
      { envId: 'constructor', database: 1 },
      { envId: 'env-1', database: 3 },
    ])
    expect(response.status).toBe(200)
    const stored = await (await get()).json()
    expect(Object.keys(stored.environments)).toEqual(['env-1'])
  })

  it('treats a non-numeric day window as the default instead of hiding every record', async () => {
    await post([{ envId: 'env-1', database: 1 }])
    const body = await (await get('?envId=env-1&days=abc')).json()
    expect(body.data).toHaveLength(1)
  })

  it('still requires a signed-in caller and write permission to record', async () => {
    state.signedIn = false
    expect((await get()).status).toBe(401)
    expect((await post([{ envId: 'env-1' }])).status).toBe(401)
    state.signedIn = true
    state.role = 'read'
    expect((await post([{ envId: 'env-1' }])).status).toBe(403)
  })
})
