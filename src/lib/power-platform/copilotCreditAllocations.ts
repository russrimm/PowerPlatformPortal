import 'server-only'

import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { fetchWithTimeout, isUpstreamTimeoutError } from '@/lib/fetchWithTimeout'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { logger } from '@/lib/logger'

/**
 * Copilot Credits allocation management over the Power Platform API.
 *
 * Copilot Credits are the `MCSMessages` entitlement and are managed through the
 * `licensing/allocationsV2` operations:
 *
 * - `GET  /licensing/allocationsV2/availability`            — credits still available to allocate
 * - `GET  /licensing/allocationsV2/entitlements/reserved`   — credits currently reserved for a scope
 * - `PUT  /licensing/allocationsV2`                         — write an environment's allocation
 * - `GET  /licensing/allocationsByEnvironment/{id}`          — allocation plus enforcement rules
 *
 * Reference:
 * https://learn.microsoft.com/en-us/power-platform/admin/programmability-tutorial-manage-copilot-credit-allocations
 * https://learn.microsoft.com/en-us/rest/api/power-platform/licensing/allocation
 */

const API_VERSION = '2024-10-01'
const POWER_PLATFORM_API_BASE = 'https://api.powerplatform.com/licensing'

/** Entitlement ID that represents Copilot Credits. */
export const COPILOT_CREDITS_ENTITLEMENT_ID = 'MCSMessages'

/** Enforcement rule types supported by `allocationsV2`. */
export const ENFORCEMENT_RULE_TYPES = ['Alert', 'PayGo', 'TenantPool', 'Deny', 'Throttle'] as const
export type EnforcementRuleType = (typeof ENFORCEMENT_RULE_TYPES)[number]

/**
 * `tenantPool` is the API name for the admin center's
 * **Draw from the available capacity in my tenant** option. When enabled the
 * environment keeps consuming unallocated tenant capacity after it exhausts its
 * own allocation; when disabled it is capped at its allocation.
 */
export interface EnforcementRules {
  alert: boolean
  tenantPool: boolean
  payGo: boolean
  deny: boolean
  throttle: boolean
}

export type CopilotCreditAllocationRules = Pick<EnforcementRules, 'alert' | 'tenantPool'>

export const DEFAULT_ENFORCEMENT_RULES: EnforcementRules = {
  alert: true,
  tenantPool: false,
  payGo: false,
  deny: true,
  throttle: false,
}

export interface EntitlementAvailability {
  entitlementId: string
  availableQuantity: number
  unit: string | null
}

export interface CopilotCreditAllocation {
  environmentId: string
  /**
   * Credits allocated to this environment, from the environment's own
   * allocations read. Never the tenant-wide reserved total.
   */
  allocated: number
  /**
   * Credits reserved across the whole tenant. The reserved endpoint returns the
   * same tenant-wide total for every environment filter (verified against a live
   * tenant), so it is informational and never an environment's allocation.
   * `null` when that read failed or reported nothing.
   */
  tenantReserved: number | null
  /** Credits drawn automatically from tenant capacity for this environment, when reported. */
  autoAllocated: number | null
  /** Credits still available to allocate from tenant capacity, when reported. */
  available: number | null
  unit: string | null
  enforcementRules: EnforcementRules
  /**
   * `false` means the read returned no enforcement rules, so the rules shown are
   * the portal defaults, not tenant state.
   */
  enforcementRulesFromUpstream: boolean
  /**
   * Set when a write was accepted but the follow-up read failed. Values are the
   * ones just written; `available` and `unit` were not re-read. Do not resubmit.
   */
  readBackFailed?: boolean
}

export class PowerPlatformLicensingError extends Error {
  readonly status: number
  readonly upstreamBody: string

  constructor(status: number, upstreamBody: string) {
    super(upstreamBody || `Power Platform Licensing API returned HTTP ${status}`)
    this.name = 'PowerPlatformLicensingError'
    this.status = status
    this.upstreamBody = upstreamBody
  }
}

/**
 * Static, client-safe explanation for a failed licensing call. The upstream body
 * is never included: it can carry tenant identifiers and provider internals.
 */
