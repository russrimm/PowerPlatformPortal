import { isCosmosConfigured } from '@/lib/cosmosConfig'
import { worstStatus } from './classify'
import { REASON_TEXT } from './reasons'
import type {
  BackendHealth,
  BackendId,
  Durability,
  ObservedState,
  OverallStatus,
  StorageHealthReport,
  StorageReason,
  StorageStatus,
  StoreBackend,
  StoreHealth,
  StoreId,
} from './types'

/**
 * The portal's persistence inventory and the rules that turn probe results into
 * plain statements about durability.
 *
 * Every state store the portal owns is listed here exactly once. docs/STORAGE.md
 * documents the same list (tests keep the two in step). Stores and backends:
 *
 * - sessions .......... OAuth/OBO tokens by session ID. Redis (`session:<id>`, 24 h TTL),
 *                       else a process-local Map (`globalThis.__tokenStore_memoryMap`).
 * - rate-limits ....... Sliding windows. Redis, else a process-local Map.
 * - human-review ...... Review requests. Redis only in production; memory in development.
 * - user-settings ..... Per-user settings. Cosmos DB only; no fallback.
 * - audit ............. Security audit trail. Cosmos DB only; write failures are logged, not raised.
 * - governance-data ... Drift baselines and snapshots, pay-as-you-go guardrails, alert settings.
 *                       Cosmos DB, else single-writer JSON files in App_Data.
 * - change-freeze ..... Declared freeze windows. Cosmos DB (audit container), else process memory.
 * - tenant-registry ... Registered tenants and per-tenant role overrides. JSON files in App_Data only.
 * - storage-history ... Per-tenant environment storage trends. JSON files in PORTAL_STORAGE_HISTORY_DIR
 *                       (default: the OS temporary directory).
 * - caches ............ Response cache and delegated-token cache. Memory by design (the response
 *                       cache also uses Redis when available); losing them only costs a refetch.
 */

export interface StoreCatalogEntry {
  id: StoreId
  name: string
  holds: string
}

export const STORE_CATALOG: readonly StoreCatalogEntry[] = [
  { id: 'sessions', name: 'Sessions', holds: 'Sign-in tokens for each browser session' },
  { id: 'rate-limits', name: 'Rate limits', holds: 'Request counts per user and per route' },
  { id: 'human-review', name: 'Human review requests', holds: 'Review requests raised by Copilot Studio workflows' },
  { id: 'user-settings', name: 'Saved user settings', holds: 'Per-user portal preferences' },
  { id: 'audit', name: 'Audit trail', holds: 'Records of privileged actions' },
  { id: 'governance-data', name: 'Drift, guardrail and alert data', holds: 'Drift baselines and snapshots, pay-as-you-go guardrails, alert settings' },
  { id: 'change-freeze', name: 'Change-freeze windows', holds: 'Freeze windows declared in the portal' },
  { id: 'tenant-registry', name: 'Tenants and roles', holds: 'Registered tenants and per-tenant role overrides' },
  { id: 'storage-history', name: 'Environment storage history', holds: 'Daily storage trend snapshots per tenant' },
  { id: 'caches', name: 'Response and token caches', holds: 'Short-lived copies of upstream responses and tokens' },
]

export const LIMITS: readonly string[] = [
  'A passing check shows the backend answers now. It does not prove data survives a restart; follow the restart verification steps in docs/STORAGE.md.',
  'Redis checks write and delete one short-lived canary key. They cannot show whether the Redis server itself keeps data across its own restarts.',
  'Cosmos DB checks are read-only, so whether the runtime identity may write is not tested here. Verify it by saving a setting.',
  'Local files are single-writer. Running more than one portal instance against the same files is unsupported, and this check cannot detect it.',
]

const PHRASE: Record<StorageStatus, string> = {
  ok: 'healthy',
  degraded: 'degraded',
  unreachable: 'unreachable',
  unauthorized: 'not authorized',
  misconfigured: 'misconfigured',
  'not-configured': 'not configured',
}

