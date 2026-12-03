/**
 * Durability of the file-backed stores, using the real implementations.
 *
 * Each store writes under a temporary directory. A "restart" discards every
 * module (and so every in-process cache) and imports the store again, so a read
 * can only succeed if the data reached the disk. Nothing here mocks the stores
 * themselves; only their unrelated collaborators (Cosmos selection, auth, audit)
 * are replaced.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TENANT_A = '11111111-1111-4111-8111-111111111111'
const TENANT_B = '22222222-2222-4222-8222-222222222222'

const state = vi.hoisted(() => ({ tenant: '' }))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/accountTenant', () => ({ getAccountTenantId: async () => null }))
vi.mock('@/lib/cosmos/cosmosClient', () => ({
  isCosmosConfigured: () => false,
  getCosmosTenantId: () => 'unknown-tenant',
  getDriftSnapshotTtlSeconds: () => 1,
  getDriftSnapshotsContainer: async () => { throw new Error('Cosmos must not be used') },
  getDriftSnapshotsContainerReadOnly: () => { throw new Error('Cosmos must not be used') },
  getPaygGuardrailsContainer: async () => { throw new Error('Cosmos must not be used') },
  getPaygGuardrailsContainerReadOnly: () => { throw new Error('Cosmos must not be used') },
}))
vi.mock('@/lib/api-auth', () => ({
  verifyAuth: async () => ({ user: { email: 'admin@example.test' } }),
  requirePermission: () => null,
  UNAUTHORIZED_RESPONSE: () => new Response(null, { status: 401 }),
}))
vi.mock('@/lib/dal/authorized-tenant', () => ({
  authorizeTenant: async () => ({ tenantId: state.tenant, userId: 'admin@example.test' }),
  TenantAccessError: class TenantAccessError extends Error {
    constructor(message: string, readonly status: number) { super(message) }
  },
}))
vi.mock('@/lib/securityAudit', () => ({
  logSensitiveAction: vi.fn(),
  logSensitiveActionSuccess: vi.fn(),
  logSensitiveActionFailure: vi.fn(),
}))
vi.mock('@/lib/dal/auditLogs', () => ({ queryAuditLogsForScheduledJob: vi.fn() }))
vi.mock('@/lib/power-platform/posture.server', () => ({
  loadDriftPosture: vi.fn(), loadReviewPosture: vi.fn(), loadActivityPosture: vi.fn(),
}))

let root: string
let historyDir: string
const appData = () => path.join(root, 'App_Data')

/** Simulates a process restart: every module, and its in-process cache, is discarded. */
function restart() {
  vi.resetModules()
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'portal-durability-'))
  historyDir = path.join(root, 'history')
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.stubEnv('PORTAL_STORAGE_HISTORY_DIR', historyDir)
  vi.stubEnv('HOME_TENANT_ID', '')
  vi.stubEnv('AUTH_AZURE_AD_TENANT_ID', '')
  vi.stubEnv('AZURE_TENANT_ID', '')
  state.tenant = TENANT_A
  restart()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const historyRequest = (method: 'GET' | 'POST', body?: unknown) =>
  new NextRequest('https://portal.example.test/api/power-platform/storage-history', {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

describe('environment storage history', () => {
  it('survives a restart and stays within its own tenant', async () => {
    let route = await import('@/app/api/power-platform/storage-history/route')
    expect((await route.POST(historyRequest('POST', { snapshots: [{ envId: 'env-1', envName: 'Prod', database: 5 }] }))).status).toBe(200)
    state.tenant = TENANT_B
    await route.POST(historyRequest('POST', { snapshots: [{ envId: 'env-1', envName: 'Other', database: 99 }] }))

    restart()
    route = await import('@/app/api/power-platform/storage-history/route')
    state.tenant = TENANT_A
    const a = await (await route.GET(historyRequest('GET'))).json()
    expect(a.environments['env-1']).toMatchObject([{ envName: 'Prod', database: 5 }])
    state.tenant = TENANT_B
    const b = await (await route.GET(historyRequest('GET'))).json()
    expect(b.environments['env-1']).toMatchObject([{ envName: 'Other', database: 99 }])
    expect(readdirSync(historyDir).sort()).toEqual([TENANT_A, TENANT_B])
  })

  it('reports an unreadable history instead of presenting it as empty, and never overwrites it', async () => {
    const route = await import('@/app/api/power-platform/storage-history/route')
    await route.POST(historyRequest('POST', { snapshots: [{ envId: 'env-1', database: 1 }] }))
    const file = path.join(historyDir, TENANT_A, 'storage-history.json')
    writeFileSync(file, '{"environments": truncated')

    const read = await route.GET(historyRequest('GET'))
    expect(read.status).toBe(503)
    expect(JSON.stringify(await read.json())).not.toContain(root)

    const write = await route.POST(historyRequest('POST', { snapshots: [{ envId: 'env-2', database: 2 }] }))
    expect((await write.json()).persisted).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('{"environments": truncated')
  })

  it('treats a missing file as a new installation, not an error', async () => {
    const route = await import('@/app/api/power-platform/storage-history/route')
    const read = await route.GET(historyRequest('GET'))
    expect(read.status).toBe(200)
    expect(await read.json()).toEqual({ environments: {} })
  })
})

describe('drift baselines (file fallback when Cosmos is not configured)', () => {
  const baseline = (tenantId: string, label: string) => ({ tenantId, approvedAt: '2026-01-01T00:00:00Z', label } as never)

  it('survives a restart and is not visible to another tenant', async () => {
    let store = await import('@/lib/power-platform/drift/store')
    await store.saveDriftBaseline(baseline(TENANT_A, 'a'))
    await store.saveDriftBaseline(baseline(TENANT_B, 'b'))

    restart()
    store = await import('@/lib/power-platform/drift/store')
    expect(await store.getDriftBaseline(TENANT_A)).toMatchObject({ label: 'a' })
    expect(await store.getDriftBaseline(TENANT_B)).toMatchObject({ label: 'b' })
    expect(await store.getDriftBaseline('33333333-3333-4333-8333-333333333333')).toBeNull()
  })

  it('refuses to overwrite a corrupt store, so a baseline is never silently reset', async () => {
    mkdirSync(appData(), { recursive: true })
    const file = path.join(appData(), 'power-platform-drift.json')
    writeFileSync(file, 'not json')
    const store = await import('@/lib/power-platform/drift/store')
    await expect(store.saveDriftBaseline(baseline(TENANT_A, 'a'))).rejects.toThrow()
    expect(readFileSync(file, 'utf8')).toBe('not json')
  })
})

describe('pay-as-you-go guardrails (file fallback when Cosmos is not configured)', () => {
  const guardrail = (tenantId: string, policyId: string) => ({ tenantId, policyId } as never)

  it('survives a restart and is scoped to the tenant', async () => {
    let store = await import('@/lib/power-platform/payg-guardrails/store')
    await store.saveGuardrail(guardrail(TENANT_A, 'policy-a'))
    await store.saveGuardrail(guardrail(TENANT_B, 'policy-b'))

    restart()
    store = await import('@/lib/power-platform/payg-guardrails/store')
    expect(await store.listGuardrailsOrThrow(TENANT_A)).toMatchObject([{ policyId: 'policy-a' }])
    expect(await store.listGuardrailsOrThrow(TENANT_B)).toMatchObject([{ policyId: 'policy-b' }])
  })

  it('throws for an unreadable store, so an enforcement sweep cannot report a clean run that checked nothing', async () => {
    mkdirSync(appData(), { recursive: true })
    writeFileSync(path.join(appData(), 'power-platform-payg-guardrails.json'), '{"guardrails": ')
    const store = await import('@/lib/power-platform/payg-guardrails/store')
    await expect(store.listGuardrailsOrThrow(TENANT_A)).rejects.toThrow()
    await expect(store.saveGuardrail(guardrail(TENANT_A, 'p'))).rejects.toThrow()
    expect(readFileSync(path.join(appData(), 'power-platform-payg-guardrails.json'), 'utf8')).toBe('{"guardrails": ')
  })
})

describe('alert settings (file fallback when Cosmos is not configured)', () => {
  it('survive a restart per tenant', async () => {
    let store = await import('@/lib/power-platform/alerts.server')
    const { normalizeAlertConfig } = await import('@/lib/power-platform/alerts')
    await store.saveAlertConfig(TENANT_A, normalizeAlertConfig({ enabled: true }))

    restart()
    store = await import('@/lib/power-platform/alerts.server')
    expect((await store.getAlertConfig(TENANT_A)).enabled).toBe(true)
    expect((await store.getAlertConfig(TENANT_B)).enabled).toBe(false)
  })

  it('does not overwrite a corrupt store when saving', async () => {
    mkdirSync(appData(), { recursive: true })
    const file = path.join(appData(), 'power-platform-alerts.json')
    writeFileSync(file, '<<<')
    const store = await import('@/lib/power-platform/alerts.server')
    const { normalizeAlertConfig } = await import('@/lib/power-platform/alerts')
    await expect(store.saveAlertConfig(TENANT_A, normalizeAlertConfig({ enabled: true }))).rejects.toThrow()
    expect(readFileSync(file, 'utf8')).toBe('<<<')
  })
})

describe('tenant registry and role overrides (single-writer files)', () => {
  it('keep registrations and overrides across a restart', async () => {
    let registry = await import('@/lib/tenants/registry')
    let rbac = await import('@/lib/rbac/tenant-rbac')
    await registry.addTenant({ tenantId: TENANT_B, displayName: 'Fabrikam', authMode: 'delegated' })
    await rbac.grantRole({ email: 'Person@Example.test', tenantId: TENANT_B, role: 'operator', actorEmail: 'admin@example.test' })

    restart()
    registry = await import('@/lib/tenants/registry')
    rbac = await import('@/lib/rbac/tenant-rbac')
    expect((await registry.listTenants()).map(t => t.tenantId)).toEqual([TENANT_B])
    const person = {
      user: { email: 'person@example.test', tenantId: TENANT_B, objectId: '33333333-3333-4333-8333-333333333333', role: 'viewer' },
    } as never
    expect(await rbac.resolveRoleForSession(person, TENANT_B)).toBe('operator')
    expect(await rbac.resolveRoleForSession(person, TENANT_A)).toBeNull()
    expect(readFileSync(path.join(appData(), 'tenant-rbac-audit.jsonl'), 'utf8')).toContain('"action":"grant"')
  })

  it('refuses to list tenants from a corrupt registry instead of showing none', async () => {
    mkdirSync(appData(), { recursive: true })
    writeFileSync(path.join(appData(), 'tenant-registry.json'), '{"version":1,"tenants":')
    const registry = await import('@/lib/tenants/registry')
    await expect(registry.listTenants()).rejects.toThrow()
  })
})
