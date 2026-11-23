/**
 * Shared client for the Azure Cost Management Query/Forecast APIs.
 *
 * Uses an approximate monthly Query Processing Unit (QPU) budget for local
 * pacing and honors service retry hints for QPU, entity, tenant, client type,
 * consumption and standard Retry-After throttles.
 *
 * Every route that queries Cost Management should call `costManagementQuery`
 * so this process shares one QPU ledger and cooldown. This is not partitioned
 * by tenant or coordinated across replicas; Azure's retry hints remain
 * authoritative for traffic this ledger cannot see.
 *
 * Reference:
 * https://learn.microsoft.com/rest/api/cost-management/query/usage
 */

import 'server-only'
import { fetchWithRetry } from '@/lib/graphFetch'
import { logger } from '@/lib/logger'

const RETRY_AFTER_HEADERS = [
  'x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after',
  'x-ms-ratelimit-microsoft.costmanagement-entity-retry-after',
  'x-ms-ratelimit-microsoft.costmanagement-tenant-retry-after',
  'x-ms-ratelimit-microsoft.costmanagement-clienttype-retry-after',
  'x-ms-ratelimit-microsoft.consumption-retry-after',
  'Retry-After',
] as const
const QPU_CONSUMED_HEADER = 'x-ms-ratelimit-microsoft.costmanagement-qpu-consumed'

/** Local pacing budgets, as sliding windows; not a guarantee of Azure quota. */
const QPU_QUOTAS = [
  { windowMs: 10_000, limit: 12 },
  { windowMs: 60_000, limit: 60 },
  { windowMs: 3_600_000, limit: 600 },
] as const

/**
 * Reserve headroom below the local budget. The ledger only sees traffic
 * from this process; other replicas, Azure portal sessions and scripts draw on
 * service quotas too, so local pacing cannot prevent every 429.
 */
const BUDGET_UTILISATION = 0.7

const LONGEST_WINDOW_MS = Math.max(...QPU_QUOTAS.map((q) => q.windowMs))

interface LedgerEntry {
  at: number
  qpu: number
}

/** Sliding-window record of QPU spent by this process. */
const ledger: LedgerEntry[] = []

/**
 * Set when the service tells us to back off. Conservatively shared by every
 * caller in this process because throttles can span individual query scopes.
 */
let cooldownUntil = 0

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms))
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function pruneLedger(now: number): void {
  const cutoff = now - LONGEST_WINDOW_MS
  let drop = 0
  while (drop < ledger.length && ledger[drop].at <= cutoff) drop++
  if (drop > 0) ledger.splice(0, drop)
}

/**
 * How long to wait before `qpu` more units can be spent without breaching a
 * budget. Returns 0 when the request can go out immediately.
 */
function waitForQuota(qpu: number, now: number, minimumIntervalMs = 0): number {
  pruneLedger(now)

  let wait = Math.max(0, cooldownUntil - now)
  const latest = ledger.at(-1)
  if (latest) wait = Math.max(wait, latest.at + minimumIntervalMs - now)

  for (const quota of QPU_QUOTAS) {
    const budget = Math.max(1, Math.floor(quota.limit * BUDGET_UTILISATION))
    const windowStart = now - quota.windowMs
    const inWindow = ledger.filter((e) => e.at > windowStart)
    const spent = inWindow.reduce((sum, e) => sum + e.qpu, 0)

    // A single query can legitimately cost more than the window budget (a
    // year-to-date query is 12 QPU against a 10-second budget of 8). Clamping
    // the reservation lets it through once the window drains instead of
    // rejecting it forever — the true cost is still recorded afterwards, so
    // later callers back off for longer.
    const reservation = Math.min(qpu, budget)
    if (spent + reservation <= budget) continue

    // Wait until enough of the oldest entries age out of this window.
    let freed = 0
    const needed = spent + reservation - budget
    for (const entry of inWindow) {
      freed += entry.qpu
      if (freed >= needed) {
        wait = Math.max(wait, entry.at + quota.windowMs - now)
        break
      }
    }
    if (freed < needed) {
      // Even an empty window cannot fit this request; wait out the whole window.
      wait = Math.max(wait, quota.windowMs)
    }
  }

  return wait
}