/** A slow or throttled backend still answers, so what it stores is still kept. */
function stillWorks(status: StorageStatus, reason: StorageReason): boolean {
  return status === 'ok' || (status === 'degraded' && (reason === 'slow_response' || reason === 'throttled'))
}

interface Verdict {
  status: StorageStatus
  reason: StorageReason
}

interface Context {
  backends: Record<BackendId, BackendHealth>
  env: NodeJS.ProcessEnv
  observed: readonly ObservedState[]
}

function store(
  id: StoreId,
  backend: StoreBackend,
  durability: Durability,
  verdict: Verdict,
  headline: string,
  consequence: string,
): StoreHealth {
  const entry = STORE_CATALOG.find(candidate => candidate.id === id) as StoreCatalogEntry
  return { id, name: entry.name, backend, durability, status: verdict.status, reason: verdict.reason, headline, consequence }
}

/** The verdict for the parts of Cosmos DB a store uses, rather than the whole account. */
function cosmosVerdict(cosmos: BackendHealth, containers: readonly string[]): Verdict {
  if (!cosmos.details?.length) return { status: cosmos.status, reason: cosmos.reason }
  const relevant = cosmos.details.filter(detail => detail.name === 'database' || containers.includes(detail.name))
  const worst = worstStatus(relevant.map(detail => detail.status))
  if (worst !== 'ok') {
    const first = relevant.find(detail => detail.status === worst) as (typeof relevant)[number]
    return { status: worst, reason: first.reason }
  }
  return cosmos.status === 'degraded' && cosmos.reason === 'slow_response'
    ? { status: 'degraded', reason: 'slow_response' }
    : { status: 'ok', reason: 'ok' }
}

function redisBacked(
  id: 'sessions' | 'rate-limits',
  component: 'sessions' | 'rate-limits',
  ctx: Context,
  durableConsequence: string,
  memoryConsequence: string,
): StoreHealth {
  const redis = ctx.backends.redis
  const observed = ctx.observed.find(entry => entry.component === component)
  const verdict: Verdict = { status: redis.status, reason: redis.reason }

  if (redis.status === 'not-configured') {
    const headline = redis.reason === 'disabled_in_development'
      ? 'In memory only (Redis is off in local development), lost on restart'
      : 'In memory only, lost on restart'
    return store(id, 'memory', 'memory-only', verdict, headline, memoryConsequence)
  }
  if (stillWorks(redis.status, redis.reason)) {
    if (observed?.mode === 'fallback') {
      return store(
        id,
        'memory',
        'memory-only',
        { status: 'degraded', reason: 'backend_unavailable' },
        'Using memory since Redis last failed, lost on restart',
        memoryConsequence,
      )
    }
    return store(
      id,
      'redis',
      'durable',
      verdict,
      redis.status === 'ok' ? 'Redis, healthy' : 'Redis, slow',
      durableConsequence,
    )
  }
  return store(id, 'memory', 'memory-only', verdict, `Redis ${PHRASE[redis.status]}: using memory, lost on restart`, memoryConsequence)
}

function cosmosOnly(
  id: 'user-settings' | 'audit',
  ctx: Context,
  containers: readonly string[],
  copy: { ok: string; unavailable: string; headlineUnavailable: string },
): StoreHealth {
  const verdict = cosmosVerdict(ctx.backends.cosmos, containers)
  if (id === 'audit') {
    const failing = ctx.observed.find(entry => entry.component === 'audit' && entry.failing)
    if (failing && stillWorks(verdict.status, verdict.reason)) {
      return store(id, 'cosmos', 'unavailable', { status: 'degraded', reason: failing.lastFailureReason ?? 'unexpected_error' },
        'Audit writes are failing right now', copy.unavailable)
    }
  }
  if (stillWorks(verdict.status, verdict.reason)) {
    return store(id, 'cosmos', 'durable', verdict, verdict.status === 'ok' ? 'Cosmos DB, healthy' : 'Cosmos DB, slow', copy.ok)
  }
  const headline = verdict.status === 'not-configured'
    ? `Cosmos DB is not configured: ${copy.headlineUnavailable}`
    : `Cosmos DB ${PHRASE[verdict.status]}: ${copy.headlineUnavailable}`
  return store(id, 'cosmos', 'unavailable', verdict, headline, copy.unavailable)
}

