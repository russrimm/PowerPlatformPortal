import 'server-only'

import { logger } from '@/lib/logger'

import { findEnvironmentCredits } from './creditImport'
import {
  getCreditImport,
  getGuardrailOrThrow,
  listGuardrailsOrThrow,
  recordEvaluation,
  type StoredCreditImport,
} from './store'
import { getMonthToDateAzureCost, currentMonthStart } from './spend'
import type {
  EnvironmentCapReading,
  EnvironmentOutcome,
  GuardrailEvaluation,
  GuardrailEvaluationRun,
  PaygGuardrail,
  SignalReading,
} from './types'

/**
 * Evaluation and enforcement for pay-as-you-go budget guardrails.
 *
 * Enforcement is a single Power Platform call — remove an environment from its
 * billing policy — which stops that environment's metered consumption being
 * charged to the policy's Azure subscription. There is no partial throttle: an
 * environment is either linked and billable or unlinked and not.
 *
 * That bluntness is why this module is conservative in one specific way:
 * **a signal that could not be read never trips the guardrail.** Unlinking on
 * missing data would take a production environment offline because Cost
 * Management happened to be throttled, which is a worse outcome than briefly
 * overspending. Unreadable signals are reported with `unavailableReason` and
 * treated as "not breached".
 */

const API_VERSION = '2024-10-01'
const PP_API_BASE = 'https://api.powerplatform.com'

/**
 * Tokens the evaluation needs. Supplied by the caller so the same engine serves
 * both an interactive admin (delegated, attributable) and the scheduled runner
 * (app-only, no signed-in user) without branching internally.
 */
export interface GuardrailTokens {
  /** Azure Resource Manager token, for Cost Management. */
  azure: string | null
  /** `api.powerplatform.com` token, for listing and unlinking environments. */
  powerPlatform: string | null
}

export interface EvaluateOptions {
  tenantId: string
  tokens: GuardrailTokens
  /** Evaluate one policy, or every configured policy when omitted. */
  policyId?: string
  /**
   * Report what would happen without unlinking anything. Required: callers
   * choose preview or enforcement explicitly rather than inheriting a default.
   */
  dryRun: boolean
  trigger: 'manual' | 'scheduled'
  /** UPN for `manual`. Omitted for `scheduled`, which has no signed-in user. */
  triggeredBy?: string
  now?: Date
}

/** Environment as returned by the billing-policy environments endpoint. */
interface LinkedEnvironment {
  environmentId: string
  environmentName?: string
}

function toNumberOrNull(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * Compare one signal against its budget.
 *
 * Returns `breached: false` whenever the budget is unset or the observation is
 * missing — see the module note on why missing data must never enforce.
 */
function evaluateSignal(
  signal: SignalReading['signal'],
  observed: number | null,
  budget: number | null,
  thresholdPercent: number,
  unavailableReason?: string
): SignalReading {
  const threshold = budget === null ? null : (budget * thresholdPercent) / 100

  return {
    signal,
    observed,
    budget,
    threshold,
    breached: observed !== null && threshold !== null && observed >= threshold,
    ...(observed === null && unavailableReason ? { unavailableReason } : {}),
  }
}

/**
 * Whether an imported credit report belongs to an earlier month than `now`.
 *
 * Credits are compared against a monthly budget, so last month's total says
 * nothing about this month. Acting on it would unlink environments on the first
 * sweep after rollover, when real consumption has just reset to zero. The
 * Report dates, not upload time, establish coverage. Cross-month totals cannot
 * safely be attributed to this month's budget.
 */
export function isCreditImportStale(
  creditImport: Pick<StoredCreditImport, 'importedAt' | 'periodStart' | 'periodEnd'>,
  now: Date
): boolean {
  const monthStart = currentMonthStart(now)
  const { periodStart, periodEnd } = creditImport
  const today = now.toISOString().slice(0, 10)
  return !periodStart || !periodEnd || periodStart < monthStart || periodEnd < periodStart || periodEnd > today
}

/** List the environments currently linked to a billing policy. */
async function listLinkedEnvironments(
  policyId: string,
  token: string
): Promise<LinkedEnvironment[]> {
  const url = `${PP_API_BASE}/licensing/billingPolicies/${encodeURIComponent(policyId)}/environments?api-version=${API_VERSION}`

  const response = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  })

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    // Logged, never returned: the body can name environments the caller may
    // not otherwise be entitled to see.
    console.error(
      '[PAYG Guardrail] Failed to list environments for policy',
      policyId,
      response.status,
      body
    )
    throw new Error(`Failed to list linked environments (HTTP ${response.status})`)
  }

  const payload = (await response.json().catch(() => null)) as
    | { value?: unknown[]; environments?: unknown[] }
    | null

  const raw = (Array.isArray(payload?.value) ? payload?.value : payload?.environments) ?? []

  const environments: LinkedEnvironment[] = []
  for (const item of raw) {
    const env = item as {
      environmentId?: string
      id?: string
      name?: string
      environmentName?: string
    }
    const environmentId = env.environmentId || env.id
    if (!environmentId) continue

    const environmentName = env.environmentName || env.name
    environments.push(
      environmentName ? { environmentId, environmentName } : { environmentId }
    )
  }

  return environments
}