function recordSpend(qpu: number): void {
  ledger.push({ at: Date.now(), qpu })
}

/** Thrown when local pacing or a service cooldown prevents issuing a query. */
export class CostManagementThrottledError extends Error {
  readonly retryAfterSeconds: number

  constructor(retryAfterSeconds: number, message?: string) {
    super(
      message ??
        `Azure Cost Management is throttling this tenant. Retry in ${retryAfterSeconds}s.`
    )
    this.name = 'CostManagementThrottledError'
    this.retryAfterSeconds = retryAfterSeconds
  }
}

export function isCostManagementThrottled(error: unknown): error is CostManagementThrottledError {
  return error instanceof CostManagementThrottledError
}

/**
 * Estimate the QPU cost by counting the UTC calendar months the range spans.
 */
export function estimateQpu(startDate: string | Date, endDate: string | Date): number {
  const from = startDate instanceof Date ? startDate : new Date(startDate)
  const to = endDate instanceof Date ? endDate : new Date(endDate)
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return 1

  const months =
    (to.getUTCFullYear() - from.getUTCFullYear()) * 12 +
    (to.getUTCMonth() - from.getUTCMonth()) +
    1
  return Math.max(1, months)
}

/**
 * Estimate the QPU cost of a Cost Management request body, resolving either an
 * explicit `timePeriod` or one of the API's named timeframes.
 */
export function estimateQpuForRequest(body: unknown): number {
  if (!body || typeof body !== 'object') return 1
  const request = body as {
    timeframe?: unknown
    timePeriod?: { from?: unknown; to?: unknown }
  }

  const from = request.timePeriod?.from
  const to = request.timePeriod?.to
  if (
    (typeof from === 'string' || from instanceof Date) &&
    (typeof to === 'string' || to instanceof Date)
  ) {
    return estimateQpu(from, to)
  }

  const now = new Date()
  switch (String(request.timeframe ?? '')) {
    case 'YearToDate':
      return now.getUTCMonth() + 1
    case 'TheLastYear':
      return 12
    case 'TheLastThreeMonths':
      return 3
    // MonthToDate, BillingMonthToDate, TheLastMonth, TheLastBillingMonth,
    // WeekToDate and anything unrecognised all stay within a month.
    default:
      return 1
  }
}

function parseRetryAfterSeconds(response: Response): number | null {
  let retryAfter: number | null = null

  for (const header of RETRY_AFTER_HEADERS) {
    const raw = response.headers.get(header)?.trim()
    if (!raw) continue

    let seconds = Number.NaN
    if (/^\d+(?:\.\d+)?$/.test(raw)) {
      seconds = Number(raw)
    } else if (header === 'Retry-After' && /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(raw)) {
      seconds = Math.max(0, (Date.parse(raw) - Date.now()) / 1000)
    }
    if (Number.isFinite(seconds) && seconds >= 0) {
      retryAfter = Math.max(retryAfter ?? 0, Math.ceil(seconds))
    }
  }

  return retryAfter
}

export interface CostManagementQueryOptions {
  /** Fully-qualified Cost Management endpoint, including api-version. */
  url: string
  /** Azure Resource Manager access token for the signed-in admin. */
  accessToken: string
  /** Query or forecast request body. */
  body: unknown
  /** QPU this query is expected to consume. Defaults to 1. */
  estimatedQpu?: number
  /**
   * Longest the caller is willing to block waiting for shared quota before
   * giving up and reporting a retry hint to the browser. Default 8s, which
   * keeps the request inside a normal page load.
   */
  maxWaitMs?: number
  /** Attempts including the first. Default 3. */
  maxAttempts?: number
  /** Additional spacing after the last cost request in this process. Default 0. */
  minimumIntervalMs?: number
  /** Short label used in log lines. */
  label?: string
  /**
   * Opt in to reading a bodyless success (the Query API documents `204 No
   * Content`) as `data: null` instead of failing JSON parsing.
   */
  allowNoContent?: boolean
  /** Cancels local pacing waits and the upstream request. */
  signal?: AbortSignal
  /** Opt in to a fetch redirect mode, for example `'error'`. */
  redirect?: RequestRedirect
  /** Opt in to a bounded, buffered response body. */
  maxResponseBytes?: number
}

