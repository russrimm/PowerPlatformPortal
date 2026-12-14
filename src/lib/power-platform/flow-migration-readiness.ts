/**
 * Flow migration readiness: pure analysis, no I/O.
 *
 * Given facts collected read-only about one cloud flow in a source environment
 * and about the target environment, decide whether the supported chain (make the
 * flow solution-aware, export the solution, import it into the target) could
 * move it, and list what a person would still have to do.
 *
 * The rules this module encodes:
 *
 * - A signal that could not be read is `unknown`, never a pass. The admin flow
 *   API returns connection references and a definition summary but not the flow
 *   definition, so anything that needs the definition is reported as unavailable.
 * - Connections never travel with a solution. Every flow that uses a connector
 *   therefore needs at least one manual step, so `ready` is reserved for flows
 *   that need none.
 * - Desktop flows, business process flows, and flows that live in a managed
 *   solution are out of scope for this migration path. They are shown as such,
 *   not as failures.
 * - Data policy verdicts for the target come from the existing DLP impact logic.
 *   Only tenant-level policies and advanced connector policies are evaluated.
 */

import {
  CLASSIFICATION_LABEL,
  classifyConnectorKind,
  connectorKey,
  evaluateAcp,
  evaluateClassicDlp,
  evaluateGranularDlp,
  isEnvironmentInScope,
  resolveConnector,
  type AcpContext,
  type ConnectorKind,
  type GranularRules,
  type NormalizedPolicy,
  type ResourceConnector,
} from './dlp-impact'

export type FlowKind = 'cloud' | 'desktop' | 'businessProcess' | 'other'
export type ReadinessStatus = 'ready' | 'ready-with-manual-steps' | 'blocked' | 'unknown' | 'out-of-scope'
export type ConnectorTier = 'Standard' | 'Premium' | 'Unknown'
export type TriDecision = 'yes' | 'no' | 'unknown'
export type DetailFailure = 'throttled' | 'denied' | 'unavailable' | 'skipped'
export type ReasonSeverity = 'blocker' | 'unknown' | 'manual' | 'info' | 'scope'

export const READINESS_STATUS_LABEL: Record<ReadinessStatus, string> = {
  ready: 'Ready',
  'ready-with-manual-steps': 'Ready with manual steps',
  blocked: 'Blocked',
  unknown: 'Unknown',
  'out-of-scope': 'Out of scope',
}

/** Order used for sorting: the rows that need attention first. */
export const READINESS_STATUS_RANK: Record<ReadinessStatus, number> = {
  blocked: 0,
  unknown: 1,
  'ready-with-manual-steps': 2,
  ready: 3,
  'out-of-scope': 4,
}

export interface FlowConnectorFact {
  id: string
  displayName?: string
  tier: ConnectorTier
}

export interface FlowSolutionFact {
  uniqueName: string
  displayName: string
  isManaged: boolean
}

export interface FlowTriggerFact {
  category: 'manual' | 'scheduled' | 'automated' | 'http' | 'powerapps' | 'agent' | 'other' | 'unknown'
  label: string
}

/** Facts about one flow, collected read-only. `null` always means "could not be read". */
export interface FlowFacts {
  id: string
  displayName: string
  kind: FlowKind
  state: string | null
  suspensionReason: string | null
  owner: string | null
  lastModified: string | null
  /** True for a flow that lives in a managed solution. */
  isManaged: boolean | null
  /** True when the flow is already in a solution; false when it is a "My flows" flow. */
  solutionAware: boolean | null
  solutions: FlowSolutionFact[] | null
  detailFailure: DetailFailure | null
  connectors: FlowConnectorFact[] | null
  triggers: FlowTriggerFact[] | null
  childFlows: { state: 'detected' | 'none-detected' | 'unknown'; count: number }
}

export interface SourceFacts {
  hasDataverse: boolean
}

export interface TargetDlpPolicyContext {
  policy: NormalizedPolicy
  granular: GranularRules
}

