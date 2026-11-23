/**
 * Pay-as-you-go budget guardrails for Power Platform billing policies.
 *
 * A billing policy links one or more environments to an Azure subscription, and
 * every metered Copilot Studio / AI Builder call made in those environments is
 * charged there. Removing an environment from the policy stops that meter, so
 * "unlink on budget breach" is the only hard spend ceiling the platform offers.
 *
 * The reference design for this
 * (https://microsoft.github.io/mcscatblog/posts/managing-spend-pay-as-you-go/)
 * chains an Azure Budget alert -> Action Group -> Automation runbook ->
 * Power Automate solution. It also documents its own ceiling: Azure Cost
 * Management data carries an 8-24 hour lag, so a runaway agent is not caught
 * until well after the damage.
 *
 * Portal 360 already reads both control planes, so a guardrail here evaluates
 * two independent signals and trips on whichever breaches first:
 *
 * - `azureCost`      — authoritative billed currency, 8-24h lag.
 * - `copilotCredits` — near-real-time consumed Copilot Credits, no currency.
 *
 * The credits signal is what closes the blog's blind spot; the cost signal is
 * what finance reconciles against. Neither alone is sufficient.
 */

/** Which measured signal a threshold applies to. */
export type GuardrailSignal = 'azureCost' | 'copilotCredits'

/**
 * What to do when a threshold is breached.
 *
 * `alertOnly` still records an evaluation and emits an audit event, so a
 * guardrail can be run in observation mode before it is armed.
 */
export type GuardrailAction = 'unlink' | 'alertOnly'

/**
 * Per-environment cap. Optional — a guardrail with no environment caps behaves
 * exactly like the reference design (a policy-wide kill switch).
 *
 * A per-environment cap unlinks only the offending environment, which keeps the
 * rest of the policy billable. That matters when one runaway environment would
 * otherwise take down every other environment sharing the policy.
 */
export interface EnvironmentCap {
  environmentId: string
  /** Display name captured at configuration time, for audit and UI only. */
  environmentName?: string
  /** Billed currency cap for this environment. Omit to skip the cost signal. */
  maxAzureCost?: number
  /** Consumed Copilot Credits cap for this environment. Omit to skip. */
  maxCopilotCredits?: number
}

/** Stored guardrail configuration for a single billing policy. */
export interface PaygGuardrail {
  /** Billing policy GUID. One guardrail per policy. */
  policyId: string
  policyName?: string
  tenantId: string

  /** Azure subscription the policy bills to, resolved from `billingInstrument`. */
  subscriptionId?: string
  /** Resource group the policy bills to, resolved from `billingInstrument`. */
  resourceGroup?: string

  /** Master switch. A disabled guardrail is never evaluated. */
  enabled: boolean

  /**
   * Policy-wide budget in the policy's billing currency. When month-to-date
   * Azure cost reaches `budgetAmount * (thresholdPercent / 100)` the guardrail
   * trips. Omit to disable the cost signal at policy level.
   */
  budgetAmount?: number
  /** ISO 4217 code, captured from the policy for display. */
  currency?: string

  /**
   * Policy-wide Copilot Credit budget. Trips on the same `thresholdPercent`.
   * Omit to disable the credit signal at policy level.
   */
  creditBudget?: number

  /**
   * Fraction of budget that trips the guardrail, 1-100. The reference design
   * uses 80 so there is headroom between "stop spending" and the hard budget.
   */
  thresholdPercent: number

  action: GuardrailAction

  /** Optional per-environment caps evaluated in addition to the policy budget. */
  environmentCaps?: EnvironmentCap[]

  createdAt: string
  updatedAt: string
  /** UPN of the admin who last saved the configuration. */
  updatedBy?: string
}

