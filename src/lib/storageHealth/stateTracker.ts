import { logger } from '@/lib/logger'
import { isRedisEnabledForRuntime } from '@/lib/redisConfig'
import { classifyBackendError } from './classify'
import type { ObservedState, StorageComponent, StorageReason } from './types'

/**
 * Passive, in-process record of when a component is running on a fallback or a
 * runtime write failed. It makes silent fallbacks visible in the storage
 * health report and in the logs, and logs once per state change so an outage
 * is one line, not one line per request.
 *
 * Nothing here reads or logs error text: failures are reduced to a closed
 * reason code first. This module imports only the logger and pure helpers so
 * the token store and rate limiter can use it without pulling in Redis.
 */

interface Tracked {
  mode: 'primary' | 'fallback'
  since: number
  reason: StorageReason
  failing: boolean
  lastFailureAt: number | null
  lastFailureReason: StorageReason | null
}

declare global {
  var __portal360StorageState: Map<StorageComponent, Tracked> | undefined
}

const LABELS: Record<StorageComponent, string> = {
  sessions: 'Sessions',
  'rate-limits': 'Rate limits',
  'response-cache': 'Response cache',
  audit: 'Audit trail',
}

const FALLBACK_CONSEQUENCE: Record<StorageComponent, string> = {
  sessions: 'sessions are kept in process memory only: lost on restart and not shared across instances.',
  'rate-limits': 'limits are counted per process, so the effective limit grows with the instance count.',
  'response-cache': 'cached responses are kept per process only.',
  audit: 'privileged actions still succeed but leave no durable audit record.',
}

function states(): Map<StorageComponent, Tracked> {
  return (globalThis.__portal360StorageState ??= new Map())
}

function entry(component: StorageComponent): Tracked | undefined {
  return states().get(component)
}

/**
 * Notes whether a component is on its shared backend (`primary`) or a local
 * fallback. Logs only when the mode changes. A healthy first observation is
 * not logged.
 */
export function recordStorageMode(component: StorageComponent, mode: 'primary' | 'fallback', reason: StorageReason = 'ok'): void {
  const current = entry(component)
  if (!current) {
    states().set(component, {
      mode,
      since: Date.now(),
      reason,
      failing: false,
      lastFailureAt: null,
      lastFailureReason: null,
    })
    if (mode === 'fallback') logFallback(component, reason)
    return
  }
  if (current.mode === mode) return
  current.mode = mode
  current.since = Date.now()
  current.reason = reason
  if (mode === 'fallback') logFallback(component, reason)
  else logger.info(`[Storage] ${LABELS[component]}: the shared store is reachable again.`)
}

function logFallback(component: StorageComponent, reason: StorageReason): void {
  logger.warn(
    `[Storage] ${LABELS[component]}: the shared store is unavailable (${reason}); ${FALLBACK_CONSEQUENCE[component]} ` +
      'Check Admin > Tenants & roles > Storage and durability.',
  )
}

/** For components whose shared backend is Redis. Ignored when Redis is not expected in this runtime. */
export function noteRedisBackedMode(component: StorageComponent, usedRedis: boolean): void {
  if (!isRedisEnabledForRuntime()) return
  recordStorageMode(component, usedRedis ? 'primary' : 'fallback', usedRedis ? 'ok' : 'backend_unavailable')
}

export function recordStorageFailure(component: StorageComponent, error: unknown): void {
  const { reason } = classifyBackendError(error)
  const current = entry(component) ?? {
    mode: 'primary' as const,
    since: Date.now(),
    reason: 'ok' as StorageReason,
    failing: false,
    lastFailureAt: null,
    lastFailureReason: null,
  }
  states().set(component, current)
  const changed = !current.failing || current.lastFailureReason !== reason
  current.failing = true
  current.lastFailureAt = Date.now()
  current.lastFailureReason = reason
  if (changed) {
    logger.warn(`[Storage] ${LABELS[component]}: a write failed (${reason}); ${FALLBACK_CONSEQUENCE[component]}`)
  }
}

export function recordStorageSuccess(component: StorageComponent): void {
  const current = entry(component)
  if (!current?.failing) return
  current.failing = false
  logger.info(`[Storage] ${LABELS[component]}: writes are succeeding again.`)
}

export function getObservedStates(): ObservedState[] {
  return [...states()].map(([component, tracked]) => ({
    component,
    mode: tracked.mode,
    since: new Date(tracked.since).toISOString(),
    reason: tracked.reason,
    failing: tracked.failing,
    lastFailureAt: tracked.lastFailureAt === null ? null : new Date(tracked.lastFailureAt).toISOString(),
    lastFailureReason: tracked.lastFailureReason,
  }))
}

/** Exposed for tests. */
export function _resetStorageStateForTests(): void {
  globalThis.__portal360StorageState = undefined
}
