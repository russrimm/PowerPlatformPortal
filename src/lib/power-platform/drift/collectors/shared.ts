import 'server-only'

import type { DriftSignalId, DriftSignalResult, DriftValue } from '../types'
import { causeFromDelegatedAuth } from '@/lib/accessCause'
import type { TileCause } from '@/lib/power-platform/posture'

/**
 * Shared plumbing for drift collectors.
 *
 * Every collector is best-effort: it either returns facts or reports why it
 * could not. A collector must never throw, because one unavailable API would
 * otherwise blank the whole drift report.
 */

/** Per-request ceiling for a single upstream call. */
export const COLLECTOR_TIMEOUT_MS = 20_000

/** Environment metadata resolved once and shared by the fan-out collectors. */
export interface EnvironmentSummary {
  environmentId: string
  displayName: string
  environmentSku: string | null
  isManaged: boolean | null
  state: string | null
  createdTime: string | null
}

export interface CollectorContext {
  tenantId: string
  /** Empty when the environment collector itself failed. */
  environments: EnvironmentSummary[]
}

/**
 * Fan-out ceiling for per-environment collectors. Power Platform licensing APIs
 * throttle aggressively, and a tenant with hundreds of environments would
 * otherwise blow the route's time budget.
 */
export const MAX_ENVIRONMENT_FANOUT = 60

/** Bounded concurrency so a fan-out cannot burst into upstream throttling. */
export const FANOUT_CONCURRENCY = 6

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0

  async function run(): Promise<void> {
    for (;;) {
      const index = cursor++
      if (index >= items.length) return
      results[index] = await worker(items[index])
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, run)
  await Promise.all(workers)
  return results
}

/** JSON fetch with a hard timeout. Returns null on any non-OK or transport failure. */
export async function fetchJson<T = unknown>(
  url: string,
  init: RequestInit,
  label: string
): Promise<{ ok: true; data: T } | { ok: false; status: number | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), COLLECTOR_TIMEOUT_MS)

  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    if (!response.ok) {
      console.warn(`[pp-drift:${label}] upstream HTTP ${response.status}`)
      return { ok: false, status: response.status }
    }
    const data = (await response.json()) as T
    return { ok: true, data }
  } catch (error) {
    console.warn(
      `[pp-drift:${label}] request failed:`,
      error instanceof Error ? error.message : error
    )
    return { ok: false, status: null }
  } finally {
    clearTimeout(timer)
  }
}

/** Marks a signal as not collected, with a client-safe reason. */
export function unavailable(
  signal: DriftSignalId,
  note: string,
  startedAt?: number,
  why?: TileCause
): DriftSignalResult {
  return {
    signal,
    status: 'unavailable',
    facts: [],
    note,
    ...(why ?? {}),
    durationMs: startedAt ? Date.now() - startedAt : undefined,
  }
}

export function unauthorized(
  signal: DriftSignalId,
  note: string,
  startedAt?: number,
  why?: TileCause
): DriftSignalResult {
  return {
    signal,
    status: 'unauthorized',
    facts: [],
    note,
    ...(why ?? {}),
    durationMs: startedAt ? Date.now() - startedAt : undefined,
  }
}

/**
 * Result for an upstream call that returned a non-OK HTTP status. A 401 or 403
 * is the service refusing this account, which is a different problem from the
 * service being down, so the two are reported separately.
 */
export function upstreamFailure(
  signal: DriftSignalId,
  status: number | null,
  note: string,
  startedAt?: number
): DriftSignalResult {
  if (status === 401 || status === 403) {
    return unauthorized(signal, note, startedAt, { cause: 'service_denied' })
  }
  return unavailable(signal, note, startedAt, { cause: 'service_unavailable' })
}

/**
 * Wrap a collector so a thrown error becomes an `unavailable` result rather
 * than failing the whole report. Delegated consent failures are reported
 * distinctly so the UI can prompt for re-consent instead of showing a generic
 * "unavailable".
 */
export async function safeCollect(
  signal: DriftSignalId,
  collector: () => Promise<DriftSignalResult>
): Promise<DriftSignalResult> {
  const startedAt = Date.now()
  try {
    const result = await collector()
    return { ...result, durationMs: result.durationMs ?? Date.now() - startedAt }
  } catch (error) {
    const { isDelegatedAuthRequiredError } = await import('@/lib/auth/errors')
    if (isDelegatedAuthRequiredError(error)) {
      return unauthorized(
        signal,
        'Your account needs to re-consent before this signal can be collected.',
        startedAt,
        causeFromDelegatedAuth(error)
      )
    }
    // The real error is logged; the note stays generic so nothing upstream
    // leaks into the response body.
    console.error(`[pp-drift:${signal}] collector failed:`, error)
    return unavailable(signal, 'This signal could not be collected.', startedAt, { cause: 'service_unavailable' })
  }
}

export function toNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

export function toStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

export function toBoolOrNull(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  return null
}

/** Round to a fixed precision so float noise cannot register as drift. */
export function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

export type { DriftValue }