/** Detach environments from a billing policy, stopping their metered billing. */
async function unlinkEnvironments(
  policyId: string,
  environmentIds: string[],
  token: string
): Promise<void> {
  const url = `${PP_API_BASE}/licensing/billingPolicies/${encodeURIComponent(policyId)}/environments/remove?api-version=${API_VERSION}`

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ environmentIds }),
  })

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    console.error(
      '[PAYG Guardrail] Failed to unlink environments from policy',
      policyId,
      response.status,
      body
    )
    throw new Error(`Failed to unlink environments (HTTP ${response.status})`)
  }
}

/**
 * Evaluate a single guardrail and, unless this is a dry run, enforce it.
 *
 * Never throws: a failure is captured on the returned evaluation so one broken
 * policy cannot abort a scheduled sweep over the others.
 */
export async function evaluateGuardrail(
  guardrail: PaygGuardrail,
  options: Omit<EvaluateOptions, 'policyId'>
): Promise<GuardrailEvaluation> {
  const { tokens, dryRun, trigger, triggeredBy, now = new Date() } = options

  const evaluation: GuardrailEvaluation = {
    id: `${guardrail.policyId}|${now.toISOString()}`,
    tenantId: guardrail.tenantId,
    policyId: guardrail.policyId,
    policyName: guardrail.policyName,
    evaluatedAt: now.toISOString(),
    periodStart: currentMonthStart(now),
    dryRun,
    trigger,
    ...(triggeredBy ? { triggeredBy } : {}),
    policySignals: [],
    breached: false,
    action: guardrail.action,
    outcomes: [],
  }

  try {
    // ── Read both signals independently ──────────────────────────────────
    const costResult = guardrail.subscriptionId
      ? tokens.azure
        ? await getMonthToDateAzureCost({
            accessToken: tokens.azure,
            subscriptionId: guardrail.subscriptionId,
            resourceGroup: guardrail.resourceGroup,
            now,
          })
        : { amount: null, unavailableReason: 'No Azure token available for this run' }
      : { amount: null, unavailableReason: 'No Azure subscription on the billing policy' }

    const storedCreditImport = await getCreditImport(guardrail.tenantId)
    const creditImportStale = storedCreditImport ? isCreditImportStale(storedCreditImport, now) : false
    // A stale report is treated like a missing one: it never trips a guardrail.
    const creditImport = creditImportStale ? null : storedCreditImport

    const costSignal = evaluateSignal(
      'azureCost',
      costResult.amount,
      toNumberOrNull(guardrail.budgetAmount),
      guardrail.thresholdPercent,
      costResult.unavailableReason
    )

    // Policy-level credits are the sum across the policy's linked environments,
    // which requires knowing which environments those are. Resolve them first.
    let linked: LinkedEnvironment[] = []
    let linkedError: string | null = null
    if (tokens.powerPlatform) {
      try {
        linked = await listLinkedEnvironments(guardrail.policyId, tokens.powerPlatform)
      } catch (err) {
        linkedError = err instanceof Error ? err.message : 'Failed to list linked environments'
      }
    } else {
      linkedError = 'No Power Platform token available for this run'
    }

    const policyCredits = creditImport
      ? linked.reduce<number | null>((sum, env) => {
          const match = findEnvironmentCredits(
            creditImport.environments,
            env.environmentId,
            env.environmentName
          )
          return sum === null || !match ? null : sum + match.totalCredits
        }, 0)
      : null

    const creditSignal = evaluateSignal(
      'copilotCredits',
      // With no linked environments resolved there is nothing to sum, so the
      // reading is absent rather than a misleading zero.
      creditImport && linked.length > 0 ? policyCredits : null,
      toNumberOrNull(guardrail.creditBudget),
      guardrail.thresholdPercent,
      !creditImport
        ? creditImportStale
          ? 'The imported credit report has unknown, cross-month, or invalid coverage; import a report with explicit dates within the current UTC month'
          : 'No Copilot credit report has been imported'
        : linked.length === 0
          ? 'Linked environments could not be resolved'
          : policyCredits === null ? 'The imported report does not identify credit usage for every linked environment' : undefined
    )

    evaluation.policySignals = [costSignal, creditSignal]

    if (linkedError) {
      evaluation.error = linkedError
    }

    // ── Decide what to act on ────────────────────────────────────────────
    const policyBreached = costSignal.breached || creditSignal.breached
    evaluation.breached = policyBreached

    // A policy-wide breach is a kill switch: every linked environment goes.
    const targets = new Map<string, EnvironmentOutcome>()

    if (policyBreached) {
      for (const env of linked) {
        targets.set(env.environmentId, {
          environmentId: env.environmentId,
          environmentName: env.environmentName,
          trippedBy: 'policyBudget',
          unlinked: false,
        })
      }
    }

    // Per-environment caps act even when the policy budget is fine, so one
    // runaway environment does not have to take the whole policy with it.
    const capReadings: EnvironmentCapReading[] = []
    for (const cap of guardrail.environmentCaps ?? []) {
      const stillLinked = linked.some(
        (env) => env.environmentId.toLowerCase() === cap.environmentId.toLowerCase()
      )

      const envCredits = creditImport
        ? findEnvironmentCredits(
            creditImport.environments,
            cap.environmentId,
            cap.environmentName
          )?.totalCredits ?? null
        : null

      const creditCapBreached =
        typeof cap.maxCopilotCredits === 'number' &&
        envCredits !== null &&
        envCredits >= cap.maxCopilotCredits

      // Azure cost is only measurable at the policy's billing scope, not per
      // environment, so a per-environment cost cap is compared against the
      // policy total. Documented in the UI so the semantics are not surprising.
      const costCapBreached =
        typeof cap.maxAzureCost === 'number' &&
        costResult.amount !== null &&
        costResult.amount >= cap.maxAzureCost

      // A credit cap can only be checked against a current report. An
      // environment absent from a current report simply has no recorded usage.
      capReadings.push({
        environmentId: cap.environmentId,
        ...(cap.environmentName ? { environmentName: cap.environmentName } : {}),
        linked: stillLinked,
        creditObserved: envCredits,
        costObserved: costResult.amount,
        creditAvailable: typeof cap.maxCopilotCredits !== 'number' || envCredits !== null,
        costAvailable: typeof cap.maxAzureCost !== 'number' || costResult.amount !== null,
        breached: stillLinked && (creditCapBreached || costCapBreached),
      })

      if (targets.has(cap.environmentId) || !stillLinked) continue

      if (creditCapBreached || costCapBreached) {
        evaluation.breached = true
        targets.set(cap.environmentId, {
          environmentId: cap.environmentId,
          environmentName: cap.environmentName,
          trippedBy: creditCapBreached ? 'copilotCredits' : 'azureCost',
          unlinked: false,
        })
      }
    }

    if (capReadings.length > 0) evaluation.capReadings = capReadings

    const outcomes = Array.from(targets.values())

    // ── Enforce ──────────────────────────────────────────────────────────
    const shouldEnforce =
      guardrail.action === 'unlink' && !dryRun && outcomes.length > 0 && Boolean(tokens.powerPlatform)

    if (shouldEnforce) {
      try {
        await unlinkEnvironments(
          guardrail.policyId,
          outcomes.map((o) => o.environmentId),
          tokens.powerPlatform as string
        )
        for (const outcome of outcomes) outcome.unlinked = true

        logger.warn(
          '[PAYG Guardrail] Unlinked %d environment(s) from billing policy %s after a budget breach',
          outcomes.length,
          guardrail.policyId
        )
      } catch (err) {
        const message = 'Unlink failed'
        for (const outcome of outcomes) outcome.error = message
        evaluation.error = message
        console.error('[PAYG Guardrail] Unlink failed for policy', guardrail.policyId, err)
      }
    }

    evaluation.outcomes = outcomes
  } catch (err) {
    evaluation.error = 'Guardrail evaluation failed'
    console.error('[PAYG Guardrail] Evaluation failed for policy', guardrail.policyId, err)
  }

  // History is best-effort and must not fail an enforcement that already ran.
  await recordEvaluation(evaluation)

  return evaluation
}