export interface TargetDlpContext {
  state: 'complete' | 'partial' | 'unavailable'
  /** Fixed, safe sentence explaining what could not be read. */
  note: string | null
  policies: TargetDlpPolicyContext[]
  acp: AcpContext | null
  certifiedKeys: Set<string>
}

export interface TargetFacts {
  environmentId: string
  hasDataverse: boolean
  dlp: TargetDlpContext
}

export type ConnectorDlpState = 'allowed' | 'blocked' | 'unknown'

export interface AnalyzedConnector {
  key: string
  displayName: string
  tier: ConnectorTier
  kind: ConnectorKind
  dlp: ConnectorDlpState
  dlpDetail: string
}

export interface ReadinessReason {
  code: string
  severity: ReasonSeverity
  message: string
}

export interface DlpVerdict {
  state: 'pass' | 'violation' | 'unknown' | 'not-applicable'
  reasons: string[]
}

export interface FlowReadiness {
  id: string
  displayName: string
  status: ReadinessStatus
  kind: FlowKind
  state: string | null
  suspensionReason: string | null
  owner: string | null
  lastModified: string | null
  solutionAware: TriDecision
  managed: TriDecision
  solutions: FlowSolutionFact[] | null
  trigger: FlowTriggerFact | null
  triggerCount: number | null
  connectors: AnalyzedConnector[] | null
  premiumConnectorCount: number | null
  dlp: DlpVerdict
  childFlows: FlowFacts['childFlows']
  reasons: ReadinessReason[]
  manualSteps: string[]
}

const KIND_LABEL: Record<Exclude<FlowKind, 'cloud'>, string> = {
  desktop: 'Desktop flow',
  businessProcess: 'Business process flow',
  other: 'Not a cloud flow',
}

const DETAIL_FAILURE_TEXT: Record<DetailFailure, string> = {
  throttled: 'Power Automate throttled the request for this flow.',
  denied: 'Power Automate denied access to this flow.',
  unavailable: 'Power Automate did not return this flow.',
  skipped: 'Details were not requested because the environment has more flows than one request reads.',
}

function tierRank(tier: ConnectorTier): number {
  return tier === 'Premium' ? 2 : tier === 'Standard' ? 1 : 0
}

function toResourceConnector(connector: FlowConnectorFact): ResourceConnector {
  return { id: connector.id, displayName: connector.displayName }
}

function connectorLabel(connector: FlowConnectorFact): string {
  return connector.displayName ?? connectorKey(connector.id).replace(/^shared_/, '')
}

function describeClassification(
  classifications: Array<ReturnType<typeof resolveConnector>['classification']>
): string {
  const unique = [...new Set(classifications.map((value) => CLASSIFICATION_LABEL[value]))]
  return unique.length > 0 ? unique.join(' / ') : 'No policy applies'
}

/**
 * Evaluates a flow's connectors against the data policies in effect in the target.
 *
 * Existing flows are not exempt in the target (a migrated flow is a new resource),
 * so exemptions are deliberately not applied. A violation is definite even when
 * part of the policy state could not be read; a pass is only reported when
 * everything that could change the verdict was read.
 */
