import 'server-only'

import path from 'path'

import {
  getDriftSnapshotTtlSeconds,
  getDriftSnapshotsContainer,
  getDriftSnapshotsContainerReadOnly,
  getCosmosTenantId,
  isCosmosConfigured,
} from '@/lib/cosmos/cosmosClient'
import { readJsonObjectFile, writeJsonFileAtomic } from '@/lib/fileStore'
import { StoreUnavailableError, toStoreUnavailable } from '@/lib/storageHealth/unavailable'

import type { DriftBaseline, DriftSnapshot } from './types'

/**
 * Persistence for tenant drift baselines and snapshots.
 *
 * Primary store is Cosmos (container `drift-snapshots`, partition `/tenantId`),
 * mirroring `src/lib/kpi-snapshots.ts`: bounded operation timeouts, a circuit
 * breaker so an outage cannot stall the page, and native TTL instead of a
 * cleanup job.
 *
 * The approved baseline is a single document per tenant written with `ttl: -1`
 * so it outlives the retention window — losing the baseline would silently
 * reset every signal to "no drift", which is worse than showing stale data.
 *
 * When Cosmos is not configured (local development) everything falls back to
 * `App_Data/power-platform-drift.json` with single-instance semantics.
 */

const STORE_DIR = path.join(process.cwd(), 'App_Data')
const STORE_PATH = path.join(STORE_DIR, 'power-platform-drift.json')

const BASELINE_DOC_TYPE = 'ppDriftBaseline'
const SNAPSHOT_DOC_TYPE = 'ppDriftSnapshot'

const COSMOS_OP_TIMEOUT_MS = 8_000
const COSMOS_BREAKER_COOLDOWN_MS = 60_000

let cosmosUnavailableUntil = 0

function isCircuitOpen(): boolean {
  return Date.now() < cosmosUnavailableUntil
}

function tripCircuit(): void {
  cosmosUnavailableUntil = Date.now() + COSMOS_BREAKER_COOLDOWN_MS
}

function resetCircuit(): void {
  cosmosUnavailableUntil = 0
}

