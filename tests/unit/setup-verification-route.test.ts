import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  process.env.AUTH_URL = 'https://portal.example.test'
  process.env.AUTH_COOKIE_NAMESPACE = 'power-platform-portal'
  process.env.NEXT_PUBLIC_AUTH_COOKIE_NAMESPACE = 'power-platform-portal'
  return { auth: vi.fn(), authorizeTenant: vi.fn(), run: vi.fn(), deps: vi.fn() }
})

vi.mock('server-only', () => ({}))
// The real api-auth and CSRF guards run; only the session source and what happens after authorization are replaced.
vi.mock('@/lib/auth', () => ({ auth: mocks.auth }))
vi.mock('@/lib/dal/tenant-context', () => ({ getRequestedTenantId: async () => null }))
vi.mock('@/lib/graphClient', () => ({ getGraphClientForUser: vi.fn() }))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  authorizeTenant: mocks.authorizeTenant,
  TenantAccessError: class TenantAccessError extends Error {
    constructor(message: string, readonly status: number, readonly requiredPermission?: string) {
      super(message)
      this.name = 'TenantAccessError'
    }
  },
}))
vi.mock('@/lib/setupVerification/runner', () => ({ runSetupVerification: mocks.run }))
vi.mock('@/lib/setupVerification/server', () => ({ createServerDeps: mocks.deps }))

import { GET, POST } from '@/app/api/admin/setup-verification/route'
import * as route from '@/app/api/admin/setup-verification/route'
import { getCsrfCookieCandidates } from '@/lib/authCookies'
import { _resetRunGuardForTests, MIN_INTERVAL_MS, STALE_RUN_MS, beginRun } from '@/lib/setupVerification/runGuard'
import { TenantAccessError } from '@/lib/dal/authorized-tenant'
import { SENTINEL } from '../support/setupVerificationFixtures'

const URL_ = 'https://portal.example.test/api/admin/setup-verification'
const report = { version: 1, summary: { overall: 'passed', passed: 1, automated: 1 }, probes: [], limits: [] }

function post(headers: Record<string, string> = {}, query = '') {
  const cookie = `${getCsrfCookieCandidates()[0]}=csrf-token|signature`
  return new NextRequest(`${URL_}${query}`, {
    method: 'POST',
    headers: { origin: 'https://portal.example.test', cookie, 'x-csrf-token': 'csrf-token', ...headers },
  })
}

const signedInAs = (role: 'admin' | 'operator' | 'viewer', email = `${role}@example.test`) =>
  mocks.auth.mockResolvedValue({ user: { email, role } })

function expectNothingRan() {
  expect(mocks.authorizeTenant).not.toHaveBeenCalled()
  expect(mocks.deps).not.toHaveBeenCalled()
  expect(mocks.run).not.toHaveBeenCalled()
}

beforeEach(() => {
  _resetRunGuardForTests()
  mocks.auth.mockReset()
  mocks.authorizeTenant.mockReset().mockImplementation(async () => ({ tenantId: SENTINEL.tenant, userId: 'admin@example.test' }))
  mocks.deps.mockReset().mockReturnValue({ deps: true })
  mocks.run.mockReset().mockResolvedValue(report)
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
})