export interface CostManagementResponse {
  ok: boolean
  status: number
  /** Parsed JSON body when `ok` (`null` for an allowed bodyless success), raw text otherwise. */
  data: unknown
  errorText?: string
}

/**
 * Issue a Cost Management request, pacing it against the local QPU budget and
 * honoring service-supplied back-off hints.
 *
 * Throws {@link CostManagementThrottledError} when waiting exceeds the caller's
 * limit so callers can serve cached data or surface `Retry-After`. Other
 * upstream failures are returned so callers can map the status themselves.
 */
export async function costManagementQuery(
  options: CostManagementQueryOptions
): Promise<CostManagementResponse> {
  const {
    url,
    accessToken,
    body,
    estimatedQpu = 1,
    maxWaitMs = 8_000,
    maxAttempts = 3,
    minimumIntervalMs = 0,
    label = 'cost-management',
    allowNoContent = false,
    signal,
    redirect,
    maxResponseBytes,
  } = options

  let waited = 0

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    for (;;) {
      signal?.throwIfAborted()
      const wait = waitForQuota(estimatedQpu, Date.now(), minimumIntervalMs)
      if (waited + wait > maxWaitMs) {
        throw new CostManagementThrottledError(Math.ceil(wait / 1000))
      }
      if (wait === 0) {
        // No await between checking and reserving: other awakened callers must
        // see this reservation before they can dispatch their own requests.
        recordSpend(estimatedQpu)
        break
      }
      logger.warn(`[${label}] shared Cost Management pacing — waiting ${wait}ms before request`)
      const startedWaiting = Date.now()
      await sleep(wait, signal)
      waited += Math.max(wait, Date.now() - startedWaiting)
    }

    const init: RequestInit = {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }
    if (signal) init.signal = signal
    if (redirect) init.redirect = redirect

    const response = await fetchWithRetry(
      url,
      init,
      // Retries are driven here so back-off follows the service hints rather than
      // the exponential default, which is far too aggressive for this API.
      { maxAttempts: 1, label, ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}) }
    )

    if (response.status === 429) {
      const retryAfterSeconds = parseRetryAfterSeconds(response) ?? 30
      cooldownUntil = Math.max(cooldownUntil, Date.now() + retryAfterSeconds * 1000)
      await response.text().catch(() => undefined)

      const retryMs = waitForQuota(estimatedQpu, Date.now(), minimumIntervalMs)
      if (attempt === maxAttempts || waited + retryMs > maxWaitMs) {
        throw new CostManagementThrottledError(Math.ceil(retryMs / 1000))
      }

      logger.warn(
        `[${label}] 429 from Cost Management — backing off ${Math.ceil(retryMs / 1000)}s (attempt ${attempt + 1}/${maxAttempts})`
      )
      continue
    }

    // Reconcile the estimate with what the service actually charged.
    const consumed = Number(response.headers.get(QPU_CONSUMED_HEADER))
    if (Number.isFinite(consumed) && consumed > estimatedQpu) {
      recordSpend(consumed - estimatedQpu)
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '')
      return { ok: false, status: response.status, data: null, errorText }
    }

    if (allowNoContent) {
      const text = response.status === 204 ? '' : await response.text()
      return { ok: true, status: response.status, data: text.trim() ? JSON.parse(text) : null }
    }

    return { ok: true, status: response.status, data: await response.json() }
  }

  throw new CostManagementThrottledError(30)
}

/** Test-only hook so suites can start from a clean ledger. */
export function __resetCostManagementLimiter(): void {
  ledger.length = 0
  cooldownUntil = 0
}