export function evaluateTargetDlp(
  connectors: FlowConnectorFact[],
  target: TargetFacts
): { verdict: DlpVerdict; connectors: Map<string, Pick<AnalyzedConnector, 'dlp' | 'dlpDetail'>> } {
  const perConnector = new Map<string, Pick<AnalyzedConnector, 'dlp' | 'dlpDetail'>>()
  const { dlp } = target
  const resourceConnectors = connectors.map(toResourceConnector)
  const reasons: string[] = []
  const unverified: string[] = []
  let violated = false

  const applicable = dlp.policies.filter(({ policy }) => isEnvironmentInScope(policy, target.environmentId))
  const acpAssigned = dlp.acp?.assigned === true
  const acpOnly = acpAssigned && dlp.acp?.enforcementMode === 'AcpOnly'

  const blockedKeys = new Set<string>()

  for (const { policy, granular } of applicable) {
    const verdicts = resourceConnectors.map((connector) => resolveConnector(policy, connector, dlp.certifiedKeys))
    if (!acpOnly) {
      const classic = evaluateClassicDlp(verdicts)
      if (classic.violated) {
        violated = true
        reasons.push(`${policy.displayName}: ${classic.reason}`)
        for (const verdict of verdicts) {
          if (verdict.classification === 'Blocked') blockedKeys.add(verdict.key)
        }
      }
      const granularVerdict = evaluateGranularDlp(verdicts, resourceConnectors, granular)
      if (granularVerdict.violated) {
        violated = true
        reasons.push(...granularVerdict.reasons.map((reason) => `${policy.displayName}: ${reason}`))
      }
      // Endpoint rules need the flow definition, which the admin API does not return.
      for (const verdict of verdicts) {
        if (granular.endpoints.get(verdict.key)?.length) {
          unverified.push(`${policy.displayName} has endpoint rules for ${verdict.displayName}; the flow's endpoints are not readable.`)
        }
      }
    }
  }

  if (acpAssigned) {
    const verdicts = resourceConnectors.map((connector) => {
      const resolved = resolveConnector(
        applicable[0]?.policy ?? emptyPolicy(),
        connector,
        dlp.certifiedKeys
      )
      return { ...resolved, kind: classifyConnectorKind(connector, dlp.certifiedKeys) }
    })
    const acp = evaluateAcp(verdicts, dlp.acp)
    if (acp.violated) {
      violated = true
      reasons.push(`Advanced connector policy: ${acp.reason}`)
      for (const verdict of verdicts) {
        const allowed = dlp.acp?.allowedConnectors.some((entry) => connectorKey(entry.connectorId) === verdict.key)
        if (!allowed && verdict.kind !== 'custom' && verdict.kind !== 'http' && verdict.kind !== 'virtual') {
          blockedKeys.add(verdict.key)
        }
      }
    }
  }

  const coverageComplete = dlp.state === 'complete' && unverified.length === 0

  for (const connector of connectors) {
    const key = connectorKey(connector.id)
    const classifications = applicable.map(({ policy }) =>
      resolveConnector(policy, toResourceConnector(connector), dlp.certifiedKeys).classification
    )
    if (blockedKeys.has(key)) {
      perConnector.set(key, { dlp: 'blocked', dlpDetail: describeClassification(classifications) })
    } else if (dlp.state === 'unavailable') {
      perConnector.set(key, { dlp: 'unknown', dlpDetail: 'Target data policies could not be read.' })
    } else {
      perConnector.set(key, {
        dlp: dlp.state === 'complete' ? 'allowed' : 'unknown',
        dlpDetail: describeClassification(classifications),
      })
    }
  }

  if (violated) return { verdict: { state: 'violation', reasons }, connectors: perConnector }
  if (!coverageComplete) {
    const why = dlp.note ?? 'Some data policy rules could not be evaluated.'
    return {
      verdict: { state: 'unknown', reasons: [why, ...new Set(unverified)] },
      connectors: perConnector,
    }
  }
  return { verdict: { state: 'pass', reasons: [] }, connectors: perConnector }
}

function emptyPolicy(): NormalizedPolicy {
  return {
    name: '',
    displayName: 'No policy',
    scope: 'AllEnvironments',
    scopedEnvironmentIds: [],
    defaultClassification: 'General',
    explicit: new Map(),
    displayNames: new Map(),
    counts: { General: 0, Confidential: 0, Blocked: 0 },
  }
}

function addManual(steps: string[], text: string) {
  if (!steps.includes(text)) steps.push(text)
}

function summarizeNames(names: string[], max = 4): string {
  const unique = [...new Set(names)]
  if (unique.length <= max) return unique.join(', ')
  return `${unique.slice(0, max).join(', ')} and ${unique.length - max} more`
}

