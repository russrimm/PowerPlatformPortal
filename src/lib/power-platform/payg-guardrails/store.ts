import 'server-only'

import path from 'path'

import {
  getPaygEvaluationTtlSeconds,
  getPaygGuardrailsContainer,
  getPaygGuardrailsContainerReadOnly,
  getCosmosTenantId,
  isCosmosConfigured,
} from '@/lib/cosmos/cosmosClient'
import { readJsonObjectFile, writeJsonFileAtomic } from '@/lib/fileStore'
import { StoreUnavailableError, toStoreUnavailable } from '@/lib/storageHealth/unavailable'

import type { EnvironmentCreditTotals } from './creditImport'
import type { GuardrailEvaluation, PaygGuardrail, PaygGuardrailsAddonState } from './types'

/**
 * Persistence for pay-as-you-go guardrails.
 *
 * Mirrors `src/lib/power-platform/drift/store.ts`: Cosmos primary with bounded
 * operation timeouts and a circuit breaker so an outage degrades the page
 * instead of hanging it, and an `App_Data` JSON fallback for local development
 * where Cosmos is not configured.
 *
 * Three document types share the container, partitioned by `/tenantId`:
 *
 * - `paygGuardrail`       — configuration, `ttl: -1`. Never expires, because
 *                            losing it silently disarms a spend ceiling.
 * - `paygCreditImport`    — the latest imported credit report per tenant,
 *                            `ttl: -1` for the same reason: an expired import
 *                            would make the credit signal read as "no data" and
 *                            stop tripping.
 * - `paygEvaluation`      — evaluation history, ages out via `defaultTtl`.
 *
 * Writes that arm or disarm enforcement throw on failure. The best-effort reads
 * never throw — a guardrail that cannot be read must not take enforcement down
 * with it. Pages use the `...OrThrow` readers, which throw `StoreUnavailableError`
 * so an outage is shown as unavailable instead of as an empty list.
 */

const STORE_DIR = path.join(process.cwd(), 'App_Data')
const STORE_PATH = path.join(STORE_DIR, 'power-platform-payg-guardrails.json')

const GUARDRAIL_DOC_TYPE = 'paygGuardrail'
const EVALUATION_DOC_TYPE = 'paygEvaluation'
const CREDIT_IMPORT_DOC_TYPE = 'paygCreditImport'
const ADDON_DOC_TYPE = 'paygGuardrailsAddon'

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
  console.warn('[payg-guardrail-store]', message, err instanceof Error ? err.message : err)
}

export async function resolveGuardrailTenantId(explicit?: string): Promise<string> {
  if (explicit) return explicit
  try {
    const { getAuthorizedActiveTenantId } = await import('@/lib/dal/tenant-context')
    return await getAuthorizedActiveTenantId()
  } catch {
    return getCosmosTenantId()
  }
}

function guardrailDocId(policyId: string): string {
  return `guardrail|${policyId}`
}

function evaluationDocId(policyId: string, evaluatedAt: string): string {
  return `evaluation|${policyId}|${evaluatedAt}`
}

function creditImportDocId(tenantId: string): string {
  return `credit-import|${tenantId}`
}

function addonDocId(tenantId: string): string {
  return `addon|${tenantId}`
}

/** The most recently imported credit report for a tenant. */
export interface StoredCreditImport {
  tenantId: string
  importedAt: string
  /** UPN of the admin who uploaded it. */
  importedBy?: string
  /** Original file name, for display only. */
  fileName?: string
  /** Reporting window the export covers, when the admin supplied it. */
  periodStart?: string
  periodEnd?: string
  environments: EnvironmentCreditTotals[]
  totals: {
    billedCredits: number
    nonBilledCredits: number
    totalCredits: number
  }
  rowCount: number
  unmappedHeaders: string[]
}

// ── File fallback (local dev / Cosmos not configured) ────────────────────────

