import 'server-only'

import { logger } from '@/lib/logger'
import { classifyBackendError } from './classify'
import { probeAppData, probeCosmos, probeRedis, probeStorageHistory } from './probes'
import { getObservedStates } from './stateTracker'
import { buildStoreHealth, LIMITS, summarize } from './stores'
import type { BackendHealth, BackendId, StorageHealthReport, StorageStatus } from './types'

/**
 * On-demand storage health with a short cache.
 *
 * Probes run only when someone asks (the admin page or the readiness endpoint)
 * or when the optional in-process scheduler fires. Results are cached so a
 * burst of requests costs one probe per backend:
 *
 * - `cacheTtlMs` (30 s): a normal request reuses the last result.
 * - `minRefreshMs` (10 s): an explicit refresh is ignored until the last result
 *   is at least this old.
 * - Concurrent callers share one in-flight probe.
 * - Each probe is bounded by `probeTimeoutMs`; a probe that never answers is
 *   reported as an unreachable timeout.
 *
 * A change in a backend's status is logged once, with reason codes only.
 */

export interface StorageProbes {
  redis: () => Promise<BackendHealth>
  cosmos: () => Promise<BackendHealth>
  appData: () => Promise<BackendHealth>
  storageHistory: () => Promise<BackendHealth>
}

export interface StorageHealthServiceOptions {
  probes?: Partial<StorageProbes>
  env?: NodeJS.ProcessEnv
  now?: () => number
  cacheTtlMs?: number
  minRefreshMs?: number
  probeTimeoutMs?: number
}

export const DEFAULT_CACHE_TTL_MS = 30_000
export const DEFAULT_MIN_REFRESH_MS = 10_000
export const DEFAULT_PROBE_TIMEOUT_MS = 8_000

const BACKEND_ORDER: BackendId[] = ['redis', 'cosmos', 'app-data', 'storage-history']
const LABELS: Record<BackendId, string> = {
  redis: 'Redis',
  cosmos: 'Cosmos DB',
  'app-data': 'Local data files',
  'storage-history': 'Storage history files',
}

async function runProbe(id: BackendId, probe: () => Promise<BackendHealth>, timeoutMs: number): Promise<BackendHealth> {
  const started = Date.now()
  try {
    const result = await Promise.race([
      probe(),
      new Promise<'timeout'>(resolve => {
        const timer = setTimeout(() => resolve('timeout'), timeoutMs)
        timer.unref?.()
      }),
    ])
    if (result !== 'timeout') return result
    return { id, label: LABELS[id], status: 'unreachable', reason: 'timeout', latencyMs: Date.now() - started, checkedAt: new Date().toISOString() }
  } catch (error) {
    const { status, reason } = classifyBackendError(error)
    return { id, label: LABELS[id], status, reason, latencyMs: Date.now() - started, checkedAt: new Date().toISOString() }
  }
}

const FAILING: ReadonlySet<StorageStatus> = new Set(['degraded', 'unreachable', 'unauthorized', 'misconfigured'])

export function createStorageHealthService(options: StorageHealthServiceOptions = {}) {
  const now = options.now ?? Date.now
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  const minRefreshMs = options.minRefreshMs ?? DEFAULT_MIN_REFRESH_MS
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  const env = options.env ?? process.env
  const probes: StorageProbes = {
    redis: () => probeRedis(),
    cosmos: () => probeCosmos(),
    appData: () => probeAppData(),
    storageHistory: () => probeStorageHistory(),
    ...options.probes,
  }

  let cached: { report: StorageHealthReport; at: number } | null = null
  let inflight: Promise<StorageHealthReport> | null = null
  const lastStatus = new Map<BackendId, StorageStatus>()

  function logChanges(backends: BackendHealth[]): void {
    for (const backend of backends) {
      const previous = lastStatus.get(backend.id)
      lastStatus.set(backend.id, backend.status)
      if (previous === backend.status) continue
      if (FAILING.has(backend.status)) {
        logger.warn(`[StorageHealth] ${backend.label}: ${backend.status} (${backend.reason}). See Admin > Tenants & roles > Storage and durability.`)
      } else if (previous !== undefined && FAILING.has(previous)) {
        logger.info(`[StorageHealth] ${backend.label}: ${backend.status} again (${backend.reason}).`)
      }
    }
  }

  async function probeAll(): Promise<StorageHealthReport> {
    const results = await Promise.all([
      runProbe('redis', probes.redis, probeTimeoutMs),
      runProbe('cosmos', probes.cosmos, probeTimeoutMs),
      runProbe('app-data', probes.appData, probeTimeoutMs),
      runProbe('storage-history', probes.storageHistory, probeTimeoutMs),
    ])
    const backends = BACKEND_ORDER.map(id => results.find(result => result.id === id) as BackendHealth)
    logChanges(backends)
    return build(backends)
  }

  function build(backends: BackendHealth[]): StorageHealthReport {
    const byId = Object.fromEntries(backends.map(backend => [backend.id, backend])) as Record<BackendId, BackendHealth>
    const observed = getObservedStates()
    const stores = buildStoreHealth({ backends: byId, env, observed })
    return {
      checkedAt: new Date(now()).toISOString(),
      cached: false,
      ageSeconds: 0,
      overall: summarize(stores),
      backends,
      stores,
      observed,
      limits: [...LIMITS],
    }
  }

  function fromCache(entry: { report: StorageHealthReport; at: number }): StorageHealthReport {
    // Stores are rebuilt from the cached probes so runtime observations stay current.
    const rebuilt = build(entry.report.backends)
    return {
      ...rebuilt,
      checkedAt: entry.report.checkedAt,
      cached: true,
      ageSeconds: Math.max(0, Math.round((now() - entry.at) / 1000)),
    }
  }

  async function getReport(request: { refresh?: boolean } = {}): Promise<StorageHealthReport> {
    if (inflight) return inflight
    if (cached) {
      const age = now() - cached.at
      if (age < minRefreshMs || (!request.refresh && age < cacheTtlMs)) return fromCache(cached)
    }
    const run = probeAll()
      .then(report => {
        cached = { report, at: now() }
        return report
      })
      .finally(() => {
        inflight = null
      })
    inflight = run
    return run
  }

  return {
    getReport,
    /** Exposed for tests. */
    reset(): void {
      cached = null
      inflight = null
      lastStatus.clear()
    },
  }
}

declare global {
  var __portal360StorageHealthService: ReturnType<typeof createStorageHealthService> | undefined
}

/** The process-wide instance, kept on `globalThis` so dev-server module reloads share one cache. */
export function getStorageHealth(request: { refresh?: boolean } = {}): Promise<StorageHealthReport> {
  globalThis.__portal360StorageHealthService ??= createStorageHealthService()
  return globalThis.__portal360StorageHealthService.getReport(request)
}

/** Exposed for tests. */
export function _resetStorageHealthForTests(): void {
  globalThis.__portal360StorageHealthService = undefined
}
