import 'server-only'

import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { fetchWithTimeout, isUpstreamTimeoutError } from '@/lib/fetchWithTimeout'
import { getBapTokenForUser, getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { collectGraphPages } from '@/lib/graphPagination'
import { logger } from '@/lib/logger'
import {
  getCurrencyAllocation,
  PowerPlatformLicensingError,
  writeCopilotCreditAllocation,
} from '@/lib/power-platform/copilotCreditAllocations'
import { mapWithConcurrency } from '@/lib/power-platform/drift/collectors/shared'

/**
 * Per-environment Copilot Credit limit and pay-as-you-go overage control, set
 * through the Power Platform API (`api.powerplatform.com`).
 *
 * ## What the platform actually offers
 *
 * No documented operation sets a monetary or credit *cap* on a billing policy or
 * on a pay-as-you-go environment. What is documented is the environment's
 * allocation plus its enforcement rules:
 *
 * - `PUT  /licensing/allocationsV2` (2024-10-01) writes the `MCSMessages`
 *   allocation and the `Alert`, `TenantPool` and `PayGo` rules.
 * - `GET  /licensing/allocationsByEnvironment/{id}` reads them back.
 *
 * Microsoft documents that with no overage source enabled, an environment can
 * consume only its allocation. So the hard per-environment limit is: allocation
 * `N`, `TenantPool` off, `PayGo` off. Turning `PayGo` on lets the environment
 * keep billing the linked Azure subscription after the allocation, which no
 * documented setting bounds.
 *
 * The `PayGo` rule's `ruleData` schema is undocumented and no deployed-tenant
 * write has been verified, so every write is read back and reported as
 * `verified` only when the API returns the requested values.
 */

/** Environments touched by one "apply to all" request. Larger tenants must select a subset. */
export const MAX_ALL_ENVIRONMENTS = 300

const WRITE_CONCURRENCY = 3
const VERIFY_ATTEMPTS = 3
const BAP_ENVIRONMENTS_URL =
  'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=2021-04-01'
const BAP_HOST = 'api.bap.microsoft.com'
const BAP_ENVIRONMENTS_PATH = '/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments'
const REAUTH_REASON = 'Sign in again to restore access.'
const MAX_LIST_PAGES = 20
const MAX_LIST_ATTEMPTS = 4

export interface OverageLimitSettings {
  /** Credits to allocate. Omit to keep each environment's current allocation. */
  limitCredits?: number
  /** Let the environment keep billing the linked pay-as-you-go plan after its allocation. */
  payGoOverage: boolean
  /** Let the environment draw unallocated tenant capacity after its allocation. */
  tenantPool: boolean
  alert: boolean
}

export interface EnvironmentLimitState {
  allocated: number | null
  payGoOverage: boolean | null
  tenantPool: boolean | null
  alert: boolean | null
}

export type EnvironmentLimitStatus =
  | 'preview' // dry run: a change would be written
  | 'unchanged' // already matches; nothing written
  | 'verified' // written and read back with the requested values
  | 'mismatch' // write accepted but the read-back does not show it
  | 'skipped' // nothing to do or nothing possible, with a reason
  | 'failed' // the read or the write failed

export interface EnvironmentLimitResult {
  environmentId: string
  environmentName?: string
  status: EnvironmentLimitStatus
  before: EnvironmentLimitState | null
  /** The values requested for this environment. */
  desired: EnvironmentLimitState | null
  /** Authoritative values read back from the API after a write. */
  after: EnvironmentLimitState | null
  /** Fixed, client-safe reason. Upstream text is logged, never returned. */
  reason?: string
  httpStatus?: number
}

export interface EnvironmentTarget {
  environmentId: string
  environmentName?: string
}

export interface ApplyOverageLimitsOptions {
  targets: EnvironmentTarget[]
  settings: OverageLimitSettings
  dryRun: boolean
  /** Delay between read-back attempts. Tests set 0. */
  verifyDelayMs?: number
}

export interface ApplyOverageLimitsSummary {
  dryRun: boolean
  total: number
  counts: Record<EnvironmentLimitStatus, number>
  results: EnvironmentLimitResult[]
  /** The delegated session was lost mid-run; completed rows are kept and remaining work was not attempted. */
  reauthRequired?: boolean
}

export class EnvironmentScopeError extends Error {
  /** Fixed, client-safe text; never built from upstream responses. */
  readonly publicMessage: string

  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.publicMessage = message
    this.name = 'EnvironmentScopeError'
  }
}

