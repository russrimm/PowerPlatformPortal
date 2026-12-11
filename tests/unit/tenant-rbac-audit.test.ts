/**
 * A privileged role change must never take effect without a record.
 *
 * The role store writes its change log before it changes the role file and
 * refuses the change when the log cannot be written. The route reports that
 * refusal as 503 with a safe message, and reports a missing portal-wide audit
 * record on a completed change as `auditRecorded: false`.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { promises as fsPromises } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TENANT = '33333333-3333-4333-8333-333333333333'
const OID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SECRET_PATH_FRAGMENT = 'tenant-rbac-audit'

const mocks = vi.hoisted(() => ({
  persistAuditOutcome: vi.fn(async () => true),
  logSensitiveActionFailure: vi.fn(async () => undefined),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: async () => ({ user: { email: 'admin@example.test', role: 'admin', tenantId: TENANT, objectId: OID } }),
  requirePermission: () => null,
  requireCsrf: () => null,
  getUserEmail: () => 'admin@example.test',
  UNAUTHORIZED_RESPONSE: () => new Response(null, { status: 401 }),
}))
vi.mock('@/lib/securityAudit', () => ({
  persistAuditOutcome: mocks.persistAuditOutcome,
  logSensitiveActionFailure: mocks.logSensitiveActionFailure,
}))
vi.mock('@/lib/tenants/registry', () => ({
  getTenant: async (id: string) => (id.toLowerCase() === TENANT ? { tenantId: TENANT } : null),
}))

let root: string
const appData = () => path.join(root, 'App_Data')
const auditFile = () => path.join(appData(), 'tenant-rbac-audit.jsonl')
const roleFile = () => path.join(appData(), 'tenant-rbac.json')
const auditEntries = () =>
  readFileSync(auditFile(), 'utf8').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)

/** The person's own verified identity in the target tenant; its session role is the fallback when no assignment exists. */
const personSession = { user: { email: 'person@example.test', tenantId: TENANT, objectId: OID, role: 'viewer' } } as never
const roleOfPerson = (rbac: typeof import('@/lib/rbac/tenant-rbac')) => rbac.resolveRoleForSession(personSession, TENANT)