export function describeLicensingFailure(error: unknown): string {
  if (isDelegatedAuthRequiredError(error)) return 'Sign in again to restore delegated access, then retry.'
  if (!(error instanceof PowerPlatformLicensingError)) return 'The request to Power Platform failed.'
  if (error.upstreamBody.includes('TenantPoolLockedByPolicy')) {
    return 'An environment group rule controls "Draw from the available capacity in my tenant" for this environment. Change the group rule or remove the environment from the group.'
  }
  if (error.status === 401 || error.status === 403) {
    return 'Power Platform denied the request. Capacity changes need the Power Platform Administrator or Global Administrator role.'
  }
  if (error.status === 404) return 'Power Platform could not find this environment or its Copilot Credits entitlement.'
  if (error.status === 429) return 'Power Platform is throttling requests. Wait a moment and try again.'
  if (error.status >= 400 && error.status < 500) return 'Power Platform rejected the request.'
  return 'Power Platform could not complete the request.'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function toFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function toUnit(value: unknown): string | null {
  return typeof value === 'string' && value && value !== 'NotSpecified' ? value : null
}

const MAX_REQUEST_ATTEMPTS = 4
const MAX_RETRY_WAIT_MS = 30_000

/** Wait before retrying a throttled call: `Retry-After` when sent, else exponential backoff. */
function retryDelayMs(response: Response, attempt: number): number {
  const header = response.headers.get('retry-after')?.trim()
  if (header) {
    const seconds = Number(header)
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_WAIT_MS)
    const date = Date.parse(header)
    if (Number.isFinite(date)) return Math.min(Math.max(date - Date.now(), 0), MAX_RETRY_WAIT_MS)
  }
  return Math.min(1000 * 2 ** attempt, 8000)
}

/** Body text, or '' when unreadable. A deadline expiry is rethrown so it is never mistaken for an empty body. */
async function readBodyText(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch (error) {
    if (isUpstreamTimeoutError(error)) throw error
    return ''
  }
}

export interface LicensingResponse {
  status: number
  body: unknown
  headers: Headers
}

/**
 * Delegated call to the Power Platform licensing API. Retries only throttling
 * (429) and 503, honoring `Retry-After`; every operation used here is a read or
 * an idempotent replace, so a retry cannot repeat a side effect.
 */
async function licensingRequestRaw(
  path: string,
  init: RequestInit = {},
  preAcquiredToken?: string
): Promise<LicensingResponse> {
  const token = preAcquiredToken ?? (await getPowerPlatformTokenForUser())

  for (let attempt = 0; ; attempt += 1) {
    const response = await fetchWithTimeout(`${POWER_PLATFORM_API_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    })

    if ((response.status === 429 || response.status === 503) && attempt < MAX_REQUEST_ATTEMPTS - 1) {
      const delay = retryDelayMs(response, attempt)
      await readBodyText(response)
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
      continue
    }

    if (!response.ok) {
      throw new PowerPlatformLicensingError(response.status, await readBodyText(response))
    }

    // PUT allocationsV2 returns NeptuneOperationResult, but an empty body is valid too.
    const text = await readBodyText(response)
    let body: unknown = null
    if (text) {
      try {
        body = JSON.parse(text) as unknown
      } catch {
        body = text
      }
    }

    // The documented 200 response can still describe a failed operation.
    if (isRecord(body) && body.isErrorResult === true) {
      const status = toFiniteNumber(body.statusCode)
      throw new PowerPlatformLicensingError(status !== null && status >= 400 && status < 600 ? status : 502, text)
    }
    return { status: response.status, body, headers: response.headers }
  }
}

async function licensingRequest(path: string, init: RequestInit = {}, token?: string): Promise<unknown> {
  return (await licensingRequestRaw(path, init, token)).body
}

/**
 * OData filter scoping a licensing query to the Copilot Credits entitlement and,
 * when given, one environment. The allocation availability and reserved
 * endpoints answer HTTP 400 without a `$filter` (verified against a live
 * tenant), so the entitlement clause is always present.
 */
function copilotCreditsFilter(environmentId?: string): string {
  const entitlement = `EntitlementId in ('${COPILOT_CREDITS_ENTITLEMENT_ID}')`
  return environmentId ? `environmentId eq '${environmentId.replace(/'/g, "''")}' and ${entitlement}` : entitlement
}

function buildQuery(environmentId?: string): string {
  const params = new URLSearchParams({ 'api-version': API_VERSION })
  params.set('$filter', copilotCreditsFilter(environmentId))
  return `?${params.toString()}`
}