/** One signal's measured value against its configured limit. */
export interface SignalReading {
  signal: GuardrailSignal
  /** Measured month-to-date value, or null when the signal could not be read. */
  observed: number | null
  /** Configured budget for the signal, or null when the signal is not configured. */
  budget: number | null
  /** `budget * thresholdPercent / 100`, or null when not configured. */
  threshold: number | null
  breached: boolean
  /** Why the signal is null, when it is. Never carries upstream error text. */
  unavailableReason?: string
}

/** Outcome of enforcing against a single environment. */
export interface EnvironmentOutcome {
  environmentId: string
  environmentName?: string
  /** `policyBudget` when the policy-wide budget tripped, otherwise the cap signal. */
  trippedBy: 'policyBudget' | GuardrailSignal
  unlinked: boolean
  /** Generic failure reason. Upstream error text is logged, never returned. */
  error?: string
}

/** What one configured environment cap could actually be checked against. */
export interface EnvironmentCapReading {
  environmentId: string
  environmentName?: string
  /** Whether the environment was linked to the policy at evaluation time. */
  linked: boolean
  creditObserved: number | null
  costObserved: number | null
  /** False when the cap sets a credit limit but no current credit report exists. */
  creditAvailable: boolean
  /** False when the cap sets a cost limit but Azure cost could not be read. */
  costAvailable: boolean
  breached: boolean
}

/** A single evaluation of one guardrail, persisted for history and audit. */
export interface GuardrailEvaluation {
  id: string
  tenantId: string
  policyId: string
  policyName?: string
  evaluatedAt: string
  /** ISO date the month-to-date window started. */
  periodStart: string

  /** True when the caller asked for a preview and no unlink was performed. */
  dryRun: boolean
  /** How the evaluation was triggered. */
  trigger: 'manual' | 'scheduled'
  /** UPN for `manual`; absent for `scheduled`, which has no signed-in user. */
  triggeredBy?: string

  policySignals: SignalReading[]
  breached: boolean
  action: GuardrailAction

  /** Environments the guardrail acted on, or would have acted on in a dry run. */
  outcomes: EnvironmentOutcome[]

  /** Per-environment cap readings. Absent on evaluations stored before caps were reported. */
  capReadings?: EnvironmentCapReading[]

  /** Set when the evaluation itself failed rather than any single environment. */
  error?: string
}

/** Aggregate returned by the evaluate endpoint. */
export interface GuardrailEvaluationRun {
  evaluatedAt: string
  dryRun: boolean
  trigger: 'manual' | 'scheduled'
  evaluated: number
  breached: number
  unlinked: number
  evaluations: GuardrailEvaluation[]
}

/**
 * Tenant-wide install state for the guardrails add-on.
 *
 * This is deliberately separate from `PaygGuardrail.enabled`. `installed` is
 * the master switch for the *capability* — no guardrail can be created,
 * evaluated, or enforced while it is `false`, and the scheduled sweep is a
 * no-op for a tenant that never opted in. `enabled` is the fine-grained,
 * per-policy arm once the add-on is installed. Uninstalling stops every
 * guardrail from being enforced immediately without discarding their
 * configuration, so reinstalling restores prior state instead of forcing
 * admins to reconfigure from scratch.
 */
export interface PaygGuardrailsAddonState {
  tenantId: string
  installed: boolean
  installedAt?: string
  /** UPN of the admin who installed the add-on. */
  installedBy?: string
  uninstalledAt?: string
  /** UPN of the admin who uninstalled the add-on. */
  uninstalledBy?: string
}

/**
 * Pull the Azure subscription and resource group out of a billing policy's
 * `billingInstrument.id`, which is an ARM resource ID of the shape
 * `/subscriptions/{sub}/resourceGroups/{rg}`.
 */
export function parseBillingInstrument(
  instrumentId: string | null | undefined
): { subscriptionId?: string; resourceGroup?: string } {
  if (!instrumentId) return {}
  const subscriptionId = /\/subscriptions\/([^/]+)/i.exec(instrumentId)?.[1]
  const resourceGroup = /\/resourceGroups\/([^/]+)/i.exec(instrumentId)?.[1]
  return { subscriptionId, resourceGroup }
}