interface FileStore {
  guardrails: Record<string, Record<string, PaygGuardrail>>
  evaluations: Record<string, GuardrailEvaluation[]>
  creditImports: Record<string, StoredCreditImport>
  addons: Record<string, PaygGuardrailsAddonState>
}

let memCache: FileStore | null = null

// A missing file is a new installation. An unreadable or corrupt one throws:
// reading it as empty would report "no guardrails" for an outage and let the
// next write replace the real data.
async function readFileStore(): Promise<FileStore> {
  if (memCache) return memCache
  const parsed = (await readJsonObjectFile(STORE_PATH)) as Partial<FileStore>
  memCache = {
    guardrails: parsed.guardrails ?? {},
    evaluations: parsed.evaluations ?? {},
    creditImports: parsed.creditImports ?? {},
    addons: parsed.addons ?? {},
  }
  return memCache
}

async function writeFileStore(store: FileStore): Promise<void> {
  await writeJsonFileAtomic(STORE_PATH, store)
  memCache = store
}

/** Keep the dev file from growing without bound. */
const FILE_EVALUATION_LIMIT = 50

// ── Guardrail configuration ──────────────────────────────────────────────────

/**
 * Every configured guardrail for a tenant. Throws when the store cannot be
 * read, and ignores the circuit breaker so an enforcement sweep always retries.
 *
 * The enforcement path must use this rather than `listGuardrails`: an empty
 * list returned for an outage is indistinguishable from "no guardrails", so the
 * sweep would report a clean run that enforced nothing.
 */
export async function listGuardrailsOrThrow(tenantId: string): Promise<PaygGuardrail[]> {
  if (!isCosmosConfigured()) {
    const store = await readFileStore()
    return Object.values(store.guardrails[tenantId] ?? {})
  }

  try {
    const container = getPaygGuardrailsContainerReadOnly()
    const { resources } = await withTimeout(
      container.items
        .query<PaygGuardrail>(
          {
            query: `SELECT * FROM c WHERE c.type = @type AND c.tenantId = @tenantId`,
            parameters: [
              { name: '@type', value: GUARDRAIL_DOC_TYPE },
              { name: '@tenantId', value: tenantId },
            ],
          },
          { partitionKey: tenantId }
        )
        .fetchAll(),
      'guardrail query'
    )
    resetCircuit()
    return resources
  } catch (err) {
    tripCircuit()
    logStoreError('guardrail query failed', err)
    throw err
  }
}

/** Every configured guardrail for a tenant. Never throws; empty on failure. */
export async function listGuardrails(tenantId: string): Promise<PaygGuardrail[]> {
  if (isCosmosConfigured() && isCircuitOpen()) return []

  try {
    return await listGuardrailsOrThrow(tenantId)
  } catch (err) {
    logStoreError('file guardrail read failed', err)
    return []
  }
}

/**
 * One guardrail, or null when the policy has none configured. Throws when the
 * store cannot be read; see `listGuardrailsOrThrow`.
 */
export async function getGuardrailOrThrow(
  tenantId: string,
  policyId: string
): Promise<PaygGuardrail | null> {
  if (!isCosmosConfigured()) {
    const store = await readFileStore()
    return store.guardrails[tenantId]?.[policyId] ?? null
  }

  try {
    const container = getPaygGuardrailsContainerReadOnly()
    const { resource } = await withTimeout(
      container.item(guardrailDocId(policyId), tenantId).read<PaygGuardrail>(),
      'guardrail read'
    )
    resetCircuit()
    return resource ?? null
  } catch (err) {
    // No guardrail configured is the normal first-run state, not a failure.
    if ((err as { code?: number })?.code === 404) {
      resetCircuit()
      return null
    }
    tripCircuit()
    logStoreError('guardrail read failed', err)
    throw err
  }
}

/** One guardrail, or null when the policy has none configured. Never throws. */
export async function getGuardrail(
  tenantId: string,
  policyId: string
): Promise<PaygGuardrail | null> {
  if (isCosmosConfigured() && isCircuitOpen()) return null

  try {
    return await getGuardrailOrThrow(tenantId, policyId)
  } catch {
    return null
  }
}

