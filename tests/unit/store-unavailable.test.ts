/**
 * An unreadable portal store must read as "unavailable", never as "empty".
 *
 * Drift, guardrail and alert pages used to receive an empty list, `null` or a
 * disabled default when Cosmos DB (or a data file) could not be read, which
 * looks like "no baseline", "no guardrails" or "alerts are off". The strict
 * readers below throw `StoreUnavailableError` instead; the old best-effort
 * readers keep their behavior for callers that deliberately degrade.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TENANT = '11111111-1111-4111-8111-111111111111'

const cosmos = vi.hoisted(() => ({
  configured: false,
  read: vi.fn(),
  query: vi.fn(),
}))

vi.mock('server-only', () => ({}))
vi.mock('@/lib/accountTenant', () => ({ getAccountTenantId: async () => null }))
vi.mock('@/lib/securityAudit', () => ({
  logSensitiveAction: vi.fn(),
  logSensitiveActionSuccess: vi.fn(),
  logSensitiveActionFailure: vi.fn(),
}))
vi.mock('@/lib/dal/auditLogs', () => ({ queryAuditLogsForScheduledJob: vi.fn() }))
vi.mock('@/lib/power-platform/posture.server', () => ({
  loadDriftPosture: vi.fn(), loadReviewPosture: vi.fn(), loadActivityPosture: vi.fn(),
}))
vi.mock('@/lib/cosmos/cosmosClient', () => {
  const container = () => ({
    item: () => ({ read: cosmos.read }),
    items: { query: () => ({ fetchAll: cosmos.query }), upsert: vi.fn() },
  })
  return {
    isCosmosConfigured: () => cosmos.configured,
    getCosmosTenantId: () => 'unknown-tenant',
    getDriftSnapshotTtlSeconds: () => 1,
    getPaygEvaluationTtlSeconds: () => 1,
    getDriftSnapshotsContainer: async () => container(),
    getDriftSnapshotsContainerReadOnly: container,
    getPaygGuardrailsContainer: async () => container(),
    getPaygGuardrailsContainerReadOnly: container,
  }
})

let root: string
const appData = () => path.join(root, 'App_Data')
const corrupt = (name: string) => {
  mkdirSync(appData(), { recursive: true })
  writeFileSync(path.join(appData(), name), '{"truncated": ')
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'portal-unavailable-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  cosmos.configured = false
  cosmos.read.mockReset()
  cosmos.query.mockReset()
  vi.resetModules()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('StoreUnavailableError', () => {
  it('carries only a store name and a closed reason code', async () => {
    const { StoreUnavailableError, toStoreUnavailable, storeUnavailableBody } = await import('@/lib/storageHealth/unavailable')
    const hostile = Object.assign(new Error('Endpoint=https://secret-account.documents.azure.com;Key=abc tenant 11111111-1111-4111-8111-111111111111'), { code: 'ECONNREFUSED' })
    const error = toStoreUnavailable('governance-data', hostile)
    expect(error).toBeInstanceOf(StoreUnavailableError)
    expect(error).toMatchObject({ store: 'governance-data', reason: 'connect_failed', code: 'storage_unavailable' })
    expect(`${error.message} ${JSON.stringify(storeUnavailableBody(error, true))}`).not.toMatch(/secret-account|Key=|11111111/)
  })

  it('reveals the reason only to a caller who may see storage health', async () => {
    const { StoreUnavailableError, storeUnavailableBody } = await import('@/lib/storageHealth/unavailable')
    const error = new StoreUnavailableError('governance-data', 'forbidden')
    expect(storeUnavailableBody(error, false)).toEqual({ error: 'Portal storage is unavailable.', code: 'storage_unavailable' })
    expect(storeUnavailableBody(error, true)).toMatchObject({ storageReason: 'forbidden' })
  })

  it('keeps the file-store reason instead of reclassifying it', async () => {
    const { toStoreUnavailable } = await import('@/lib/storageHealth/unavailable')
    const { FileStoreError } = await import('@/lib/fileStore')
    expect(toStoreUnavailable('governance-data', new FileStoreError('store_file_invalid')).reason).toBe('store_file_invalid')
  })
})

describe('drift store', () => {
  it('reads a missing file as a new installation, not as an outage', async () => {
    const store = await import('@/lib/power-platform/drift/store')
    expect(await store.getDriftBaselineOrThrow(TENANT)).toBeNull()
    expect(await store.listDriftSnapshotsOrThrow(TENANT, 5)).toEqual([])
  })

  it('throws for an unreadable file, while the best-effort readers keep degrading', async () => {
    corrupt('power-platform-drift.json')
    const store = await import('@/lib/power-platform/drift/store')
    await expect(store.getDriftBaselineOrThrow(TENANT)).rejects.toMatchObject({ code: 'storage_unavailable', reason: 'store_file_invalid' })
    await expect(store.listDriftSnapshotsOrThrow(TENANT, 5)).rejects.toMatchObject({ code: 'storage_unavailable' })
    expect(await store.getDriftBaseline(TENANT)).toBeNull()
    expect(await store.listDriftSnapshots(TENANT, 5)).toEqual([])
  })

  it('throws when Cosmos fails, and keeps throwing while the circuit is open instead of returning empty', async () => {
    cosmos.configured = true
    cosmos.read.mockRejectedValue(Object.assign(new Error('boom'), { code: 503 }))
    const store = await import('@/lib/power-platform/drift/store')
    await expect(store.getDriftBaselineOrThrow(TENANT)).rejects.toMatchObject({ reason: 'service_unavailable' })
    await expect(store.getDriftBaselineOrThrow(TENANT)).rejects.toMatchObject({ reason: 'backend_unavailable' })
    await expect(store.listDriftSnapshotsOrThrow(TENANT, 5)).rejects.toMatchObject({ reason: 'backend_unavailable' })
    expect(cosmos.read).toHaveBeenCalledTimes(1)
  })

  it('still treats a missing baseline document as "no baseline"', async () => {
    cosmos.configured = true
    cosmos.read.mockRejectedValue(Object.assign(new Error('not found'), { code: 404 }))
    const store = await import('@/lib/power-platform/drift/store')
    expect(await store.getDriftBaselineOrThrow(TENANT)).toBeNull()
  })

  it('returns history when Cosmos answers', async () => {
    cosmos.configured = true
    cosmos.query.mockResolvedValue({ resources: [{ id: 's1', tenantId: TENANT, capturedAt: '2026-01-01T00:00:00Z', signals: [] }] })
    const store = await import('@/lib/power-platform/drift/store')
    expect(await store.listDriftSnapshotsOrThrow(TENANT, 5)).toHaveLength(1)
  })
})

describe('guardrail store', () => {
  it('throws for an unreadable file where the best-effort readers return empty', async () => {
    corrupt('power-platform-payg-guardrails.json')
    const store = await import('@/lib/power-platform/payg-guardrails/store')
    await expect(store.listEvaluationsOrThrow(TENANT, { limit: 5 })).rejects.toMatchObject({ code: 'storage_unavailable', reason: 'store_file_invalid' })
    await expect(store.getCreditImportOrThrow(TENANT)).rejects.toMatchObject({ code: 'storage_unavailable' })
    expect(await store.listEvaluations(TENANT, { limit: 5 })).toEqual([])
    expect(await store.getCreditImport(TENANT)).toBeNull()
  })

  it('throws when Cosmos fails for evaluations and the credit import', async () => {
    cosmos.configured = true
    cosmos.query.mockRejectedValue(Object.assign(new Error('boom'), { code: 429 }))
    cosmos.read.mockRejectedValue(Object.assign(new Error('boom'), { code: 503 }))
    const store = await import('@/lib/power-platform/payg-guardrails/store')
    await expect(store.listEvaluationsOrThrow(TENANT, {})).rejects.toMatchObject({ reason: 'throttled' })
    await expect(store.getCreditImportOrThrow(TENANT)).rejects.toMatchObject({ code: 'storage_unavailable' })
  })

  it('reads a missing file as no data, not as an outage', async () => {
    const store = await import('@/lib/power-platform/payg-guardrails/store')
    expect(await store.listEvaluationsOrThrow(TENANT, {})).toEqual([])
    expect(await store.getCreditImportOrThrow(TENANT)).toBeNull()
    expect(await store.getAddonStateOrThrow(TENANT)).toEqual({ tenantId: TENANT, installed: false })
  })

  it('throws instead of reporting "not installed" when the add-on state cannot be read, while enforcement still fails closed', async () => {
    corrupt('power-platform-payg-guardrails.json')
    const store = await import('@/lib/power-platform/payg-guardrails/store')
    await expect(store.getAddonStateOrThrow(TENANT)).rejects.toMatchObject({ code: 'storage_unavailable', reason: 'store_file_invalid' })
    expect(await store.getAddonState(TENANT)).toEqual({ tenantId: TENANT, installed: false })
  })
})

describe('alert settings', () => {
  it('throws for an unreadable file, while getAlertConfig keeps the inert default for scheduled runs', async () => {
    corrupt('power-platform-alerts.json')
    const store = await import('@/lib/power-platform/alerts.server')
    await expect(store.readAlertConfig(TENANT)).rejects.toMatchObject({ code: 'storage_unavailable', reason: 'store_file_invalid' })
    expect((await store.getAlertConfig(TENANT)).enabled).toBe(false)
  })

  it('reads saved settings and a missing document normally', async () => {
    cosmos.configured = true
    cosmos.read.mockResolvedValue({ resource: { enabled: true, minLevel: 'warning', reminderHours: 12 } })
    let store = await import('@/lib/power-platform/alerts.server')
    expect((await store.readAlertConfig(TENANT)).enabled).toBe(true)

    vi.resetModules()
    cosmos.read.mockRejectedValue(Object.assign(new Error('missing'), { code: 404 }))
    store = await import('@/lib/power-platform/alerts.server')
    expect((await store.readAlertConfig(TENANT)).enabled).toBe(false)
  })

  it('throws when Cosmos fails', async () => {
    cosmos.configured = true
    cosmos.read.mockRejectedValue(Object.assign(new Error('boom'), { code: 503 }))
    const store = await import('@/lib/power-platform/alerts.server')
    await expect(store.readAlertConfig(TENANT)).rejects.toMatchObject({ code: 'storage_unavailable', reason: 'service_unavailable' })
  })
})