function toState(allocation: Awaited<ReturnType<typeof getCurrencyAllocation>>): EnvironmentLimitState {
  // An omitted rule stays null so it can never satisfy a requested "off".
  const rules = allocation.ruleStates
  return {
    allocated: allocation.allocated,
    payGoOverage: rules?.payGo ?? null,
    tenantPool: rules?.tenantPool ?? null,
    alert: rules?.alert ?? null,
  }
}

function matches(state: EnvironmentLimitState, desired: EnvironmentLimitState): boolean {
  return (
    state.allocated === desired.allocated &&
    state.payGoOverage === desired.payGoOverage &&
    state.tenantPool === desired.tenantPool &&
    state.alert === desired.alert
  )
}

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve())

function statusOf(error: unknown): number | undefined {
  if (isUpstreamTimeoutError(error)) return 504
  return error instanceof PowerPlatformLicensingError ? error.status : undefined
}

function failureReason(error: unknown, action: 'read' | 'write'): string {
  if (isDelegatedAuthRequiredError(error)) return REAUTH_REASON
  const status = statusOf(error)
  if (status === 504) {
    return action === 'read'
      ? 'The Power Platform API did not respond in time. The current allocation could not be read.'
      : 'The Power Platform API did not respond in time. The limit was not confirmed.'
  }
  if (status === 401) return 'Your session cannot call the Power Platform API. Sign out and sign back in.'
  if (status === 403) {
    return `You are not allowed to ${action} licensing allocations for this environment. A Power Platform administrator role is required.`
  }
  if (status === 404) return 'This environment has no Copilot Studio entitlement to limit.'
  if (status === 429) return 'The Power Platform API is throttling requests. Retry later.'
  if (status === 400) {
    return action === 'write'
      ? 'The Power Platform API rejected the limit. The environment may not be linked to a billing plan or may be governed by an environment group rule.'
      : 'The Power Platform API rejected the allocation read.'
  }
  return action === 'read'
    ? 'The current allocation could not be read.'
    : 'The limit could not be written.'
}

async function readState(environmentId: string, token: string): Promise<EnvironmentLimitState> {
  return toState(await getCurrencyAllocation(environmentId, token))
}

interface RunControl {
  token: string
  /** Set when the delegated session is lost; later environments are not attempted. */
  reauthRequired: boolean
}

