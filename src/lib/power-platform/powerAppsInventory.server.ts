import 'server-only'

import { fetchWithTimeout, isUpstreamTimeoutError } from '@/lib/fetchWithTimeout'
import { INVENTORY_QUERY_URL } from '@/lib/power-platform-inventory-api'
import { buildEnvironmentAppsQuery, buildPowerAppCountQuery, POWER_APP_QUERY_GROUPS, type PowerAppQueryGroup } from './powerAppsInventoryQuery'
import type { InventoryQuery } from './inventoryQuery'
import type { PowerAppKind, PowerAppTypeStatus, PowerAppUnavailableReason, SummaryCountRow } from './powerAppKinds'

export type { PowerAppTypeStatus, PowerAppUnavailableReason }

export const DEFAULT_APPS_PAGE_SIZE = 250
export const DEFAULT_APPS_MAX_PAGES = 4
const QUERY_TIMEOUT_MS = 30_000
const MAX_CONCURRENT_QUERIES = 2

class InventoryQueryFailure extends Error {
  constructor(readonly reason: PowerAppUnavailableReason, readonly retryAfterSeconds?: number) {
    super(reason)
  }
}

interface InventoryPage {
  data: Record<string, unknown>[]
  skipToken: string | null
}

async function postInventoryQuery(token: string, query: InventoryQuery, signal?: AbortSignal): Promise<InventoryPage> {
  let response: Response
  try {
    response = await fetchWithTimeout(INVENTORY_QUERY_URL, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(query),
    }, { timeoutMs: QUERY_TIMEOUT_MS })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new InventoryQueryFailure(isUpstreamTimeoutError(error) ? 'timeout' : 'upstream_error')
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    if (response.status === 429) {
      const retryAfter = Number.parseInt(response.headers.get('Retry-After') ?? '', 10)
      throw new InventoryQueryFailure('rate_limited', Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 60)
    }
    if (response.status === 401 || response.status === 403) throw new InventoryQueryFailure('access_denied')
    throw new InventoryQueryFailure('upstream_error')
  }

  const body: unknown = await response.json().catch(() => null)
  const data = body && typeof body === 'object' ? (body as { data?: unknown }).data : undefined
  if (!Array.isArray(data) || data.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
    throw new InventoryQueryFailure('invalid_response')
  }
  const skipToken = (body as { skipToken?: unknown }).skipToken
  return { data: data as Record<string, unknown>[], skipToken: typeof skipToken === 'string' && skipToken ? skipToken : null }
}

async function mapWithLimit<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const run = async () => {
    for (;;) {
      const index = cursor++
      if (index >= items.length) return
      results[index] = await worker(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
  return results
}

function statusFor(group: PowerAppQueryGroup, patch: Pick<PowerAppTypeStatus, 'status' | 'count' | 'truncated'> & Partial<PowerAppTypeStatus>): PowerAppTypeStatus {
  return { id: group.id, resourceType: group.resourceType, label: group.label, kinds: [...group.kinds], ...patch }
}

function reasonFields(error: unknown): Pick<PowerAppTypeStatus, 'reason' | 'retryAfterSeconds'> {
  if (!(error instanceof InventoryQueryFailure)) throw error
  return { reason: error.reason, ...(error.retryAfterSeconds ? { retryAfterSeconds: error.retryAfterSeconds } : {}) }
}

function failureStatus(group: PowerAppQueryGroup, error: unknown, count = 0): PowerAppTypeStatus {
  return statusFor(group, { status: 'unavailable', count, truncated: false, ...reasonFields(error) })
}

export interface ListEnvironmentAppsOptions {
  token: string
  environmentId: string
  /** Page size per type. */
  top?: number
  /** Pages followed per type before the result is reported as truncated. */
  maxPages?: number
  signal?: AbortSignal
}

export interface ListEnvironmentAppsResult {
  rows: Record<string, unknown>[]
  typeStatus: PowerAppTypeStatus[]
}

/**
 * Lists every Power Apps type in one environment. A type that fails is reported as unavailable
 * instead of silently dropped, and a type that hits the page cap is reported as truncated.
 */
export async function listEnvironmentPowerApps(options: ListEnvironmentAppsOptions): Promise<ListEnvironmentAppsResult> {
  const top = options.top ?? DEFAULT_APPS_PAGE_SIZE
  const maxPages = options.maxPages ?? DEFAULT_APPS_MAX_PAGES

  const perGroup = await mapWithLimit(POWER_APP_QUERY_GROUPS, MAX_CONCURRENT_QUERIES, async group => {
    const rows: Record<string, unknown>[] = []
    let skipToken: string | undefined
    try {
      for (let page = 0; page < maxPages; page += 1) {
        const result = await postInventoryQuery(options.token, buildEnvironmentAppsQuery(group, options.environmentId, { top, skipToken }), options.signal)
        rows.push(...result.data)
        if (!result.skipToken) return { rows, status: statusFor(group, { status: 'ok', count: rows.length, truncated: false }) }
        if (result.skipToken === skipToken) throw new InventoryQueryFailure('invalid_response')
        skipToken = result.skipToken
      }
      return { rows, status: statusFor(group, { status: 'ok', count: rows.length, truncated: true }) }
    } catch (error) {
      // Keep rows already read: they are real, and the status says the list is incomplete.
      return { rows, status: { ...failureStatus(group, error, rows.length), truncated: rows.length > 0 } }
    }
  })

  return { rows: perGroup.flatMap(entry => entry.rows), typeStatus: perGroup.map(entry => entry.status) }
}

export interface CountPowerAppsResult {
  rows: SummaryCountRow[]
  status: PowerAppTypeStatus
}

const COUNT_STATUS = {
  id: 'counts' as const,
  resourceType: 'microsoft.powerapps/*',
  label: 'Power Apps (all types)',
  kinds: ['canvas', 'model-driven', 'code', 'managed', 'app-builder', 'other'] as PowerAppKind[],
}

/** Counts Power Apps of every type, tenant-wide or for one environment, as `type`/`subType`/`envId` groups. */
export async function countPowerApps(options: { token: string; environmentId?: string; signal?: AbortSignal }): Promise<CountPowerAppsResult> {
  try {
    const result = await postInventoryQuery(options.token, buildPowerAppCountQuery(options.environmentId), options.signal)
    return {
      rows: result.data,
      status: { ...COUNT_STATUS, kinds: [...COUNT_STATUS.kinds], status: 'ok', count: result.data.length, truncated: result.skipToken !== null },
    }
  } catch (error) {
    return {
      rows: [],
      status: { ...COUNT_STATUS, kinds: [...COUNT_STATUS.kinds], status: 'unavailable', count: 0, truncated: false, ...reasonFields(error) },
    }
  }
}