function withTimeout<T>(op: Promise<T>, label: string): Promise<T> {
  let timer: NodeJS.Timeout
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${COSMOS_OP_TIMEOUT_MS}ms`)),
      COSMOS_OP_TIMEOUT_MS
    )
    timer.unref?.()
  })
  return Promise.race([op, timeout]).finally(() => clearTimeout(timer)) as Promise<T>
}

let lastErrorLogAt = 0

function logStoreError(message: string, err: unknown): void {
  // Throttled so a sustained outage cannot flood the logs.
  const now = Date.now()
  if (now - lastErrorLogAt < 60_000) return
  lastErrorLogAt = now
  console.warn('[pp-drift-store]', message, err instanceof Error ? err.message : err)
}

export async function resolveDriftTenantId(explicit?: string): Promise<string> {
  if (explicit) return explicit
  try {
    const { getAuthorizedActiveTenantId } = await import('@/lib/dal/tenant-context')
    return await getAuthorizedActiveTenantId()
  } catch {
    return getCosmosTenantId()
  }
}

function baselineDocId(tenantId: string): string {
  return `baseline|${tenantId}`
}

function snapshotDocId(capturedAt: string): string {
  return `snapshot|${capturedAt}`
}

// ── File fallback (local dev / Cosmos not configured) ────────────────────────

interface FileStore {
  baselines: Record<string, DriftBaseline>
  snapshots: Record<string, DriftSnapshot[]>
}

let memCache: FileStore | null = null

// A missing file is a new installation. An unreadable or corrupt one throws,
// because reading it as empty would show "no baseline" for an outage and let
// the next write replace the real data.
async function readFileStore(): Promise<FileStore> {
  if (memCache) return memCache
  const parsed = (await readJsonObjectFile(STORE_PATH)) as Partial<FileStore>
  memCache = {
    baselines: parsed.baselines ?? {},
    snapshots: parsed.snapshots ?? {},
  }
  return memCache
}

async function writeFileStore(store: FileStore): Promise<void> {
  await writeJsonFileAtomic(STORE_PATH, store)
  memCache = store
}

/** Keep the dev file from growing without bound. */
const FILE_SNAPSHOT_LIMIT = 50

// ── Baseline ─────────────────────────────────────────────────────────────────

/**
 * Read the approved baseline, or null when none has been captured. Throws
 * `StoreUnavailableError` when the store cannot be read, so a caller can say
 * "unavailable" instead of the false "no baseline". Honors the circuit breaker
 * by throwing rather than returning null.
 */
export async function getDriftBaselineOrThrow(tenantId: string): Promise<DriftBaseline | null> {
  if (!isCosmosConfigured()) {
    try {
      const store = await readFileStore()
      return store.baselines[tenantId] ?? null
    } catch (err) {
      logStoreError('file baseline read failed', err)
      throw toStoreUnavailable('governance-data', err, { target: 'file' })
    }
  }

  if (isCircuitOpen()) throw new StoreUnavailableError('governance-data', 'backend_unavailable')

  try {
    const container = getDriftSnapshotsContainerReadOnly()
    const { resource } = await withTimeout(
      container.item(baselineDocId(tenantId), tenantId).read<DriftBaseline>(),
      'baseline read'
    )
    resetCircuit()
    return resource ?? null
  } catch (err) {
    // A missing baseline is the normal first-run state, not a failure.
    if ((err as { code?: number })?.code === 404) {
      resetCircuit()
      return null
    }
    tripCircuit()
    logStoreError('baseline read failed', err)
    throw toStoreUnavailable('governance-data', err, { notFound: 'container_not_found' })
  }
}

/**
 * Read the approved baseline, or null when none has been captured or it cannot
 * be read. Never throws; use `getDriftBaselineOrThrow` when a failure must not
 * read as "no baseline".
 */
export async function getDriftBaseline(tenantId: string): Promise<DriftBaseline | null> {
  try {
    return await getDriftBaselineOrThrow(tenantId)
  } catch {
    return null
  }
}

/**
 * Approve a snapshot as the new baseline. Throws on failure — unlike reads,
 * a silent write failure here would leave the operator believing drift is now
 * tracked when it is not.
 */
export async function saveDriftBaseline(baseline: DriftBaseline): Promise<void> {
  const doc = {
    ...baseline,
    id: baselineDocId(baseline.tenantId),
    type: BASELINE_DOC_TYPE,
    // Never expire the baseline.
    ttl: -1,
  }

  if (!isCosmosConfigured()) {
    const store = await readFileStore()
    store.baselines[baseline.tenantId] = baseline
    await writeFileStore(store)
    return
  }

  const container = await withTimeout(getDriftSnapshotsContainer(), 'container init')
  await withTimeout(container.items.upsert(doc), 'baseline upsert')
  resetCircuit()
}

// ── Snapshots ────────────────────────────────────────────────────────────────

/**
 * Persist a captured snapshot for history. Best-effort: a failure must not
 * break the report the operator is currently looking at.
 */
export async function recordDriftSnapshot(snapshot: DriftSnapshot): Promise<void> {
  if (!isCosmosConfigured()) {
    try {
      const store = await readFileStore()
      const series = store.snapshots[snapshot.tenantId] ?? []
      series.push(snapshot)
      while (series.length > FILE_SNAPSHOT_LIMIT) series.shift()
      store.snapshots[snapshot.tenantId] = series
      await writeFileStore(store)
    } catch (err) {
      logStoreError('file snapshot write failed', err)
    }
    return
  }

  if (isCircuitOpen()) return

  try {
    const container = await withTimeout(getDriftSnapshotsContainer(), 'container init')
    await withTimeout(
      container.items.upsert({
        ...snapshot,
        id: snapshotDocId(snapshot.capturedAt),
        type: SNAPSHOT_DOC_TYPE,
        ttl: getDriftSnapshotTtlSeconds(),
      }),
      'snapshot upsert'
    )
    resetCircuit()
  } catch (err) {
    tripCircuit()
    logStoreError('snapshot upsert failed', err)
  }
}

/**
 * Most recent snapshots, newest first. Throws `StoreUnavailableError` when the
 * store cannot be read, so an outage is not mistaken for "no history".
 */
export async function listDriftSnapshotsOrThrow(
  tenantId: string,
  limit = 20
): Promise<DriftSnapshot[]> {
  if (!isCosmosConfigured()) {
    try {
      const store = await readFileStore()
      return [...(store.snapshots[tenantId] ?? [])].reverse().slice(0, limit)
    } catch (err) {
      logStoreError('file snapshot read failed', err)
      throw toStoreUnavailable('governance-data', err, { target: 'file' })
    }
  }

  if (isCircuitOpen()) throw new StoreUnavailableError('governance-data', 'backend_unavailable')

  try {
    const container = getDriftSnapshotsContainerReadOnly()
    const { resources } = await withTimeout(
      container.items
        .query<DriftSnapshot>(
          {
            query: `SELECT TOP @limit c.id, c.tenantId, c.capturedAt, c.signals FROM c
              WHERE c.type = @type AND c.tenantId = @tenantId
              ORDER BY c.capturedAt DESC`,
            parameters: [
              { name: '@limit', value: limit },
              { name: '@type', value: SNAPSHOT_DOC_TYPE },
              { name: '@tenantId', value: tenantId },
            ],
          },
          { partitionKey: tenantId }
        )
        .fetchAll(),
      'snapshot query'
    )
    resetCircuit()
    return resources
  } catch (err) {
    tripCircuit()
    logStoreError('snapshot query failed', err)
    throw toStoreUnavailable('governance-data', err, { notFound: 'container_not_found' })
  }
}

/**
 * Most recent snapshots, newest first. Never throws; returns an empty list on
 * failure. Use `listDriftSnapshotsOrThrow` when an outage must not read as
 * "no history".
 */
export async function listDriftSnapshots(
  tenantId: string,
  limit = 20
): Promise<DriftSnapshot[]> {
  try {
    return await listDriftSnapshotsOrThrow(tenantId, limit)
  } catch {
    return []
  }
}