/**
 * Create or replace a guardrail. Throws on failure — a silent write failure
 * would leave the operator believing a spend ceiling is armed when it is not.
 */
export async function saveGuardrail(guardrail: PaygGuardrail): Promise<void> {
  const doc = {
    ...guardrail,
    id: guardrailDocId(guardrail.policyId),
    type: GUARDRAIL_DOC_TYPE,
    // Never expire configuration.
    ttl: -1,
  }

  if (!isCosmosConfigured()) {
    const store = await readFileStore()
    store.guardrails[guardrail.tenantId] ??= {}
    store.guardrails[guardrail.tenantId][guardrail.policyId] = guardrail
    await writeFileStore(store)
    return
  }

  const container = await withTimeout(getPaygGuardrailsContainer(), 'container init')
  await withTimeout(container.items.upsert(doc), 'guardrail upsert')
  resetCircuit()
}

/** Remove a guardrail. Throws on failure, for the same reason as `saveGuardrail`. */
export async function deleteGuardrail(tenantId: string, policyId: string): Promise<void> {
  if (!isCosmosConfigured()) {
    const store = await readFileStore()
    if (store.guardrails[tenantId]) {
      delete store.guardrails[tenantId][policyId]
      await writeFileStore(store)
    }
    return
  }

  const container = await withTimeout(getPaygGuardrailsContainer(), 'container init')
  try {
    await withTimeout(container.item(guardrailDocId(policyId), tenantId).delete(), 'guardrail delete')
  } catch (err) {
    // Deleting something already gone is the caller's desired end state.
    if ((err as { code?: number })?.code !== 404) throw err
  }
  resetCircuit()
}

// ── Credit import ────────────────────────────────────────────────────────────

/**
 * Persist the latest imported credit report, replacing any previous one.
 * Throws on failure: the operator needs to know the upload did not land.
 */
export async function saveCreditImport(record: StoredCreditImport): Promise<void> {
  const doc = {
    ...record,
    id: creditImportDocId(record.tenantId),
    type: CREDIT_IMPORT_DOC_TYPE,
    // An expired import would read as "no credit data" and stop the credit
    // signal tripping, so it outlives the evaluation retention window.
    ttl: -1,
  }

  if (!isCosmosConfigured()) {
    const store = await readFileStore()
    store.creditImports[record.tenantId] = record
    await writeFileStore(store)
    return
  }

  const container = await withTimeout(getPaygGuardrailsContainer(), 'container init')
  await withTimeout(container.items.upsert(doc), 'credit import upsert')
  resetCircuit()
}

/**
 * The latest imported credit report, or null when none has been uploaded.
 * Throws `StoreUnavailableError` when the store cannot be read, so an outage is
 * not mistaken for "nothing uploaded".
 */
export async function getCreditImportOrThrow(tenantId: string): Promise<StoredCreditImport | null> {
  if (!isCosmosConfigured()) {
    try {
      const store = await readFileStore()
      return store.creditImports[tenantId] ?? null
    } catch (err) {
      logStoreError('file credit import read failed', err)
      throw toStoreUnavailable('governance-data', err, { target: 'file' })
    }
  }

  if (isCircuitOpen()) throw new StoreUnavailableError('governance-data', 'backend_unavailable')

  try {
    const container = getPaygGuardrailsContainerReadOnly()
    const { resource } = await withTimeout(
      container.item(creditImportDocId(tenantId), tenantId).read<StoredCreditImport>(),
      'credit import read'
    )
    resetCircuit()
    return resource ?? null
  } catch (err) {
    if ((err as { code?: number })?.code === 404) {
      resetCircuit()
      return null
    }
    tripCircuit()
    logStoreError('credit import read failed', err)
    throw toStoreUnavailable('governance-data', err, { notFound: 'container_not_found' })
  }
}

