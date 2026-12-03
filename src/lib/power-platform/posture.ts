import { accessStateForCause, type AccessCause, type AccessState } from '@/lib/accessState'
import type { DriftFact, DriftReport } from '@/lib/power-platform/drift/types'

/**
 * Tenant posture: a small, fast summary of signals the portal already collects,
 * for the home page. Pure and client-safe; the server route gathers the inputs.
 *
 * Every tile reports its own status so one unavailable source never hides the
 * rest, and an absent value is shown as unavailable, never as zero.
 */

export type PostureStatus = 'ok' | 'unavailable' | 'unauthorized'

export interface PostureTileBase {
  status: PostureStatus
  /** Client-safe explanation when `status` is not `ok`. */
  note?: string
  /**
   * Why the tile is not `ok`, decided by the server. The page turns it into a
   * title, an owner and a next step; it never infers a cause from `note`.
   */
  cause?: AccessCause
  /** Static portal permission name, set when `cause` is `portal_permission`. */
  requiredPermission?: string
  /** Scope names the server reported, set when `cause` is `consent_required`. */
  requiredScopes?: string[]
}

export interface TileCause {
  cause: AccessCause
  requiredPermission?: string
  requiredScopes?: string[]
}

export interface EnvironmentInput {
  environmentId: string
  displayName: string
  environmentSku: string | null
  isManaged: boolean | null
}

export interface EnvironmentsPosture extends PostureTileBase {
  total: number
  managed: number
  /** Managed state was not reported for these environments. */
  unknownManaged: number
  bySku: Record<string, number>
  /** Production and default environments that are known not to be managed. */
  unmanagedCritical: number
}

export interface CapacityBucketPosture {
  key: string
  label: string
  consumptionPercent: number | null
  isOverage: boolean | null
}

export interface CapacityPosture extends PostureTileBase {
  buckets: CapacityBucketPosture[]
  /** Highest known consumption percentage across buckets. */
  highestPercent: number | null
  highestLabel: string | null
}

export interface DriftPosture extends PostureTileBase {
  hasBaseline: boolean
  capturedAt: string | null
  findings: number
  high: number
  medium: number
}

export interface ReviewPosture extends PostureTileBase {
  pending: number
}

export interface ActiveFreeze {
  id: string
  name: string
  end: string
}

export interface ActivityPosture extends PostureTileBase {
  /** Actions in the last 24 hours, counting at most one page of records. */
  actions: number
  capped: boolean
  failures: number
  freezeOverrides: number
  activeFreezes: ActiveFreeze[]
}

/** The checks, in the order they are listed. Each one is loaded on its own. */
export const POSTURE_SIGNALS = ['environments', 'capacity', 'drift', 'review', 'activity'] as const
export type PostureSignal = (typeof POSTURE_SIGNALS)[number]

export function isPostureSignal(value: unknown): value is PostureSignal {
  return typeof value === 'string' && (POSTURE_SIGNALS as readonly string[]).includes(value)
}

export const POSTURE_SIGNAL_LABELS: Record<PostureSignal, string> = {
  environments: 'Environments',
  capacity: 'Dataverse capacity',
  drift: 'Tenant drift',
  review: 'Human review requests',
  activity: 'Admin activity',
}

export interface PostureSignalMap {
  environments: EnvironmentsPosture
  capacity: CapacityPosture
  drift: DriftPosture
  review: ReviewPosture
  activity: ActivityPosture
}

export interface PostureReport extends PostureSignalMap {
  generatedAt: string
}

/** What one check returned, as sent by `GET /api/power-platform/posture/[signal]`. */
export interface PostureSignalResponse<K extends PostureSignal = PostureSignal> {
  signal: K
  generatedAt: string
  tile: PostureSignalMap[K]
}

/** The tiles that have arrived. A check that has not answered yet is absent. */
export type PostureSignals = Partial<PostureSignalMap>
export type PostureChecks = Partial<Record<PostureSignal, PostureTileBase>>

export type AttentionLevel = 'critical' | 'warning' | 'info'