/** Read, optionally write, and verify one environment. Never throws. */
async function applyToEnvironment(
  target: EnvironmentTarget,
  settings: OverageLimitSettings,
  dryRun: boolean,
  verifyDelayMs: number,
  control: RunControl
): Promise<EnvironmentLimitResult> {
  const base = { environmentId: target.environmentId, ...(target.environmentName ? { environmentName: target.environmentName } : {}) }
  const { token } = control

  if (control.reauthRequired) {
    return { ...base, status: 'failed', before: null, desired: null, after: null, reason: REAUTH_REASON, httpStatus: 401 }
  }

  let before: EnvironmentLimitState
  try {
    before = await readState(target.environmentId, token)
  } catch (error) {
    logger.error('[PAYG environment limits] Allocation read failed (status %s) for %s', statusOf(error), target.environmentId)
    if (isDelegatedAuthRequiredError(error)) control.reauthRequired = true
    return {
      ...base,
      status: statusOf(error) === 404 ? 'skipped' : 'failed',
      before: null,
      desired: null,
      after: null,
      reason: failureReason(error, 'read'),
      httpStatus: isDelegatedAuthRequiredError(error) ? 401 : statusOf(error),
    }
  }

  const allocation = settings.limitCredits ?? before.allocated
  if (allocation === null) {
    return {
      ...base,
      status: 'skipped',
      before,
      desired: null,
      after: null,
      reason: 'No allocation exists to preserve. Enter a credit limit to set one.',
    }
  }

  const desired: EnvironmentLimitState = {
    allocated: allocation,
    payGoOverage: settings.payGoOverage,
    tenantPool: settings.tenantPool,
    alert: settings.alert,
  }

  if (matches(before, desired)) {
    return { ...base, status: 'unchanged', before, desired, after: before }
  }
  if (dryRun) return { ...base, status: 'preview', before, desired, after: null }

  // A timed-out write may still have been applied, so it is reconciled by the read-back below.
  let writeOutcomeUnknown = false
  try {
    await writeCopilotCreditAllocation(
      target.environmentId,
      allocation,
      { alert: settings.alert, tenantPool: settings.tenantPool, payGo: settings.payGoOverage },
      token
    )
  } catch (error) {
    logger.error('[PAYG environment limits] Allocation write failed (status %s) for %s', statusOf(error), target.environmentId)
    if (isUpstreamTimeoutError(error)) {
      writeOutcomeUnknown = true
    } else {
      if (isDelegatedAuthRequiredError(error)) control.reauthRequired = true
      return {
        ...base,
        status: 'failed',
        before,
        desired,
        after: null,
        reason: failureReason(error, 'write'),
        httpStatus: isDelegatedAuthRequiredError(error) ? 401 : statusOf(error),
      }
    }
  }

  let after: EnvironmentLimitState | null = null
  let reauthDuringReadBack = false
  for (let attempt = 0; attempt < VERIFY_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await sleep(verifyDelayMs)
    try {
      after = await readState(target.environmentId, token)
      if (matches(after, desired)) return { ...base, status: 'verified', before, desired, after }
    } catch (error) {
      logger.error('[PAYG environment limits] Read-back failed (status %s) for %s', statusOf(error), target.environmentId)
      if (isDelegatedAuthRequiredError(error)) {
        control.reauthRequired = true
        reauthDuringReadBack = true
        break
      }
    }
  }

  const unverified = 'Check the environment in the Power Platform admin center before retrying.'
  let reason: string
  if (reauthDuringReadBack) {
    reason = `${REAUTH_REASON} The write may have been applied but could not be read back. ${unverified}`
  } else if (writeOutcomeUnknown) {
    reason = `The write request timed out, so its outcome is unknown${after ? ' and the API still reports different values' : ' and could not be read back'}. ${unverified}`
  } else if (after) {
    reason = `The write was accepted but the API still reports different values. ${unverified}`
  } else {
    reason = `The write was accepted but the result could not be read back. ${unverified}`
  }

  return { ...base, status: 'mismatch', before, desired, after, reason }
}

/**
 * Apply (or preview) the settings to each target. Sequential-ish and bounded:
 * the licensing API throttles aggressively, and 429 is retried with
 * `Retry-After` inside the shared request helper.
 */
export async function applyEnvironmentOverageLimits(
  options: ApplyOverageLimitsOptions
): Promise<ApplyOverageLimitsSummary> {
  const { targets, settings, dryRun, verifyDelayMs = 1000 } = options

  // Acquired once so a lost session rejects with DelegatedAuthRequiredError (401
  // reauth_required via toClientError) before any environment is touched.
  const control: RunControl = { token: await getPowerPlatformTokenForUser(), reauthRequired: false }

  const results = await mapWithConcurrency(targets, WRITE_CONCURRENCY, (target) =>
    applyToEnvironment(target, settings, dryRun, verifyDelayMs, control)
  )

  const counts: Record<EnvironmentLimitStatus, number> = {
    preview: 0,
    unchanged: 0,
    verified: 0,
    mismatch: 0,
    skipped: 0,
    failed: 0,
  }
  for (const result of results) counts[result.status] += 1

  return {
    dryRun,
    total: results.length,
    counts,
    results,
    ...(control.reauthRequired ? { reauthRequired: true } : {}),
  }
}