function triStateFromBoolean(value: boolean | null): TriDecision {
  return value === null ? 'unknown' : value ? 'yes' : 'no'
}

export function analyzeFlow(facts: FlowFacts, source: SourceFacts, target: TargetFacts): FlowReadiness {
  const reasons: ReadinessReason[] = []
  const manualSteps: string[] = []

  const base = {
    id: facts.id,
    displayName: facts.displayName,
    kind: facts.kind,
    state: facts.state,
    suspensionReason: facts.suspensionReason,
    owner: facts.owner,
    lastModified: facts.lastModified,
    solutionAware: triStateFromBoolean(facts.solutionAware),
    managed: triStateFromBoolean(facts.isManaged),
    solutions: facts.solutions,
    childFlows: facts.childFlows,
  }

  const trigger = facts.triggers && facts.triggers.length > 0 ? facts.triggers[0] : null
  const triggerCount = facts.triggers ? facts.triggers.length : null

  // Out of scope is decided before anything else and is not a failure.
  if (facts.kind !== 'cloud') {
    reasons.push({
      code: 'out-of-scope-kind',
      severity: 'scope',
      message: `${KIND_LABEL[facts.kind]}s are not moved by this solution-based path.`,
    })
  }
  if (facts.isManaged === true) {
    reasons.push({
      code: 'out-of-scope-managed',
      severity: 'scope',
      message: 'This flow belongs to a managed solution. A managed solution cannot be exported again; install the solution in the target instead.',
    })
  }
  if (reasons.some((reason) => reason.severity === 'scope')) {
    return {
      ...base,
      status: 'out-of-scope',
      trigger,
      triggerCount,
      connectors: facts.connectors?.map((connector) => ({
        key: connectorKey(connector.id),
        displayName: connectorLabel(connector),
        tier: connector.tier,
        kind: classifyConnectorKind(toResourceConnector(connector), target.dlp.certifiedKeys),
        dlp: 'unknown' as const,
        dlpDetail: 'Not evaluated for out-of-scope flows.',
      })) ?? null,
      premiumConnectorCount: facts.connectors ? facts.connectors.filter((c) => c.tier === 'Premium').length : null,
      dlp: { state: 'not-applicable', reasons: [] },
      reasons,
      manualSteps,
    }
  }

  // Blockers: facts that stop the chain regardless of operator effort.
  if (!target.hasDataverse) {
    reasons.push({
      code: 'target-no-dataverse',
      severity: 'blocker',
      message: 'The target environment has no Dataverse database, so a solution cannot be imported there.',
    })
  }
  if (facts.solutionAware === false && !source.hasDataverse) {
    reasons.push({
      code: 'source-no-dataverse',
      severity: 'blocker',
      message: 'The source environment has no Dataverse database, so this flow cannot be moved into a solution.',
    })
  }

  // Solution awareness.
  if (facts.solutionAware === null) {
    reasons.push({
      code: 'solution-awareness-unknown',
      severity: 'unknown',
      message: 'Could not tell whether this flow is already in a solution.',
    })
  } else if (facts.solutionAware === false) {
    reasons.push({
      code: 'not-solution-aware',
      severity: 'info',
      message: 'This flow is not in a solution. Moving it into one is automated but one-way for the source flow.',
    })
  } else if (facts.solutions === null) {
    reasons.push({
      code: 'solution-names-unavailable',
      severity: 'info',
      message: 'The containing solution could not be read, so it is not listed.',
    })
  }

  // Connectors, tiers, and the target data policy verdict.
  let analyzedConnectors: AnalyzedConnector[] | null = null
  let dlpVerdict: DlpVerdict = { state: 'unknown', reasons: [] }
  if (facts.connectors === null) {
    const why = facts.detailFailure ? DETAIL_FAILURE_TEXT[facts.detailFailure] : 'Power Automate did not return connection details.'
    reasons.push({
      code: 'connectors-unknown',
      severity: 'unknown',
      message: `Connection details are unavailable. ${why}`,
    })
    dlpVerdict = { state: 'unknown', reasons: ['Connectors are unknown, so the target data policy could not be evaluated.'] }
  } else {
    const evaluation = evaluateTargetDlp(facts.connectors, target)
    dlpVerdict = evaluation.verdict
    analyzedConnectors = facts.connectors.map((connector) => {
      const key = connectorKey(connector.id)
      const resourceConnector = toResourceConnector(connector)
      const result = evaluation.connectors.get(key)
      return {
        key,
        displayName: connectorLabel(connector),
        tier: connector.tier,
        kind: classifyConnectorKind(resourceConnector, target.dlp.certifiedKeys),
        dlp: result?.dlp ?? 'unknown',
        dlpDetail: result?.dlpDetail ?? '',
      }
    })

    if (dlpVerdict.state === 'violation') {
      reasons.push({
        code: 'dlp-violation',
        severity: 'blocker',
        message: `A data policy in the target would block this flow: ${dlpVerdict.reasons.join(' | ')}`,
      })
    } else if (dlpVerdict.state === 'unknown' && facts.connectors.length > 0) {
      reasons.push({
        code: 'dlp-unknown',
        severity: 'unknown',
        message: `The target data policy verdict is unknown. ${dlpVerdict.reasons.join(' ')}`.trim(),
      })
    }

    if (facts.connectors.length > 0) {
      const names = facts.connectors.map(connectorLabel)
      addManual(manualSteps, `Create and authorize a connection in the target for: ${summarizeNames(names)}.`)
      reasons.push({
        code: 'connections-do-not-travel',
        severity: 'manual',
        message: 'Connections are not exported. Each connector needs a connection in the target.',
      })
    }

    const premium = facts.connectors.filter((connector) => connector.tier === 'Premium')
    if (premium.length > 0) {
      const names = premium.map(connectorLabel)
      addManual(manualSteps, `Confirm the importing identity has a license for premium connectors: ${summarizeNames(names)}.`)
      reasons.push({
        code: 'premium-connectors',
        severity: 'manual',
        message: `Uses premium connectors: ${summarizeNames(names)}.`,
      })
    }
    const unknownTier = facts.connectors.filter((connector) => connector.tier === 'Unknown')
    if (unknownTier.length > 0) {
      reasons.push({
        code: 'tier-unknown',
        severity: 'info',
        message: `The connector tier was not reported for: ${summarizeNames(unknownTier.map(connectorLabel))}.`,
      })
    }

    const custom = (analyzedConnectors ?? []).filter((connector) => connector.kind === 'custom')
    if (custom.length > 0) {
      const names = custom.map((connector) => connector.displayName)
      addManual(manualSteps, `Make sure the custom connector exists in the target (include it in the solution): ${summarizeNames(names)}.`)
      reasons.push({
        code: 'custom-connectors',
        severity: 'manual',
        message: `Uses custom connectors: ${summarizeNames(names)}.`,
      })
    }
  }

  // Trigger and child flows come from the definition summary.
  if (!trigger) {
    reasons.push({
      code: 'trigger-unknown',
      severity: 'unknown',
      message: 'The trigger type was not reported, so a changed HTTP trigger URL cannot be ruled out.',
    })
  } else if (trigger.category === 'http') {
    addManual(manualSteps, 'Give callers the new HTTP request trigger URL after import.')
    reasons.push({
      code: 'http-trigger',
      severity: 'manual',
      message: 'The HTTP request trigger URL changes in the target.',
    })
  } else if (trigger.category === 'unknown') {
    reasons.push({
      code: 'trigger-unknown',
      severity: 'unknown',
      message: 'The trigger type was not reported, so a changed HTTP trigger URL cannot be ruled out.',
    })
  }

  if (facts.childFlows.state === 'detected') {
    addManual(manualSteps, 'Include every child flow in the same solution so the import has no missing dependency.')
    reasons.push({
      code: 'child-flows',
      severity: 'manual',
      message: `References ${facts.childFlows.count} other flow${facts.childFlows.count === 1 ? '' : 's'} (child flow).`,
    })
  } else if (facts.childFlows.state === 'unknown') {
    reasons.push({
      code: 'child-flows-unknown',
      severity: 'info',
      message: 'Child flow references could not be checked because the flow definition is not readable with admin access.',
    })
  }

  // State.
  if (facts.state === null) {
    reasons.push({ code: 'state-unknown', severity: 'info', message: 'The flow state was not reported.' })
  } else if (/suspend/i.test(facts.state)) {
    const cause = facts.suspensionReason ? ` Reported cause: ${facts.suspensionReason}.` : ''
    addManual(manualSteps, 'Fix the cause of the suspension, then turn the flow on after import.')
    reasons.push({
      code: 'suspended',
      severity: 'manual',
      message: `The flow is suspended and will not turn on until its cause is fixed.${cause}`,
    })
  } else if (/stopped|off/i.test(facts.state)) {
    reasons.push({
      code: 'flow-off',
      severity: 'info',
      message: 'The flow is off. It stays off after import until it is turned on.',
    })
  }

  const hasBlocker = reasons.some((reason) => reason.severity === 'blocker')
  const hasUnknown = reasons.some((reason) => reason.severity === 'unknown')
  const status: ReadinessStatus = hasBlocker
    ? 'blocked'
    : hasUnknown
      ? 'unknown'
      : manualSteps.length > 0
        ? 'ready-with-manual-steps'
        : 'ready'

  if (status === 'ready-with-manual-steps' || status === 'unknown' || status === 'blocked') {
    addManual(manualSteps, 'Re-share the flow after import; co-owners and run-only users are not carried.')
  }

  return {
    ...base,
    status,
    trigger,
    triggerCount,
    connectors: analyzedConnectors,
    premiumConnectorCount: facts.connectors ? facts.connectors.filter((c) => c.tier === 'Premium').length : null,
    dlp: dlpVerdict,
    reasons,
    manualSteps,
  }
}