/**
 * Credits available to allocate. Scoped to an environment when `environmentId`
 * is supplied, otherwise reported for the whole tenant.
 */
export async function getCopilotCreditAvailability(
  environmentId?: string
): Promise<EntitlementAvailability[]> {
  const body = await licensingRequest(`/allocationsV2/availability${buildQuery(environmentId)}`)
  const entries = isRecord(body) && Array.isArray(body.entitlementAllocationsAvailable)
    ? body.entitlementAllocationsAvailable
    : []

  return entries
    .filter(isRecord)
    .map((entry) => ({
      entitlementId: typeof entry.entitlementId === 'string' ? entry.entitlementId : '',
      availableQuantity: toFiniteNumber(entry.availableQuantity),
      unit: toUnit(entry.unit),
    }))
    // An entry without a numeric quantity is "not reported", never zero.
    .filter((entry): entry is EntitlementAvailability => entry.availableQuantity !== null)
}

/** Credits currently reserved for the environment. */
async function getReservedCopilotCredits(
  environmentId: string
): Promise<{ quantity: number; unit: string | null } | null> {
  const body = await licensingRequest(
    `/allocationsV2/entitlements/reserved${buildQuery(environmentId)}`
  )
  const entries = Array.isArray(body)
    ? body
    : isRecord(body) && Array.isArray(body.value)
      ? body.value
      : []

  const match = entries
    .filter(isRecord)
    .find((entry) => entry.entitlementId === COPILOT_CREDITS_ENTITLEMENT_ID)
  if (!match || !isRecord(match.reserved)) return null

  return {
    quantity: toFiniteNumber(match.reserved.quantity) ?? 0,
    unit: toUnit(match.reserved.unit),
  }
}

function readEnforcementRules(rules: unknown): EnforcementRules | null {
  if (!Array.isArray(rules) || rules.length === 0) return null

  const enabled = (ruleType: EnforcementRuleType) =>
    rules.some((rule) => isRecord(rule) && rule.ruleType === ruleType && rule.enabled === true)

  return {
    alert: enabled('Alert'),
    tenantPool: enabled('TenantPool'),
    payGo: enabled('PayGo'),
    deny: enabled('Deny'),
    throttle: enabled('Throttle'),
  }
}

/** Per-rule state where `null` means the response did not report that rule. */
export interface EnforcementRuleStates {
  alert: boolean | null
  tenantPool: boolean | null
  payGo: boolean | null
}

function readRuleState(rules: unknown[], ruleType: EnforcementRuleType): boolean | null {
  const matching = rules.filter((rule) => isRecord(rule) && rule.ruleType === ruleType) as Record<string, unknown>[]
  if (matching.length === 0) return null
  if (matching.some((rule) => rule.enabled === true)) return true
  return matching.every((rule) => rule.enabled === false) ? false : null
}

/**
 * Unlike {@link readEnforcementRules}, an omitted or malformed rule stays
 * unknown instead of becoming `false`, so a sparse response can never confirm
 * that a rule was turned off.
 */
function readEnforcementRuleStates(rules: unknown): EnforcementRuleStates | null {
  if (!Array.isArray(rules) || rules.length === 0) return null
  return {
    alert: readRuleState(rules, 'Alert'),
    tenantPool: readRuleState(rules, 'TenantPool'),
    payGo: readRuleState(rules, 'PayGo'),
  }
}

/**
 * Currency allocation read that carries enforcement-rule state, which
 * `allocationsV2` does not return.
 *
 * Uses the documented `GET /licensing/allocationsByEnvironment/{environmentId}`
 * (2024-10-01), whose `currencyAllocations[]` include `enforcementRules` with
 * `PayGo`. The older `GET /licensing/environments/{id}/allocations` is documented
 * to return only `allocated`, so it cannot verify a rule write.
 *
 * Exported for the tenant drift collector, which diffs `allocated` plus the
 * enforcement rules and needs neither the reserved nor the availability read.
 * Going through {@link getCopilotCreditAllocation} there would triple the
 * upstream calls per environment for a value the drift report never compares.
 *
 * `ruleStates` keeps omitted rules as `null` for callers that must not treat
 * "not reported" as "off". A caller that fans out can pass a `token` acquired
 * once so a lost session surfaces before any request is made.
 */