interface BapListResponse {
  value?: { name?: string; properties?: { displayName?: string } }[]
  nextLink?: string
}

function isTrustedBapUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.hostname === BAP_HOST &&
      url.port === '' &&
      url.pathname === BAP_ENVIRONMENTS_PATH &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}

const LIST_FAILURE = 'The environment list could not be read.'

async function fetchBapPage(url: string, token: string): Promise<BapListResponse | null> {
  // Re-checked at the point of use: the bearer token must never reach another destination.
  if (!isTrustedBapUrl(url)) {
    throw new EnvironmentScopeError('The environment list returned an untrusted continuation link.', 502)
  }

  for (let attempt = 0; ; attempt += 1) {
    let response: Response
    let text: string
    try {
      response = await fetchWithTimeout(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        redirect: 'error',
      })
      text = await response.text()
    } catch (error) {
      if (isUpstreamTimeoutError(error)) {
        throw new EnvironmentScopeError('The environment list request timed out. Retry later.', 504)
      }
      throw new EnvironmentScopeError(LIST_FAILURE, 502)
    }

    if ((response.status === 429 || response.status === 503) && attempt < MAX_LIST_ATTEMPTS - 1) {
      const seconds = Number(response.headers.get('retry-after'))
      await sleep(Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 30) * 1000 : 1000 * 2 ** attempt)
      continue
    }
    if (!response.ok) {
      throw new EnvironmentScopeError(LIST_FAILURE, response.status === 403 ? 403 : 502)
    }
    try {
      return JSON.parse(text) as BapListResponse | null
    } catch {
      return null
    }
  }
}

/**
 * Every environment the signed-in administrator can see, following the
 * continuation link only to the same trusted host. Throws instead of returning
 * a partial list, because "apply to all" must never silently cover a subset.
 */
export async function listAdministeredEnvironments(): Promise<EnvironmentTarget[]> {
  const token = await getBapTokenForUser()
  const environments = new Map<string, EnvironmentTarget>()

  const { items, complete } = await collectGraphPages<NonNullable<BapListResponse['value']>[number]>(
    async (nextLink) => {
      const body = await fetchBapPage(nextLink ?? BAP_ENVIRONMENTS_URL, token)
      if (!body || !Array.isArray(body.value)) {
        throw new EnvironmentScopeError('The environment list could not be read.', 502)
      }
      if (body.nextLink && !isTrustedBapUrl(body.nextLink)) {
        throw new EnvironmentScopeError('The environment list returned an untrusted continuation link.', 502)
      }
      return { value: body.value, '@odata.nextLink': body.nextLink }
    },
    { maxPages: MAX_LIST_PAGES, laterPageFailure: 'throw', label: 'payg-environment-limits' }
  )

  if (!complete) {
    throw new EnvironmentScopeError(
      'The tenant has more environments than can be listed in one request. Select a subset.',
      422
    )
  }
  for (const env of items) {
    if (!env?.name) continue
    const name = env.properties?.displayName
    environments.set(env.name, { environmentId: env.name, ...(name ? { environmentName: name } : {}) })
  }
  if (environments.size > MAX_ALL_ENVIRONMENTS) {
    throw new EnvironmentScopeError(
      `The tenant has ${environments.size} environments; apply to all supports at most ${MAX_ALL_ENVIRONMENTS}. Select a subset.`,
      422
    )
  }
  return [...environments.values()]
}