export interface ReadinessSummary {
  total: number
  ready: number
  readyWithManualSteps: number
  blocked: number
  unknown: number
  outOfScope: number
}

export function summarizeReadiness(flows: readonly Pick<FlowReadiness, 'status'>[]): ReadinessSummary {
  const summary: ReadinessSummary = {
    total: flows.length,
    ready: 0,
    readyWithManualSteps: 0,
    blocked: 0,
    unknown: 0,
    outOfScope: 0,
  }
  for (const flow of flows) {
    if (flow.status === 'ready') summary.ready += 1
    else if (flow.status === 'ready-with-manual-steps') summary.readyWithManualSteps += 1
    else if (flow.status === 'blocked') summary.blocked += 1
    else if (flow.status === 'unknown') summary.unknown += 1
    else summary.outOfScope += 1
  }
  return summary
}

/** Highest tier wins when one connector appears twice in a flow. */
export function mergeConnectorTier(current: ConnectorTier, next: ConnectorTier): ConnectorTier {
  return tierRank(next) > tierRank(current) ? next : current
}

export function normalizeTier(value: unknown): ConnectorTier {
  if (typeof value !== 'string') return 'Unknown'
  const lowered = value.trim().toLowerCase()
  if (lowered === 'premium') return 'Premium'
  if (lowered === 'standard') return 'Standard'
  return 'Unknown'
}