/** A directory where the log file belongs makes every append fail, the way a read-only or full disk would. */
function breakAuditLog() {
  mkdirSync(auditFile(), { recursive: true })
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'portal-rbac-audit-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  mocks.persistAuditOutcome.mockClear()
  mocks.persistAuditOutcome.mockResolvedValue(true)
  mocks.logSensitiveActionFailure.mockClear()
  vi.resetModules()
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('tenant role store', () => {
  it('records a grant before it takes effect', async () => {
    const rbac = await import('@/lib/rbac/tenant-rbac')
    await rbac.grantRole({ email: 'Person@Example.test', tenantId: TENANT, role: 'operator', actorEmail: 'admin@example.test' })

    expect(auditEntries()).toMatchObject([{ action: 'grant', target: 'person@example.test', tenantId: TENANT, from: null, to: 'operator' }])
    expect(await roleOfPerson(rbac)).toBe('operator')
  })

  it('refuses a grant when the log cannot be written, and changes nothing', async () => {
    breakAuditLog()
    const rbac = await import('@/lib/rbac/tenant-rbac')

    await expect(rbac.grantRole({ email: 'person@example.test', tenantId: TENANT, role: 'admin', actorEmail: 'admin@example.test' }))
      .rejects.toBeInstanceOf(rbac.TenantRoleAuditError)

    expect(existsSync(roleFile())).toBe(false)
    rbac._clearCache()
    expect(await roleOfPerson(rbac)).toBe('viewer')
  })

  it('refuses a revoke when the log cannot be written, and keeps the override', async () => {
    const rbac = await import('@/lib/rbac/tenant-rbac')
    await rbac.grantRole({ email: 'person@example.test', tenantId: TENANT, role: 'operator', actorEmail: 'admin@example.test' })
    rmSync(auditFile(), { force: true })
    breakAuditLog()

    await expect(rbac.revokeRole({ email: 'person@example.test', tenantId: TENANT, actorEmail: 'admin@example.test' }))
      .rejects.toBeInstanceOf(rbac.TenantRoleAuditError)

    rbac._clearCache()
    expect(await roleOfPerson(rbac)).toBe('operator')
  })

  it('logs the failure once, without the user, tenant, path or raw error', async () => {
    breakAuditLog()
    const rbac = await import('@/lib/rbac/tenant-rbac')
    const input = { email: 'person@example.test', tenantId: TENANT, role: 'admin' as const, actorEmail: 'admin@example.test' }

    await expect(rbac.grantRole(input)).rejects.toThrow()
    await expect(rbac.grantRole(input)).rejects.toThrow()

    const logged = vi.mocked(console.error).mock.calls
    expect(logged).toHaveLength(1)
    const text = logged.flat().map(String).join(' ')
    expect(text).not.toContain('person@example.test')
    expect(text).not.toContain(TENANT)
    expect(text).not.toContain(SECRET_PATH_FRAGMENT)
    expect(logged[0]).toHaveLength(1)
  })

  it('leaves a follow-up entry when the change fails after it was logged', async () => {
    const rbac = await import('@/lib/rbac/tenant-rbac')
    vi.spyOn(fsPromises, 'rename').mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))

    await expect(rbac.grantRole({ email: 'person@example.test', tenantId: TENANT, role: 'admin', actorEmail: 'admin@example.test' }))
      .rejects.toThrow('disk full')

    expect(auditEntries().map(entry => entry.action)).toEqual(['grant', 'grant_failed'])
    rbac._clearCache()
    expect(await roleOfPerson(rbac)).toBe('viewer')
  })

  it('records the first-use identity binding before storing it, and stores none when the log cannot be written', async () => {
    const rbac = await import('@/lib/rbac/tenant-rbac')
    await rbac.grantRole({ email: 'person@example.test', tenantId: TENANT, role: 'operator', actorEmail: 'admin@example.test' })
    rmSync(auditFile(), { force: true })
    breakAuditLog()

    // The assignment keeps working unbound, but no binding is stored without a record.
    expect(await roleOfPerson(rbac)).toBe('operator')
    expect(JSON.parse(readFileSync(roleFile(), 'utf8')).bindings ?? {}).toEqual({})

    rmSync(auditFile(), { recursive: true, force: true })
    rbac._clearCache()
    expect(await roleOfPerson(rbac)).toBe('operator')
    expect(auditEntries()).toMatchObject([{ action: 'bind', target: 'person@example.test', tenantId: TENANT }])
    expect(JSON.parse(readFileSync(roleFile(), 'utf8')).bindings['person@example.test'][TENANT]).toEqual({ tenantId: TENANT, objectId: OID })
  })
})

describe('role routes', () => {
  const post = (body: unknown) =>
    new NextRequest('https://portal.example.test/api/multi-tenant/roles', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const grantBody = { email: 'person@example.test', tenantId: TENANT, role: 'operator' }

  it('answers 503 with a safe message when the change was refused for want of a record', async () => {
    breakAuditLog()
    const route = await import('@/app/api/multi-tenant/roles/route')

    const response = await route.POST(post(grantBody))
    const body = await response.json()

    expect(response.status).toBe(503)
    expect(body).toMatchObject({ code: 'audit_unavailable', changeApplied: false })
    expect(JSON.stringify(body)).not.toContain(TENANT)
    expect(JSON.stringify(body)).not.toContain(SECRET_PATH_FRAGMENT)
    expect(mocks.persistAuditOutcome).not.toHaveBeenCalled()
  })

  it('completes the change and says so when the portal-wide record was not saved', async () => {
    mocks.persistAuditOutcome.mockResolvedValue(false)
    const route = await import('@/app/api/multi-tenant/roles/route')

    const response = await route.POST(post(grantBody))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, auditRecorded: false })
    expect(auditEntries()).toHaveLength(1)
  })

  it('reports a recorded change as recorded', async () => {
    const route = await import('@/app/api/multi-tenant/roles/route')

    const response = await route.POST(post(grantBody))

    expect(await response.json()).toEqual({ ok: true, auditRecorded: true })
  })
})
