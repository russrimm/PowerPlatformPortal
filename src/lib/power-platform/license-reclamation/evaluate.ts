import { isReclaimableTier } from './sku-catalog'
import type {
  ActivitySource,
  ReclamationBaseDataset,
  ReclamationConfidence,
  ReclamationFlag,
  ReclamationHolder,
  ReclamationLicense,
  ReclamationReport,
  ReclamationRow,
  ReclamationSkuBreakdown,
  ReclamationStatus,
  SignInState,
  SignInTimes,
} from './types'

const DAY_MS = 86_400_000

/** Statuses that put a holder on the reclaim review list. */
export const CANDIDATE_STATUSES: readonly ReclamationStatus[] = [
  'disabled-account',
  'no-sign-in',
  'inactive',
  'no-activity-found',
]

export const STATUS_LABELS: Record<ReclamationStatus, string> = {
  active: 'Active',
  'disabled-account': 'Disabled account',
  'no-sign-in': 'No recent sign-in',
  inactive: 'Inactive',
  'no-activity-found': 'No activity found',
  'insufficient-window': 'Not enough data',
  unknown: 'Unknown',
}

export const CONFIDENCE_LABELS: Record<ReclamationConfidence, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  none: 'Not applicable',
}

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : time
}

function wholeDaysSince(nowMs: number, thenMs: number): number {
  return Math.max(0, Math.floor((nowMs - thenMs) / DAY_MS))
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`
}

/**
 * The newest of the three sign-in times Graph keeps for a user. `lastSignInDateTime` and
 * `lastNonInteractiveSignInDateTime` record attempts, successful or not, so taking the newest
 * can only make a user look more recently active, never less. That is the safe direction for a
 * report that proposes removing licenses.
 */
export function latestSignIn(signIn: SignInTimes | null): string | null {
  if (!signIn) return null
  let best: { ms: number; iso: string } | null = null
  for (const iso of [signIn.lastInteractive, signIn.lastNonInteractive, signIn.lastSuccessful]) {
    const ms = parseTime(iso)
    if (ms !== null && iso && (!best || ms > best.ms)) best = { ms, iso }
  }
  return best?.iso ?? null
}

/** Same name heuristic as the Microsoft 365 optimization report, so both flag the same accounts. */
export function isLikelyServiceAccount(userPrincipalName: string, displayName: string): boolean {
  return /(break.?glass|svc|service|daemon|automation)/.test(`${userPrincipalName} ${displayName}`.toLowerCase())
}

function summarizeLicenseSource(licenses: readonly ReclamationLicense[]): ReclamationRow['licenseSource'] {
  const sources = new Set(licenses.map((license) => license.source))
  if (sources.size === 0) return 'unknown'
  if (sources.size === 1) return [...sources][0]
  return 'mixed'
}

interface EvaluationContext {
  nowMs: number
  days: number
  activity: ActivitySource
  /** Days of stored Power Platform audit records, or null when the store was not readable. */
  windowDays: number | null
}

function activityWindowDays(activity: ActivitySource, nowMs: number): number | null {
  if (activity.status !== 'available') return null
  const start = parseTime(activity.windowStart)
  return start === null ? 0 : wholeDaysSince(nowMs, start)
}

function candidateStatus(status: ReclamationStatus): boolean {
  return CANDIDATE_STATUSES.includes(status)
}

function evaluateHolder(holder: ReclamationHolder, context: EvaluationContext): ReclamationRow {
  const { nowMs, days, activity, windowDays } = context
  const upn = holder.userPrincipalName.trim().toLowerCase()

  const launchIso = activity.status === 'available' ? (activity.lastLaunchByUser[upn] ?? null) : null
  const launchMs = parseTime(launchIso)
  const daysSinceLaunch = launchMs === null ? null : wholeDaysSince(nowMs, launchMs)
  const powerAppsActivity: ReclamationRow['powerAppsActivity'] =
    activity.status !== 'available' ? 'unavailable' : launchMs === null ? 'none-in-window' : 'found'

  const signInIso = latestSignIn(holder.signIn)
  const signInMs = parseTime(signInIso)
  const daysSinceSignIn = signInMs === null ? null : wholeDaysSince(nowMs, signInMs)
  const signInState: SignInState = holder.signIn === null ? 'unavailable' : signInMs === null ? 'none-recorded' : 'known'

  const createdMs = parseTime(holder.createdDateTime)
  const accountAgeDays = createdMs === null ? null : wholeDaysSince(nowMs, createdMs)

  const flags: ReclamationFlag[] = []
  if (holder.accountEnabled === false) flags.push('disabled')
  if (holder.userType?.toLowerCase() === 'guest') flags.push('guest')
  if (isLikelyServiceAccount(holder.userPrincipalName, holder.displayName)) flags.push('service-account')

  const powerAppsOnly = holder.licenses.every((license) => license.family === 'power-apps')

  let status: ReclamationStatus
  let confidence: ReclamationConfidence = 'none'
  let reason: string

  if (daysSinceLaunch !== null && daysSinceLaunch <= days) {
    status = 'active'
    reason = `Launched a Power Apps app ${plural(daysSinceLaunch, 'day')} ago.`
  } else if (holder.accountEnabled === false) {
    status = 'disabled-account'
    confidence = 'high'
    reason = 'The account is disabled, so it cannot use the license. Confirm the account is no longer needed.'
  } else {
    const noSignIn =
      signInState !== 'unavailable' &&
      (daysSinceSignIn === null ? accountAgeDays !== null && accountAgeDays >= days : daysSinceSignIn > days)

    if (noSignIn) {
      status = 'no-sign-in'
      confidence = powerAppsOnly ? 'high' : 'medium'
      const lead =
        daysSinceSignIn === null
          ? `No sign-in is recorded for this account in the last ${plural(days, 'day')}.`
          : `The last sign-in was ${plural(daysSinceSignIn, 'day')} ago, more than ${plural(days, 'day')}.`
      reason = powerAppsOnly
        ? `${lead} The user cannot have opened a Power Apps app in that time.`
        : `${lead} Power Automate flows can run without a sign-in, so confirm flow runs in the Power Platform admin center.`
    } else if (daysSinceLaunch !== null) {
      status = 'inactive'
      confidence = powerAppsOnly ? 'medium' : 'low'
      reason = `The last Power Apps launch on record was ${plural(daysSinceLaunch, 'day')} ago, more than ${plural(days, 'day')}. Power Automate runs are not measured here.`
    } else if (activity.status !== 'available') {
      status = 'unknown'
      reason = 'Power Apps activity could not be read, and a recent sign-in does not show Power Platform use.'
    } else if (windowDays !== null && windowDays >= days) {
      status = 'no-activity-found'
      confidence = 'low'
      reason = `No Power Apps launch in the ${plural(windowDays, 'day')} of audit data. Missing data is not proof the license is unused, and Power Automate runs are not measured.`
    } else {
      status = 'insufficient-window'
      reason = `Audit data covers only ${plural(windowDays ?? 0, 'day')}, less than the ${plural(days, 'day')} requested, so inactivity cannot be shown.`
    }
  }

  return {
    userId: holder.userId,
    displayName: holder.displayName,
    userPrincipalName: holder.userPrincipalName,
    department: holder.department,
    jobTitle: holder.jobTitle,
    accountEnabled: holder.accountEnabled,
    userType: holder.userType,
    flags,
    licenses: holder.licenses,
    licenseSource: summarizeLicenseSource(holder.licenses),
    powerAppsActivity,
    lastPowerAppsActivity: launchMs === null ? null : launchIso,
    daysSincePowerAppsActivity: daysSinceLaunch,
    signInState,
    lastSignIn: signInIso,
    daysSinceSignIn,
    status,
    candidate: candidateStatus(status),
    confidence,
    reason,
  }
}

const STATUS_ORDER: Record<ReclamationStatus, number> = {
  'disabled-account': 0,
  'no-sign-in': 1,
  inactive: 2,
  'no-activity-found': 3,
  unknown: 4,
  'insufficient-window': 5,
  active: 6,
}

/**
 * Applies the inactivity period to the premium license holders.
 *
 * Absence of data is never read as non-use. A holder is a candidate only when something
 * positive supports it: a disabled account, no sign-in of any kind for longer than the period
 * (a user who never signed in cannot have opened an app), a Power Apps launch on record that is
 * older than the period, or no launch in audit data that spans the whole period. A shorter data
 * window gives `insufficient-window`, and an unreadable source gives `unknown`.
 *
 * Power Automate runs have no documented per-user source, so they are never counted as evidence
 * either way. That is why a holder with a Power Automate license tops out at medium confidence.
 */
export function evaluateReclamation(
  base: ReclamationBaseDataset,
  activity: ActivitySource,
  options: { days: number; now?: Date },
): ReclamationReport {
  const nowMs = (options.now ?? new Date()).getTime()
  const windowDays = activityWindowDays(activity, nowMs)
  const context: EvaluationContext = { nowMs, days: options.days, activity, windowDays }

  const rows = base.holders
    .map((holder) => evaluateHolder(holder, context))
    .sort(
      (a, b) =>
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
        a.displayName.localeCompare(b.displayName, 'en-US', { sensitivity: 'base' }) ||
        a.userPrincipalName.localeCompare(b.userPrincipalName, 'en-US', { sensitivity: 'base' }),
    )

  const reclaimableSkus = base.skus.filter((sku) => isReclaimableTier(sku.tier))
  const candidatesBySku = new Map<string, number>()
  for (const row of rows) {
    if (!row.candidate) continue
    for (const license of row.licenses) {
      candidatesBySku.set(license.skuId, (candidatesBySku.get(license.skuId) ?? 0) + 1)
    }
  }
  const skus: ReclamationSkuBreakdown[] = reclaimableSkus.map((sku) => ({
    ...sku,
    candidates: candidatesBySku.get(sku.skuId) ?? 0,
  }))

  const candidates = rows.filter((row) => row.candidate)
  const windowStart = activity.status === 'available' ? activity.windowStart : null
  const ingestedThrough = activity.status === 'available' ? activity.ingestedThrough : null

  return {
    generatedAt: base.generatedAt,
    asOf: base.generatedAt,
    days: options.days,
    rows,
    summary: {
      premiumSeatsAssigned: reclaimableSkus.reduce((sum, sku) => sum + sku.assigned, 0),
      premiumHolders: rows.length,
      candidates: candidates.length,
      highConfidenceCandidates: candidates.filter((row) => row.confidence === 'high').length,
      active: rows.filter((row) => row.status === 'active').length,
      undetermined: rows.filter((row) => row.status === 'unknown' || row.status === 'insufficient-window').length,
      disabledAccounts: rows.filter((row) => row.flags.includes('disabled')).length,
      skus,
      dynamicsIncludedSeats: base.dynamicsIncludedSeats,
      estimatedMonthlyCost: null,
    },
    window: {
      requestedDays: options.days,
      powerAppsWindowDays: windowDays,
      powerAppsWindowStart: windowStart,
      powerAppsIngestedThrough: ingestedThrough,
      coversRequestedPeriod: windowDays === null ? null : windowDays >= options.days,
    },
    sources: {
      licenses: { status: 'available' },
      signIn: base.signIn,
      powerAppsActivity:
        activity.status === 'available' ? { status: 'available' } : { status: 'unavailable', reason: activity.reason },
      powerAutomateActivity: { status: 'not-measured' },
    },
    complete: base.holdersComplete,
    groupNamesResolved: base.groupNamesResolved,
  }
}