export interface AttentionItem {
  id: string
  level: AttentionLevel
  message: string
  href: string
  linkLabel: string
}

export const CAPACITY_WARNING_PERCENT = 85
export const CAPACITY_CRITICAL_PERCENT = 100
export const STALE_DRIFT_HOURS = 48

const CRITICAL_SKUS = new Set(['production', 'default'])

export function unavailableTile<T extends PostureTileBase>(
  empty: Omit<T, keyof PostureTileBase>,
  status: Exclude<PostureStatus, 'ok'>,
  note: string,
  why?: TileCause,
): T {
  return { ...empty, status, note, ...(why ?? {}) } as T
}

export function summarizeEnvironments(environments: readonly EnvironmentInput[]): EnvironmentsPosture {
  const bySku: Record<string, number> = {}
  let managed = 0
  let unknownManaged = 0
  let unmanagedCritical = 0

  for (const environment of environments) {
    const sku = environment.environmentSku ?? 'Unknown'
    bySku[sku] = (bySku[sku] ?? 0) + 1
    if (environment.isManaged === true) managed += 1
    else if (environment.isManaged === null) unknownManaged += 1
    else if (CRITICAL_SKUS.has(sku.toLowerCase())) unmanagedCritical += 1
  }

  return { status: 'ok', total: environments.length, managed, unknownManaged, bySku, unmanagedCritical }
}

export function summarizeCapacity(facts: readonly DriftFact[]): CapacityPosture {
  const buckets: CapacityBucketPosture[] = facts.map(fact => {
    const percent = fact.attributes.consumptionPercent
    const overage = fact.attributes.isOverage
    return {
      key: fact.key,
      label: fact.label,
      consumptionPercent: typeof percent === 'number' ? percent : null,
      isOverage: typeof overage === 'boolean' ? overage : null,
    }
  })

  let highest: CapacityBucketPosture | null = null
  for (const bucket of buckets) {
    if (bucket.consumptionPercent === null) continue
    if (!highest || bucket.consumptionPercent > (highest.consumptionPercent ?? -1)) highest = bucket
  }

  return {
    status: 'ok',
    buckets,
    highestPercent: highest?.consumptionPercent ?? null,
    highestLabel: highest?.label ?? null,
  }
}