/** The latest imported credit report, or null when none was uploaded or it cannot be read. Never throws. */
export async function getCreditImport(tenantId: string): Promise<StoredCreditImport | null> {
  try {
    return await getCreditImportOrThrow(tenantId)
  } catch {
    return null
  }
}

// ── Evaluations ──────────────────────────────────────────────────────────────

/**
 * Record an evaluation for history. Best-effort: losing the history record must
 * not fail the enforcement that already happened.
 */
export async function recordEvaluation(evaluation: GuardrailEvaluation): Promise<void> {
  if (!isCosmosConfigured()) {
    try {
      const store = await readFileStore()
      const series = store.evaluations[evaluation.tenantId] ?? []
      series.push(evaluation)
      while (series.length > FILE_EVALUATION_LIMIT) series.shift()
      store.evaluations[evaluation.tenantId] = series
      await writeFileStore(store)
    } catch (err) {
      logStoreError('file evaluation write failed', err)
    }
    return
  }

  if (isCircuitOpen()) return

  try {
    const container = await withTimeout(getPaygGuardrailsContainer(), 'container init')
    await withTimeout(
      container.items.upsert({
        ...evaluation,
        id: evaluationDocId(evaluation.policyId, evaluation.evaluatedAt),
        type: EVALUATION_DOC_TYPE,
        ttl: getPaygEvaluationTtlSeconds(),
      }),
      'evaluation upsert'
    )
    resetCircuit()
  } catch (err) {
    tripCircuit()
    logStoreError('evaluation upsert failed', err)
  }
}

/**
 * Recent evaluations, newest first. Optionally scoped to one policy. Throws
 * `StoreUnavailableError` when the store cannot be read, so an outage is not
 * mistaken for "no evaluations".
 */
export async function listEvaluationsOrThrow(
  tenantId: string,
  options: { policyId?: string; limit?: number } = {}
): Promise<GuardrailEvaluation[]> {
  const { policyId, limit = 20 } = options

  if (!isCosmosConfigured()) {
    try {
      const store = await readFileStore()
      const series = [...(store.evaluations[tenantId] ?? [])].reverse()
      return (policyId ? series.filter((e) => e.policyId === policyId) : series).slice(0, limit)
    } catch (err) {
      logStoreError('file evaluation read failed', err)
      throw toStoreUnavailable('governance-data', err, { target: 'file' })
    }
  }

  if (isCircuitOpen()) throw new StoreUnavailableError('governance-data', 'backend_unavailable')

  try {
    const container = getPaygGuardrailsContainerReadOnly()
    const { resources } = await withTimeout(
      container.items
        .query<GuardrailEvaluation>(
          {
            query: `SELECT TOP @limit * FROM c
              WHERE c.type = @type AND c.tenantId = @tenantId
              ${policyId ? 'AND c.policyId = @policyId' : ''}
              ORDER BY c.evaluatedAt DESC`,
            parameters: [
              { name: '@limit', value: limit },
              { name: '@type', value: EVALUATION_DOC_TYPE },
              { name: '@tenantId', value: tenantId },
              ...(policyId ? [{ name: '@policyId', value: policyId }] : []),
            ],
          },
          { partitionKey: tenantId }
        )
        .fetchAll(),
      'evaluation query'
    )
    resetCircuit()
    return resources
  } catch (err) {
    tripCircuit()
    logStoreError('evaluation query failed', err)
    throw toStoreUnavailable('governance-data', err, { notFound: 'container_not_found' })
  }
}

/**
 * Recent evaluations, newest first. Optionally scoped to one policy.
 * Never throws; returns an empty list on failure.
 */
export async function listEvaluations(
  tenantId: string,
  options: { policyId?: string; limit?: number } = {}
): Promise<GuardrailEvaluation[]> {
  try {
    return await listEvaluationsOrThrow(tenantId, options)
  } catch {
    return []
  }
}

