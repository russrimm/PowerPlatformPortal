import type { AccessCause } from '@/lib/accessState'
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

export interface PostureReport {
  generatedAt: string
  environments: EnvironmentsPosture
  capacity: CapacityPosture
  drift: DriftPosture
  review: ReviewPosture
  activity: ActivityPosture
}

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

/** Ordered, actionable items derived only from tiles that reported data. */
export function buildAttentionItems(report: PostureReport, now: Date = new Date()): AttentionItem[] {
  const items: AttentionItem[] = []
  const { drift, capacity, review, activity, environments } = report

  if (drift.status === 'ok' && drift.hasBaseline && drift.high > 0) {
    items.push({
      id: 'drift-high', level: 'critical', href: '/power-platform/tenant-drift', linkLabel: 'Review drift',
      message: `${plural(drift.high, 'high-severity change')} from your approved baseline.`,
    })
  }

  if (capacity.status === 'ok' && capacity.highestPercent !== null) {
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

  if (activity.status === 'ok') {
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

  if (review.status === 'ok' && review.pending > 0) {
    items.push({
      id: 'review-pending', level: 'warning', href: '/power-platform/governance/human-review', linkLabel: 'Review requests',
      message: `${plural(review.pending, 'request')} waiting for human review.`,
    })
  }

  if (environments.status === 'ok' && environments.unmanagedCritical > 0) {
    items.push({
      id: 'environments-unmanaged', level: 'info', href: '/power-platform/environments', linkLabel: 'View environments',
      message: `${plural(environments.unmanagedCritical, 'production or default environment')} not using Managed Environments.`,
    })
  }

  // A readable but empty store means nobody has opened the drift report yet. An unreadable store
  // (cause `storage_unavailable`) says nothing about snapshots, so it raises no guidance here.
  if (drift.status === 'unavailable' && drift.cause === 'no_data') {
    items.push({
      id: 'drift-baseline', level: 'info', href: '/power-platform/tenant-drift', linkLabel: 'Open drift report',
      message: 'No drift snapshot has been captured yet, so changes are not being compared.',
    })
  }

  if (drift.status === 'ok') {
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

function postureTiles(report: PostureReport): PostureTileBase[] {
  return [report.environments, report.capacity, report.drift, report.review, report.activity]
}

export interface PostureCheckCounts {
  total: number
  /** Checks that returned data. Only these can say "no issues". */
  ran: number
  couldNotRun: number
}

export function countPostureChecks(report: PostureReport): PostureCheckCounts {
  const tiles = postureTiles(report)
  const ran = tiles.filter(tile => tile.status === 'ok').length
  return { total: tiles.length, ran, couldNotRun: tiles.length - ran }
}

/**
 * What to say when nothing needs attention. A plain all-clear is only honest when
 * every check ran; otherwise it names how many could not, so a gap is never read
 * as a healthy result.
 */
export function describeNoAttention(report: PostureReport): string {
  const { total, ran, couldNotRun } = countPostureChecks(report)
  if (couldNotRun === 0) return `Nothing needs attention. All ${total} checks ran.`
  if (ran === 0) return `None of the ${total} checks could run, so the portal cannot tell whether anything needs attention.`
  return `No issues found in ${ran} of ${total} checks; ${couldNotRun} could not run.`
}