export function summarizeDrift(report: DriftReport): DriftPosture {
  return {
    status: 'ok',
    hasBaseline: report.hasBaseline,
    capturedAt: report.capturedAt,
    findings: report.totals.findings,
    high: report.totals.high,
    medium: report.totals.medium,
  }
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? singular : pluralForm}`
}

/** Ordered, actionable items derived only from tiles that arrived and reported data. */
export function buildAttentionItems(signals: PostureSignals, now: Date = new Date()): AttentionItem[] {
  const items: AttentionItem[] = []
  const { drift, capacity, review, activity, environments } = signals

  if (drift?.status === 'ok' && drift.hasBaseline && drift.high > 0) {
    items.push({
      id: 'drift-high', level: 'critical', href: '/power-platform/tenant-drift', linkLabel: 'Review drift',
      message: `${plural(drift.high, 'high-severity change')} from your approved baseline.`,
    })
  }

  if (capacity?.status === 'ok' && capacity.highestPercent !== null) {
    if (capacity.highestPercent >= CAPACITY_CRITICAL_PERCENT) {
      items.push({
        id: 'capacity-over', level: 'critical', href: '/power-platform/licensing/tenant-capacity', linkLabel: 'View capacity',
        message: `${capacity.highestLabel ?? 'Capacity'} is over its entitlement (${capacity.highestPercent}%).`,
      })
    } else if (capacity.highestPercent >= CAPACITY_WARNING_PERCENT) {
      items.push({
        id: 'capacity-high', level: 'warning', href: '/power-platform/licensing/tenant-capacity', linkLabel: 'View capacity',
        message: `${capacity.highestLabel ?? 'Capacity'} is at ${capacity.highestPercent}% of its entitlement.`,
      })
    }
  }

  if (activity?.status === 'ok') {
    if (activity.failures > 0) {
      items.push({
        id: 'activity-failures', level: 'warning', href: '/power-platform/governance/admin-activity', linkLabel: 'See activity',
        message: `${plural(activity.failures, 'portal action')} failed in the last 24 hours.`,
      })
    }
    if (activity.freezeOverrides > 0) {
      items.push({
        id: 'activity-overrides', level: 'warning', href: '/power-platform/governance/admin-activity', linkLabel: 'See activity',
        message: `${plural(activity.freezeOverrides, 'change')} made during a change freeze in the last 24 hours.`,
      })
    }
    for (const freeze of activity.activeFreezes) {
      items.push({
        id: `freeze-${freeze.id}`, level: 'info', href: '/power-platform/governance/admin-activity', linkLabel: 'View window',
        message: `Change freeze "${freeze.name}" is active.`,
      })
    }
  }

  if (review?.status === 'ok' && review.pending > 0) {
    items.push({
      id: 'review-pending', level: 'warning', href: '/power-platform/governance/human-review', linkLabel: 'Review requests',
      message: `${plural(review.pending, 'request')} waiting for human review.`,
    })
  }

  if (environments?.status === 'ok' && environments.unmanagedCritical > 0) {
    items.push({
      id: 'environments-unmanaged', level: 'info', href: '/power-platform/environments', linkLabel: 'View environments',
      message: `${plural(environments.unmanagedCritical, 'production or default environment')} not using Managed Environments.`,
    })
  }

  // A readable but empty store means nobody has opened the drift report yet. An unreadable store
  // (cause `storage_unavailable`) says nothing about snapshots, so it raises no guidance here.
  if (drift?.status === 'unavailable' && drift.cause === 'no_data') {
    items.push({
      id: 'drift-baseline', level: 'info', href: '/power-platform/tenant-drift', linkLabel: 'Open drift report',
      message: 'No drift snapshot has been captured yet, so changes are not being compared.',
    })
  }

  if (drift?.status === 'ok') {
    if (!drift.hasBaseline) {
      items.push({
        id: 'drift-baseline', level: 'info', href: '/power-platform/tenant-drift', linkLabel: 'Set a baseline',
        message: 'No drift baseline is approved, so changes are not being compared.',
      })
    } else if (drift.capturedAt) {
      const ageHours = (now.getTime() - Date.parse(drift.capturedAt)) / 3_600_000
      if (Number.isFinite(ageHours) && ageHours > STALE_DRIFT_HOURS) {
        items.push({
          id: 'drift-stale', level: 'info', href: '/power-platform/tenant-drift', linkLabel: 'Refresh drift',
          message: `Drift was last checked ${plural(Math.floor(ageHours / 24), 'day')} ago.`,
        })
      }
    }
  }

  const rank: Record<AttentionLevel, number> = { critical: 0, warning: 1, info: 2 }
  return items.sort((a, b) => rank[a.level] - rank[b.level])
}

export interface PostureCheckCounts {
  total: number
  /** Checks that returned data. Only these can say "no issues". */
  ran: number
  /** Checks that answered, but without data. */
  couldNotRun: number
  /** Checks still waiting for an answer. */
  pending: number
}

export function countPostureChecks(checks: PostureChecks): PostureCheckCounts {
  const total = POSTURE_SIGNALS.length
  const answered = POSTURE_SIGNALS.flatMap(signal => checks[signal] ?? [])
  const ran = answered.filter(check => check.status === 'ok').length
  return { total, ran, couldNotRun: answered.length - ran, pending: total - answered.length }
}

/**
 * What to say when nothing needs attention. A plain all-clear is only honest when
 * every check ran; otherwise it names how many could not, so a gap is never read
 * as a healthy result. While checks are still arriving it says so instead.
 */
export function describeNoAttention(checks: PostureChecks): string {
  const { total, ran, couldNotRun, pending } = countPostureChecks(checks)
  if (pending > 0) return `Checking your tenant: ${total - pending} of ${total} checks have finished.`
  if (couldNotRun === 0) return `Nothing needs attention. All ${total} checks ran.`
  if (ran === 0) return `None of the ${total} checks could run, so the portal cannot tell whether anything needs attention.`
  return `No issues found in ${ran} of ${total} checks; ${couldNotRun} could not run.`
}

/**
 * One check's loading state in the browser. A tile the server returned is kept while
 * a refresh runs, so figures do not vanish; a failed request never turns into zero.
 */
export interface PostureSignalEntry<K extends PostureSignal = PostureSignal> {
  loading: boolean
  tile: PostureSignalMap[K] | null
  generatedAt: string | null
  /** The last request failed, so a kept tile may be out of date. */
  failed: boolean
  /** How the last request failed. Null until one does. */
  failure: PostureFailure | null
}

export type PostureEntries = { [K in PostureSignal]: PostureSignalEntry<K> }

/**
 * Why a request for one check failed. Only the server's own signals name an access
 * cause; every other failure says whether the portal answered with an error or could
 * not be reached, and never guesses a permission problem from a status alone.
 */
export type PostureFailure =
  | { kind: 'access'; access: AccessState }
  | { kind: 'portal' }
  | { kind: 'network' }

export type PostureFetchResult<K extends PostureSignal = PostureSignal> =
  | { ok: true; tile: PostureSignalMap[K]; generatedAt: string }
  | { ok: false; failure: PostureFailure }

const WAITING: PostureSignalEntry = { loading: true, tile: null, generatedAt: null, failed: false, failure: null }

export function initialPostureEntries(): PostureEntries {
  return {
    environments: { ...WAITING }, capacity: { ...WAITING }, drift: { ...WAITING },
    review: { ...WAITING }, activity: { ...WAITING },
  } as PostureEntries
}

/**
 * Marks checks as loading again while keeping the tiles already shown. Without
 * `signals` every check is marked; with them, the other checks are left as they are.
 */
export function startPostureRefresh(
  entries: PostureEntries, signals: readonly PostureSignal[] = POSTURE_SIGNALS,
): PostureEntries {
  return Object.fromEntries(
    POSTURE_SIGNALS.map(signal => [
      signal,
      signals.includes(signal) ? { ...entries[signal], loading: true, failed: false, failure: null } : entries[signal],
    ]),
  ) as unknown as PostureEntries
}

export function applyPostureResult<K extends PostureSignal>(
  entries: PostureEntries, signal: K, result: PostureFetchResult<K>,
): PostureEntries {
  const next: PostureSignalEntry<K> = result.ok
    ? { loading: false, tile: result.tile, generatedAt: result.generatedAt, failed: false, failure: null }
    : { ...(entries[signal] as PostureSignalEntry<K>), loading: false, failed: true, failure: result.failure }
  return { ...entries, [signal]: next }
}

/** The tiles that have arrived, including any that say they could not run. */
export function postureSignals(entries: PostureEntries): PostureSignals {
  const signals: Record<string, unknown> = {}
  for (const signal of POSTURE_SIGNALS) {
    const { tile } = entries[signal]
    if (tile) signals[signal] = tile
  }
  return signals as PostureSignals
}

const DENIED_CAUSES: ReadonlySet<AccessCause> = new Set([
  'portal_permission', 'consent_required', 'interaction_required', 'session_expired', 'service_denied',
])

/** Every check that has answered. A failed request counts as a check that could not run. */
export function postureChecks(entries: PostureEntries): PostureChecks {
  const checks: PostureChecks = {}
  for (const signal of POSTURE_SIGNALS) {
    const { tile, failed, failure } = entries[signal]
    if (tile) checks[signal] = tile
    else if (failed) {
      const cause = failure?.kind === 'access' ? failure.access.cause : undefined
      checks[signal] = {
        status: cause && DENIED_CAUSES.has(cause) ? 'unauthorized' : 'unavailable',
        note: 'This check could not be loaded.',
        ...(cause ? { cause } : {}),
      }
    }
  }
  return checks
}

/** Causes a second request can clear. Every other cause needs a person to act first. */
const RETRYABLE_CAUSES: ReadonlySet<AccessCause> = new Set(['service_unavailable', 'storage_unavailable'])

function isRetryable(entry: PostureSignalEntry): boolean {
  if (entry.loading) return false
  if (entry.failed) {
    const failure = entry.failure
    return failure === null || failure.kind !== 'access' || RETRYABLE_CAUSES.has(failure.access.cause)
  }
  // A tile that answered without a cause reads as a service that did not respond.
  return entry.tile !== null && entry.tile.status !== 'ok' && RETRYABLE_CAUSES.has(entry.tile.cause ?? 'service_unavailable')
}

/**
 * The checks worth asking for again: a request that failed, or a tile the server
 * reported as a service fault. A check that is loading, ran, or is blocked by access
 * is left out, so "Try again" never repeats work that cannot change.
 */
export function retryableSignals(entries: PostureEntries): PostureSignal[] {
  return POSTURE_SIGNALS.filter(signal => isRetryable(entries[signal]))
}

export interface CheckProblem {
  signal: PostureSignal
  label: string
  /** Null when the failure carried no signal the server vouches for, so no cause is claimed. */
  state: AccessState | null
  /** `access` always has a state; `portal` and `network` never do. */
  kind: PostureFailure['kind']
  /** Asking again could fix it. */
  retryable: boolean
}

/** Why each check that could not run, did not. A kept tile with a failed refresh is not listed. */
export function checkProblems(entries: PostureEntries): CheckProblem[] {
  const problems: CheckProblem[] = []
  for (const signal of POSTURE_SIGNALS) {
    const entry = entries[signal]
    const { tile, failed, failure } = entry
    const label = POSTURE_SIGNAL_LABELS[signal]
    const retryable = isRetryable(entry)
    if (tile && tile.status !== 'ok') {
      problems.push({
        signal, label, kind: 'access', retryable,
        state: accessStateForCause(
          { cause: tile.cause ?? 'service_unavailable', requiredPermission: tile.requiredPermission, requiredScopes: tile.requiredScopes },
          { subject: label.toLowerCase() },
        ),
      })
    } else if (!tile && failed && failure) {
      problems.push({ signal, label, kind: failure.kind, retryable, state: failure.kind === 'access' ? failure.access : null })
    }
  }
  return problems
}

/**
 * What to tell the user when requests for checks failed without an access cause. It
 * says whether the portal itself answered with an error or could not be reached, and
 * folds checks that failed the same way into one sentence.
 */
export function describeRequestFailure(kind: 'portal' | 'network', count: number): string {
  const total = POSTURE_SIGNALS.length
  if (kind === 'portal') {
    const next = 'Try again; if it keeps failing, check the server log.'
    if (count >= total) return `All ${total} checks failed because the portal hit an error. ${next}`
    if (count === 1) return `The portal hit an error loading this check. ${next}`
    return `${count} checks failed because the portal hit an error. ${next}`
  }
  const next = 'Check your connection, then try again.'
  if (count >= total) return `All ${total} checks failed because the portal could not be reached. ${next}`
  if (count === 1) return `The portal could not be reached while loading this check. ${next}`
  return `${count} checks failed because the portal could not be reached. ${next}`
}

export interface FixAccess {
  kind: 'consent' | 'sign-in'
  affected: PostureSignal[]
}

const SIGN_IN_CAUSES: ReadonlySet<AccessCause> = new Set(['session_expired', 'interaction_required'])

/**
 * The one access action to offer. Consent comes first because signing in again cannot
 * fix it; an expired session or an extra sign-in step is fixed by signing in.
 */
export function pickFixAccess(problems: readonly CheckProblem[]): FixAccess | null {
  const withCause = (match: (cause: AccessCause) => boolean) =>
    problems.filter(problem => problem.state && match(problem.state.cause)).map(problem => problem.signal)
  const consent = withCause(cause => cause === 'consent_required')
  if (consent.length > 0) return { kind: 'consent', affected: consent }
  const signIn = withCause(cause => SIGN_IN_CAUSES.has(cause))
  return signIn.length > 0 ? { kind: 'sign-in', affected: signIn } : null
}