function fileVerdict(backend: BackendHealth, names: readonly string[]): Verdict {
  if (backend.status === 'ok') return { status: 'ok', reason: 'ok' }
  // A store is affected by the files it uses, not by a problem in another store's file.
  const failing = backend.details?.find(detail => names.includes(detail.name) && detail.status !== 'ok')
  if (failing) return { status: failing.status, reason: failing.reason }
  if (backend.reason === 'ephemeral_location') return { status: backend.status, reason: backend.reason }
  const otherFileFailed = backend.details?.some(detail => detail.status !== 'ok') ?? false
  return otherFileFailed ? { status: 'ok', reason: 'ok' } : { status: backend.status, reason: backend.reason }
}

function fileStore(id: StoreId, backend: BackendHealth, names: readonly string[], where: string): StoreHealth {
  const verdict = fileVerdict(backend, names)
  if (verdict.reason === 'ephemeral_location') {
    return store(id, 'file', 'ephemeral-file', verdict, `Temporary directory (${where}), may be cleared on restart`,
      'History is lost when the host clears its temporary directory. Set PORTAL_STORAGE_HISTORY_DIR to a persistent private directory.')
  }
  if (verdict.status === 'ok') {
    return store(id, 'file', 'single-writer-file', verdict, `Local file (${where}), single instance only`,
      'Survives a restart only if the directory is on persistent storage. Unsafe with more than one instance.')
  }
  const readable = verdict.reason === 'store_file_invalid' || verdict.reason === 'store_file_unreadable'
  return store(
    id,
    'file',
    'unavailable',
    verdict,
    readable ? 'A data file is unreadable, so this data fails closed' : `Local directory ${PHRASE[verdict.status]}: data cannot be saved`,
    readable
      ? 'The portal refuses to treat an unreadable file as empty and will not overwrite it. Restore it from a backup or repair it.'
      : 'Changes are rejected or not recorded until the directory is writable.',
  )
}