// ── Add-on install state ─────────────────────────────────────────────────────

/** Default state for a tenant that has never installed the add-on. */
function defaultAddonState(tenantId: string): PaygGuardrailsAddonState {
  return { tenantId, installed: false }
}

/**
 * Whether the guardrails add-on is installed for a tenant. Throws
 * `StoreUnavailableError` when the store cannot be read, so a page can say
 * "unavailable" instead of showing the false "not installed" state.
 */
export async function getAddonStateOrThrow(tenantId: string): Promise<PaygGuardrailsAddonState> {
  if (!isCosmosConfigured()) {
    try {
      const store = await readFileStore()
      return store.addons[tenantId] ?? defaultAddonState(tenantId)
    } catch (err) {
      logStoreError('file addon read failed', err)
      throw toStoreUnavailable('governance-data', err, { target: 'file' })
    }
  }

  if (isCircuitOpen()) throw new StoreUnavailableError('governance-data', 'backend_unavailable')

  try {
    const container = getPaygGuardrailsContainerReadOnly()
    const { resource } = await withTimeout(
      container.item(addonDocId(tenantId), tenantId).read<PaygGuardrailsAddonState>(),
      'addon read'
    )
    resetCircuit()
    return resource ?? defaultAddonState(tenantId)
  } catch (err) {
    if ((err as { code?: number })?.code === 404) {
      resetCircuit()
      return defaultAddonState(tenantId)
    }
    tripCircuit()
    logStoreError('addon read failed', err)
    throw toStoreUnavailable('governance-data', err, { notFound: 'container_not_found' })
  }
}

/**
 * Whether the guardrails add-on is installed for a tenant. Never throws — a
 * store outage must read as "not installed" (fail closed on the capability
 * that can unlink production environments) rather than take enforcement down.
 * Pages use `getAddonStateOrThrow` so an outage is not shown as "not installed".
 */
export async function getAddonState(tenantId: string): Promise<PaygGuardrailsAddonState> {
  try {
    return await getAddonStateOrThrow(tenantId)
  } catch {
    return defaultAddonState(tenantId)
  }
}

/**
 * Install or uninstall the guardrails add-on for a tenant. Throws on failure —
 * an admin who clicks "Install" or "Uninstall" must know whether the switch
 * actually moved, since it gates whether any guardrail can be enforced.
 */
export async function setAddonInstalled(
  tenantId: string,
  installed: boolean,
  actor: string | undefined
): Promise<PaygGuardrailsAddonState> {
  const existing = await getAddonState(tenantId)
  const now = new Date().toISOString()

  const state: PaygGuardrailsAddonState = installed
    ? {
        tenantId,
        installed: true,
        installedAt: now,
        installedBy: actor,
        // Preserve prior uninstall history rather than erasing it.
        ...(existing.uninstalledAt ? { uninstalledAt: existing.uninstalledAt } : {}),
        ...(existing.uninstalledBy ? { uninstalledBy: existing.uninstalledBy } : {}),
      }
    : {
        tenantId,
        installed: false,
        // Preserve when it was first installed, so reinstalling can show history.
        ...(existing.installedAt ? { installedAt: existing.installedAt } : {}),
        ...(existing.installedBy ? { installedBy: existing.installedBy } : {}),
        uninstalledAt: now,
        uninstalledBy: actor,
      }

  const doc = {
    ...state,
    id: addonDocId(tenantId),
    type: ADDON_DOC_TYPE,
    // Never expire: losing this document would silently re-arm or disarm the
    // whole capability depending on which way the default falls.
    ttl: -1,
  }

  if (!isCosmosConfigured()) {
    const store = await readFileStore()
    store.addons[tenantId] = state
    await writeFileStore(store)
    return state
  }

  const container = await withTimeout(getPaygGuardrailsContainer(), 'container init')
  await withTimeout(container.items.upsert(doc), 'addon upsert')
  resetCircuit()
  return state
}