export async function getCurrencyAllocation(
  environmentId: string,
  token?: string
): Promise<{
  allocated: number | null
  autoAllocated: number | null
  enforcementRules: EnforcementRules | null
  ruleStates: EnforcementRuleStates | null
}> {
  const body = await licensingRequest(
    `/allocationsByEnvironment/${encodeURIComponent(environmentId)}?api-version=${API_VERSION}`,
    {},
    token
  )
  const allocations = isRecord(body) && Array.isArray(body.currencyAllocations)
    ? body.currencyAllocations.filter(isRecord)
    : []
  const match = allocations.find((entry) => entry.currencyType === COPILOT_CREDITS_ENTITLEMENT_ID)
  if (!match) return { allocated: null, autoAllocated: null, enforcementRules: null, ruleStates: null }

  return {
    allocated: toFiniteNumber(match.allocated),
    autoAllocated: toFiniteNumber(match.autoAllocated),
    enforcementRules: readEnforcementRules(match.enforcementRules),
    ruleStates: readEnforcementRuleStates(match.enforcementRules),
  }
}

/**
 * Consolidated allocation view for an environment: how much is allocated to it,
 * how much is left to allocate, and the enforcement rules in force.
 *
 * `allocated` comes from the environment's own allocations read. The reserved
 * endpoint is deliberately not used for it: it returns the tenant-wide reserved
 * total whatever environment filter is sent, so it would show the same number
 * for every environment. The three upstream reads are independent; a failure of
 * the allocations read is fatal because it carries the primary value, while the
 * availability and tenant-wide reserved reads degrade the view.
 */
export async function getCopilotCreditAllocation(
  environmentId: string
): Promise<CopilotCreditAllocation> {
  const [reservedResult, availabilityResult, currencyResult] = await Promise.allSettled([
    getReservedCopilotCredits(environmentId),
    getCopilotCreditAvailability(environmentId),
    getCurrencyAllocation(environmentId),
  ])

  if (currencyResult.status === 'rejected') throw currencyResult.reason
  const currency = currencyResult.value

  if (reservedResult.status === 'rejected') {
    logger.warn('[Copilot Credit Allocations] Tenant reserved read failed', describeLicensingFailure(reservedResult.reason))
  }

  const availability = availabilityResult.status === 'fulfilled'
    ? availabilityResult.value.find((entry) => entry.entitlementId === COPILOT_CREDITS_ENTITLEMENT_ID)
    : undefined

  if (availabilityResult.status === 'rejected') {
    logger.warn('[Copilot Credit Allocations] Availability read failed', describeLicensingFailure(availabilityResult.reason))
  }

  const reserved = reservedResult.status === 'fulfilled' ? reservedResult.value : null

  return {
    environmentId,
    // An environment with no Copilot Credits entry has nothing allocated to it.
    allocated: currency.allocated ?? 0,
    tenantReserved: reserved ? reserved.quantity : null,
    autoAllocated: currency.autoAllocated,
    available: availability ? availability.availableQuantity : null,
    unit: reserved?.unit ?? availability?.unit ?? null,
    enforcementRules: currency.enforcementRules ?? DEFAULT_ENFORCEMENT_RULES,
    enforcementRulesFromUpstream: currency.enforcementRules !== null,
  }
}

/**
 * Write an environment's Copilot Credits allocation and enforcement rules.
 *
 * Match the admin center's TenantPool and Alert payload, including ruleData.
 * Other rule types need separately verified configuration before use here.
 */
export async function setCopilotCreditAllocation(
  environmentId: string,
  quantity: number,
  enforcementRules: CopilotCreditAllocationRules
): Promise<CopilotCreditAllocation> {
  await writeCopilotCreditAllocation(environmentId, quantity, enforcementRules)

  // The write is accepted from here on. A failed confirmation read must not turn
  // it into a reported failure, which would invite a duplicate submission.
  try {
    return await getCopilotCreditAllocation(environmentId)
  } catch (error) {
    logger.warn('[Copilot Credit Allocations] Read-back after write failed', describeLicensingFailure(error))
    return {
      environmentId,
      allocated: quantity,
      tenantReserved: null,
      autoAllocated: null,
      available: null,
      unit: null,
      enforcementRules: {
        ...DEFAULT_ENFORCEMENT_RULES,
        alert: enforcementRules.alert,
        tenantPool: enforcementRules.tenantPool,
      },
      enforcementRulesFromUpstream: false,
      readBackFailed: true,
    }
  }
}