/**
 * Evaluate every enabled guardrail for a tenant, or a single named policy.
 *
 * A disabled guardrail is skipped entirely — it is not evaluated, recorded, or
 * counted, so switching one off is a complete off switch.
 */
export async function evaluateGuardrails(
  options: EvaluateOptions
): Promise<GuardrailEvaluationRun> {
  const { tenantId, policyId, dryRun, trigger, now = new Date() } = options

  // Throws when the store cannot be read: an unreadable store must fail the run
  // visibly, not look like a tenant with no guardrails to enforce.
  const guardrails = policyId
    ? ([await getGuardrailOrThrow(tenantId, policyId)].filter(Boolean) as PaygGuardrail[])
    : await listGuardrailsOrThrow(tenantId)

  const enabled = guardrails.filter((g) => g.enabled)

  const evaluations: GuardrailEvaluation[] = []
  for (const guardrail of enabled) {
    // Sequential on purpose: each evaluation issues a Cost Management query,
    // and that API is governed by a shared tenant QPU budget that parallel
    // fan-out would burn through immediately.
    evaluations.push(await evaluateGuardrail(guardrail, options))
  }

  return {
    evaluatedAt: now.toISOString(),
    dryRun,
    trigger,
    evaluated: evaluations.length,
    breached: evaluations.filter((e) => e.breached).length,
    unlinked: evaluations.reduce(
      (sum, e) => sum + e.outcomes.filter((o) => o.unlinked).length,
      0
    ),
    evaluations,
  }
}