export function buildStoreHealth(ctx: Context): StoreHealth[] {
  const { backends, env } = ctx
  const cosmosConfigured = isCosmosConfigured(env)
  const production = env.NODE_ENV === 'production'

  const governance: StoreHealth = cosmosConfigured
    ? (() => {
        const verdict = cosmosVerdict(backends.cosmos, ['drift-snapshots', 'payg-guardrails'])
        return stillWorks(verdict.status, verdict.reason)
          ? store('governance-data', 'cosmos', 'durable', verdict, verdict.status === 'ok' ? 'Cosmos DB, healthy' : 'Cosmos DB, slow',
              'Baselines, guardrails and alert settings survive restarts and are shared across instances.')
          : store('governance-data', 'cosmos', 'unavailable', verdict, `Cosmos DB ${PHRASE[verdict.status]}: baselines, guardrails and alert settings read as empty and cannot be saved`,
              'Pages show no baseline, no guardrails and alerts off until this is fixed. Pay-as-you-go enforcement reports an error instead of a clean run.')
      })()
    : (() => {
        const file = fileStore('governance-data', backends['app-data'], ['alert-settings', 'drift-baselines', 'payg-guardrails'], 'App_Data')
        return { ...file, headline: file.durability === 'single-writer-file' ? 'Local files in App_Data, single instance only (Cosmos DB is not configured)' : file.headline }
      })()

  const freeze: StoreHealth = cosmosConfigured
    ? (() => {
        const verdict = cosmosVerdict(backends.cosmos, ['audit'])
        return stillWorks(verdict.status, verdict.reason)
          ? store('change-freeze', 'cosmos', 'durable', verdict, verdict.status === 'ok' ? 'Cosmos DB, healthy' : 'Cosmos DB, slow',
              'Windows survive restarts. Windows set in CHANGE_FREEZE_WINDOWS_JSON come from configuration.')
          : store('change-freeze', 'cosmos', 'unavailable', verdict, `Cosmos DB ${PHRASE[verdict.status]}: freeze windows cannot be read or saved`,
              'Windows declared in the portal cannot be read or changed until this is fixed.')
      })()
    : store('change-freeze', 'memory', 'memory-only', { status: 'not-configured', reason: 'not_configured' },
        'In memory only, lost on restart (Cosmos DB is not configured)',
        'Windows declared in the portal disappear on restart. Windows set in CHANGE_FREEZE_WINDOWS_JSON are reloaded from configuration.')

  const review: StoreHealth = (() => {
    const redis = backends.redis
    const verdict: Verdict = { status: redis.status, reason: redis.reason }
    if (stillWorks(redis.status, redis.reason)) {
      return store('human-review', 'redis', 'durable', verdict, redis.status === 'ok' ? 'Redis, healthy' : 'Redis, slow',
        'Review requests survive restarts and are shared across instances.')
    }
    if (redis.status === 'not-configured' && !production) {
      return store('human-review', 'memory', 'memory-only', verdict, 'In memory only (development), lost on restart',
        'Review requests are lost on restart. Production requires Redis.')
    }
    const why = redis.status === 'not-configured' ? 'Redis is not configured' : `Redis ${PHRASE[redis.status]}`
    return store('human-review', 'redis', 'unavailable', verdict, `${why}: review requests cannot be saved or read`,
      'The review queue returns an error instead of falling back to memory.')
  })()

  const stores: Record<StoreId, StoreHealth> = {
    sessions: redisBacked('sessions', 'sessions', ctx,
      'Sessions survive a portal restart and are shared across instances. If the Redis server itself restarts without persistence, people sign in again.',
      'Every restart signs everyone out (they must sign in again), and a request that reaches another instance has no session.'),
    'rate-limits': redisBacked('rate-limits', 'rate-limits', ctx,
      'Limits are shared across instances.',
      'Limits are counted per process, so the effective limit grows with the instance count, and a restart resets them.'),
    'human-review': review,
    'user-settings': cosmosOnly('user-settings', ctx, ['user-settings'], {
      ok: 'Saved settings survive restarts.',
      unavailable: 'Saving or loading settings returns an error until this is fixed. There is no local fallback.',
      headlineUnavailable: 'saved settings cannot be read or saved',
    }),
    audit: cosmosOnly('audit', ctx, ['audit'], {
      ok: 'Privileged actions are recorded durably.',
      unavailable: 'Privileged actions still succeed but leave no durable audit record.',
      headlineUnavailable: 'audit records are not being kept',
    }),
    'governance-data': governance,
    'change-freeze': freeze,
    'tenant-registry': fileStore('tenant-registry', backends['app-data'], ['tenant-registry', 'tenant-rbac'], 'App_Data'),
    'storage-history': fileStore('storage-history', backends['storage-history'], [], 'PORTAL_STORAGE_HISTORY_DIR'),
    caches: store('caches', 'memory', 'memory-only', { status: 'ok', reason: 'ok' }, 'In memory by design',
      'Caches refill after a restart. There is nothing to recover.'),
  }

  return STORE_CATALOG.map(entry => stores[entry.id])
}

export function summarize(stores: readonly StoreHealth[]): StorageHealthReport['overall'] {
  const relevant = stores.filter(entry => entry.id !== 'caches')
  const failing = relevant.filter(entry =>
    entry.status === 'unreachable' || entry.status === 'unauthorized' || entry.status === 'misconfigured')
  if (failing.length > 0) {
    return { status: 'failing' satisfies OverallStatus, summary: `Action needed: ${failing.map(entry => entry.name).join(', ')}.` }
  }
  const attention = relevant.filter(entry =>
    entry.durability === 'memory-only' || entry.durability === 'ephemeral-file' || entry.durability === 'unavailable' || entry.status === 'degraded')
  if (attention.length > 0) {
    return { status: 'attention' satisfies OverallStatus, summary: `Some data is not durable: ${attention.map(entry => entry.name).join(', ')}.` }
  }
  return { status: 'ok' satisfies OverallStatus, summary: 'Every store is healthy and durable.' }
}

export function describeReason(reason: StorageReason): string {
  return REASON_TEXT[reason]
}