describe('POST /api/admin/setup-verification: authorization comes before any probe', () => {
  it('rejects a signed-out caller with 401', async () => {
    mocks.auth.mockResolvedValue(null)
    const response = await POST(post())
    expect(response.status).toBe(401)
    expectNothingRan()
  })

  it('rejects a session with an error as signed out', async () => {
    mocks.auth.mockResolvedValue({ user: { email: 'admin@example.test', role: 'admin' }, error: 'RefreshTokenError' })
    expect((await POST(post())).status).toBe(401)
    expectNothingRan()
  })

  it.each(['viewer', 'operator'] as const)('rejects a %s with 403 and names the missing permission, before any CSRF or tenant check', async role => {
    signedInAs(role)
    const response = await POST(post({ 'x-csrf-token': '' }))
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'portal_permission_required', requiredPermission: 'rbac.manage' })
    expectNothingRan()
  })

  it('requires the CSRF token and the same origin, so another site cannot trigger a run', async () => {
    signedInAs('admin')
    const missing = await POST(post({ 'x-csrf-token': '' }))
    expect(missing.status).toBe(403)
    expect(await missing.json()).toMatchObject({ reason: 'missing-token' })
    const foreign = await POST(post({ origin: 'https://attacker.example' }))
    expect(foreign.status).toBe(403)
    expect(await foreign.json()).toMatchObject({ reason: 'origin-mismatch' })
    const noOrigin = await POST(new NextRequest(URL_, { method: 'POST' }))
    expect(noOrigin.status).toBe(403)
    expectNothingRan()
  })

  it('asks the tenant helper for the permission itself, never for a tenant the request names', async () => {
    signedInAs('admin')
    await POST(post({}, `?tenant=${SENTINEL.secondaryTenant}`))
    expect(mocks.authorizeTenant).toHaveBeenCalledTimes(1)
    expect(mocks.authorizeTenant).toHaveBeenCalledWith('rbac.manage')
  })

  it('refuses a tenant the caller is not authorized for, without running a probe', async () => {
    signedInAs('admin')
    mocks.authorizeTenant.mockRejectedValue(new TenantAccessError('Invalid or unavailable tenant', 403))
    const response = await POST(post())
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'Forbidden', code: 'tenant_not_authorized' })
    expect(mocks.deps).not.toHaveBeenCalled()
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('names the permission when the caller\'s role in the selected tenant lacks it', async () => {
    signedInAs('admin')
    mocks.authorizeTenant.mockRejectedValue(new TenantAccessError('Forbidden', 403, 'rbac.manage'))
    const response = await POST(post())
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'portal_permission_required', requiredPermission: 'rbac.manage' })
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('treats a tenant check that finds no session as signed out', async () => {
    signedInAs('admin')
    mocks.authorizeTenant.mockRejectedValue(new TenantAccessError('Unauthorized', 401))
    expect((await POST(post())).status).toBe(401)
    expect(mocks.run).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/setup-verification: running', () => {
  it('runs once for an administrator, scoped to the authorized tenant, and returns the report uncached', async () => {
    signedInAs('admin')
    const response = await POST(post())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(report)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(mocks.deps).toHaveBeenCalledWith({ selectedTenantId: SENTINEL.tenant })
    expect(mocks.run).toHaveBeenCalledTimes(1)
  })

  it('refuses a second run while one is in progress', async () => {
    signedInAs('admin')
    let finish: (value: unknown) => void = () => undefined
    mocks.run.mockReturnValue(new Promise(resolve => { finish = resolve }))
    const first = POST(post())
    await vi.waitFor(() => expect(mocks.run).toHaveBeenCalledTimes(1))
    mocks.authorizeTenant.mockImplementation(async () => ({ tenantId: SENTINEL.secondaryTenant, userId: 'other@example.test' }))
    const second = await POST(post())
    expect(second.status).toBe(429)
    expect(await second.json()).toMatchObject({ code: 'run_in_progress' })
    expect(Number(second.headers.get('retry-after'))).toBeGreaterThan(0)
    finish(report)
    expect((await first).status).toBe(200)
    expect(mocks.run).toHaveBeenCalledTimes(1)
  })

  it('refuses a repeat run from the same administrator and tenant for a short while', async () => {
    signedInAs('admin')
    expect((await POST(post())).status).toBe(200)
    const again = await POST(post())
    expect(again.status).toBe(429)
    expect(await again.json()).toMatchObject({ code: 'too_soon' })
    expect(Number(again.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(mocks.run).toHaveBeenCalledTimes(1)
    // Someone else is not held up by this administrator's interval.
    mocks.authorizeTenant.mockImplementation(async () => ({ tenantId: SENTINEL.tenant, userId: 'second-admin@example.test' }))
    expect((await POST(post())).status).toBe(200)
  })

  it('frees the run slot when a run fails, and answers with a generic message', async () => {
    signedInAs('admin')
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mocks.run.mockRejectedValue(new Error(`connect to ${SENTINEL.redisUrl} failed ${SENTINEL.rawError}`))
    const failed = await POST(post())
    expect(failed.status).toBe(500)
    const text = JSON.stringify(await failed.json()) + JSON.stringify(spy.mock.calls)
    expect(text).not.toContain('SENTINEL')
    expect(text).not.toContain('AADSTS')
    mocks.authorizeTenant.mockImplementation(async () => ({ tenantId: SENTINEL.tenant, userId: 'second-admin@example.test' }))
    mocks.run.mockResolvedValue(report)
    expect((await POST(post())).status).toBe(200)
  })

  it('answers a tenant check that fails unexpectedly with a generic message', async () => {
    signedInAs('admin')
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mocks.authorizeTenant.mockRejectedValue(new Error(SENTINEL.redisUrl))
    const response = await POST(post())
    expect(response.status).toBe(500)
    expect(JSON.stringify(await response.json()) + JSON.stringify(spy.mock.calls)).not.toContain('SENTINEL')
    expect(mocks.run).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/setup-verification', () => {
  it('rejects a signed-out caller and any role below administrator, and runs nothing', async () => {
    mocks.auth.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
    signedInAs('operator')
    expect((await GET()).status).toBe(403)
    expectNothingRan()
  })

  it('returns the fixed catalog to an administrator without running a probe', async () => {
    signedInAs('admin')
    const response = await GET()
    expect(response.status).toBe(200)
    const body = await response.json() as { probes: Array<{ automated: boolean }>; limits: string[] }
    expect(body.probes.filter(probe => probe.automated).length).toBeGreaterThan(15)
    expect(body.probes.filter(probe => !probe.automated).length).toBeGreaterThan(5)
    expect(body.limits.length).toBeGreaterThan(3)
    expectNothingRan()
  })

  it('exposes only GET and POST, so nothing else can change anything', () => {
    expect(Object.keys(route).filter(name => /^(GET|POST|PUT|PATCH|DELETE)$/.test(name)).sort()).toEqual(['GET', 'POST'])
  })
})

describe('the run guard', () => {
  it('allows one run at a time and one per key per interval, and recovers from a run that never finished', () => {
    _resetRunGuardForTests()
    const t0 = 1_000_000
    const first = beginRun('a', t0)
    expect(first.ok).toBe(true)
    expect(beginRun('b', t0 + 1)).toMatchObject({ ok: false, code: 'run_in_progress' })
    if (first.ok) first.finish()
    expect(beginRun('a', t0 + 2)).toMatchObject({ ok: false, code: 'too_soon' })
    const other = beginRun('b', t0 + 3)
    expect(other.ok).toBe(true)
    // A hung run does not block everyone forever.
    expect(beginRun('c', t0 + 3 + STALE_RUN_MS - 1)).toMatchObject({ ok: false, code: 'run_in_progress' })
    const recovered = beginRun('c', t0 + 3 + STALE_RUN_MS + 1)
    expect(recovered.ok).toBe(true)
    if (recovered.ok) recovered.finish()
    expect(beginRun('a', t0 + MIN_INTERVAL_MS + STALE_RUN_MS + 10).ok).toBe(true)
  })
})