/** Rules accepted by {@link writeCopilotCreditAllocation}. `payGo` is sent only when defined. */
export type CopilotCreditWriteRules = CopilotCreditAllocationRules & { payGo?: boolean }

/**
 * `PUT /licensing/allocationsV2` for one environment, without a read-back.
 *
 * `PayGo` is the documented `AllocationEnforcementRuleTypes` value behind the
 * admin center's **Bill to my pay-as-you-go billing plan** overage option. Its
 * `ruleData` schema is not documented, so it is sent empty, exactly as the
 * captured TenantPool and Alert payloads are. Callers must verify the result
 * with a read: a documented 200 is not proof the rule was applied.
 *
 * The documented responses are 200, 400, 401 and 403 only. A 202 is tolerated
 * and returned to the caller so it can verify by reading back.
 */
export async function writeCopilotCreditAllocation(
  environmentId: string,
  quantity: number,
  enforcementRules: CopilotCreditWriteRules,
  token?: string
): Promise<LicensingResponse> {
  return licensingRequestRaw(`/allocationsV2?api-version=${API_VERSION}`, {
    method: 'PUT',
    body: JSON.stringify({
      scope: { environmentId },
      allocatedEntitlements: [
        {
          entitlementId: COPILOT_CREDITS_ENTITLEMENT_ID,
          allocation: { quantity },
          enforcementRules: [
            { ruleType: 'TenantPool', enabled: enforcementRules.tenantPool, ruleData: {} },
            { ruleType: 'Alert', enabled: enforcementRules.alert, ruleData: {} },
            ...(typeof enforcementRules.payGo === 'boolean'
              ? [{ ruleType: 'PayGo', enabled: enforcementRules.payGo, ruleData: {} }]
              : []),
          ],
        },
      ],
    }),
  }, token)
}

/**
 * Upper bound on how many environments a single bulk allocation request may
 * target. `PUT allocationsV2` has no native multi-environment form, so a bulk
 * request issues one sequential write per environment; this cap keeps a single
 * HTTP request from running an unbounded number of upstream calls.
 */
export const MAX_BULK_ALLOCATION_ENVIRONMENTS = 25

export interface BulkCopilotCreditAllocationResult {
  environmentId: string
  status: 'success' | 'error'
  allocation?: CopilotCreditAllocation
  /** Static, client-safe failure reason; never an upstream body. */
  error?: string
}

/**
 * Apply the same Copilot Credits allocation and enforcement rules to many
 * environments in one call.
 *
 * Writes run sequentially, not in parallel: `allocationsV2` has no batch
 * operation, so each environment is still its own `PUT` request, and running
 * them one at a time keeps a single slow or throttled environment from
 * competing with the others for the same tenant rate limit. Each environment's
 * outcome is captured independently — one failure does not abort the rest of
 * the batch.
 *
 * A delegated-auth failure is the exception: it affects every remaining write,
 * so the batch stops, the unattempted environments are reported as not
 * attempted, and a failure before the first write is rethrown so the caller can
 * answer `401 reauth_required`.
 */
export async function setCopilotCreditAllocationsBulk(
  environmentIds: string[],
  quantity: number,
  enforcementRules: CopilotCreditAllocationRules
): Promise<BulkCopilotCreditAllocationResult[]> {
  const results: BulkCopilotCreditAllocationResult[] = []

  for (const [index, environmentId] of environmentIds.entries()) {
    try {
      const allocation = await setCopilotCreditAllocation(environmentId, quantity, enforcementRules)
      results.push({ environmentId, status: 'success', allocation })
    } catch (error) {
      if (isDelegatedAuthRequiredError(error)) {
        if (index === 0) throw error
        const reason = `${describeLicensingFailure(error)} This environment was not attempted.`
        for (const remaining of environmentIds.slice(index)) {
          results.push({ environmentId: remaining, status: 'error', error: reason })
        }
        break
      }
      logger.warn('[Copilot Credit Allocations] Bulk write failed for one environment', describeLicensingFailure(error))
      results.push({ environmentId, status: 'error', error: describeLicensingFailure(error) })
    }
  }

  return results
}