// ---------------------------------------------------------------------------
// Response composition
// ---------------------------------------------------------------------------

export interface ReadinessEnvironmentInfo {
  id: string
  displayName: string
  hasDataverse: boolean
  isDefault: boolean
}

export interface CollectionCoverage {
  list: { complete: boolean; count: number }
  nonSolutionList: { complete: boolean }
  detail: { requested: number; failed: number; throttled: number; skipped: number }
  solutions: 'complete' | 'partial' | 'unavailable' | 'not-applicable'
}

export interface FlowMigrationReadinessResponse {
  /** First 8 characters only; the full tenant ID is never returned. */
  tenantPrefix: string
  capturedAt: string
  source: ReadinessEnvironmentInfo
  target: ReadinessEnvironmentInfo
  summary: ReadinessSummary
  flows: FlowReadiness[]
  /** False when the flow list stopped at its cap, so more flows exist than are listed. */
  listComplete: boolean
  /** True when any list, detail, solution, or data policy read was incomplete. */
  partial: boolean
  /** Fixed, safe sentences. Never upstream text. */
  warnings: string[]
  dlp: { state: TargetDlpContext['state']; policyCount: number; advancedPolicyAssigned: boolean }
}

export function isDefaultEnvironmentId(id: string): boolean {
  return /^default-/i.test(id)
}

export function describeCoverageWarnings(coverage: CollectionCoverage, dlp: TargetDlpContext): string[] {
  const warnings: string[] = []
  if (!coverage.list.complete) {
    warnings.push(`Only the first ${coverage.list.count} flows were read. Other flows in the source environment are not shown.`)
  }
  if (!coverage.nonSolutionList.complete) {
    warnings.push('The list of flows outside solutions was incomplete, so solution status is unknown for some flows.')
  }
  if (coverage.detail.skipped > 0) {
    warnings.push(`Details were not requested for ${coverage.detail.skipped} flows because the environment has more flows than one request reads.`)
  }
  if (coverage.detail.throttled > 0) {
    warnings.push(`Power Automate throttled ${coverage.detail.throttled} detail requests. Those flows are marked Unknown; try again in a moment.`)
  }
  const otherFailures = coverage.detail.failed - coverage.detail.throttled - coverage.detail.skipped
  if (otherFailures > 0) {
    warnings.push(`Details could not be read for ${otherFailures} flows. Those flows are marked Unknown.`)
  }
  if (coverage.solutions === 'partial') {
    warnings.push('Solution membership was only partly read, so some containing solutions are not listed.')
  } else if (coverage.solutions === 'unavailable') {
    warnings.push('Solution membership could not be read from Dataverse, so containing solutions are not listed.')
  }
  if (dlp.state !== 'complete' && dlp.note) warnings.push(dlp.note)
  return warnings
}

export function composeReadinessResponse(input: {
  tenantPrefix: string
  now: Date
  source: ReadinessEnvironmentInfo
  target: ReadinessEnvironmentInfo
  flows: FlowFacts[]
  coverage: CollectionCoverage
  dlp: TargetDlpContext
}): FlowMigrationReadinessResponse {
  const { source, target, dlp } = input
  const targetFacts: TargetFacts = { environmentId: target.id, hasDataverse: target.hasDataverse, dlp }
  const flows = input.flows
    .map((facts) => analyzeFlow(facts, { hasDataverse: source.hasDataverse }, targetFacts))
    .sort(
      (left, right) =>
        READINESS_STATUS_RANK[left.status] - READINESS_STATUS_RANK[right.status] ||
        left.displayName.localeCompare(right.displayName, undefined, { sensitivity: 'base' })
    )
  const warnings = describeCoverageWarnings(input.coverage, dlp)
  return {
    tenantPrefix: input.tenantPrefix.slice(0, 8),
    capturedAt: input.now.toISOString(),
    source,
    target,
    summary: summarizeReadiness(flows),
    flows,
    listComplete: input.coverage.list.complete,
    partial: warnings.length > 0,
    warnings,
    dlp: {
      state: dlp.state,
      policyCount: dlp.policies.length,
      advancedPolicyAssigned: dlp.acp?.assigned === true,
    },
  }
}
