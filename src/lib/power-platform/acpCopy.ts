/**
 * Pure helpers for copying an advanced connector policy (ACP) from one
 * environment group to another.
 *
 * ACP is a rule-based policy carrying a `ConnectorManagement` rule set whose
 * `inputs.AllowedConnectorList` is a default-deny connector allowlist. Each
 * entry may restrict the connector's actions with `AllowedActionsMode:
 * "SomeAllowed"` plus an `AllowedActions` list.
 *
 * The copy mirrors Microsoft's documented procedure:
 * https://learn.microsoft.com/power-platform/admin/programmability-tutorial-manage-advanced-connector-policies
 * plus an explicit action sync, because a rule-set write does not reliably
 * carry each connector's action restrictions across. The service property
 * names mix casing, so every lookup here is case-insensitive.
 */

export const CONNECTOR_MANAGEMENT_RULE_SET_ID = 'ConnectorManagement'

export type AcpCopyScope = 'all' | 'connectors'

export interface RuleSet {
  id?: string
  version?: string
  inputs?: Record<string, unknown>
  [key: string]: unknown
}

export interface RuleBasedPolicy {
  id?: string
  name?: string
  ruleSets?: RuleSet[]
  [key: string]: unknown
}

export interface ConnectorActionMismatch {
  connector: string
  source: string
  target: string | null
}

export interface ConnectorDiff {
  /** Connectors the target allowlist gains. */
  added: string[]
  /** Connectors that leave the target allowlist and become blocked there. */
  removed: string[]
  /** Connectors on both allowlists whose allowed actions differ. */
  actionsChanged: string[]
}

export interface AcpCopyPlan {
  sourceGroupId: string
  targetGroupId: string
  scope: AcpCopyScope
  /** `create` makes a new policy for the target; `patch` updates its existing policy. */
  mode: 'create' | 'patch'
  source: {
    policyId: string
    policyName: string | null
    ruleSetIds: string[]
    hasConnectorManagement: boolean
    connectorCount: number
    restrictedActionConnectorCount: number
  }
  target: {
    policyId: string | null
    policyName: string | null
    ruleSetIds: string[]
    hasConnectorManagement: boolean
    connectorCount: number
    /**
     * Other environments or groups that share the target policy and would be
     * changed too. Null when the assignment lookup failed.
     */
    sharedScopeCount: number | null
  }
  ruleSetsToCopy: string[]
  /** Rule sets on the target policy that the copy replaces. */
  ruleSetsReplaced: string[]
  /** Rule sets on the target policy that the copy leaves untouched. */
  ruleSetsKept: string[]
  connectorDiff: ConnectorDiff | null
  newPolicyName: string | null
  blockedReason: string | null
  warnings: string[]
}

export type AcpCopyStepId = 'createPolicy' | 'assignPolicy' | 'copyRuleSets' | 'syncActions'
export type AcpCopyStepStatus = 'succeeded' | 'failed' | 'unknown' | 'skipped'

export interface AcpCopyStep {
  id: AcpCopyStepId
  status: AcpCopyStepStatus
  /** Upstream HTTP status for a rejected write. */
  upstreamStatus?: number
}

export interface AcpCopyResult {
  /**
   * `completed`: every write succeeded. `partial`: at least one write landed
   * and a later one failed. `failed`: nothing was changed. `unknown`: a write
   * may or may not have landed; inspect the target before trying again.
   */
  outcome: 'completed' | 'partial' | 'failed' | 'unknown'
  mode: AcpCopyPlan['mode']
  targetPolicyId: string | null
  ruleSetsCopied: string[]
  steps: AcpCopyStep[]
  actionsUpdated: string[]
  /** Source connectors absent from the target allowlist after the copy. */
  connectorsMissingInTarget: string[]
  verification: {
    status: 'matched' | 'mismatched' | 'unavailable' | 'skipped'
    mismatches: ConnectorActionMismatch[]
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** Returns the actual property name matching `name` case-insensitively. */
export function findKey(record: Record<string, unknown>, name: string): string | undefined {
  const lowered = name.toLowerCase()
  return Object.keys(record).find((key) => key.toLowerCase() === lowered)
}

function readProp(record: Record<string, unknown>, name: string): unknown {
  const key = findKey(record, name)
  return key === undefined ? undefined : record[key]
}

export function ruleSetIdsOf(policy: RuleBasedPolicy | null | undefined): string[] {
  return (policy?.ruleSets ?? [])
    .map((ruleSet) => ruleSet?.id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
}

export function getConnectorManagement(
  policy: RuleBasedPolicy | null | undefined
): RuleSet | undefined {
  const wanted = CONNECTOR_MANAGEMENT_RULE_SET_ID.toLowerCase()
  return (policy?.ruleSets ?? []).find(
    (ruleSet) => typeof ruleSet?.id === 'string' && ruleSet.id.toLowerCase() === wanted
  )
}

export function getAllowedConnectorList(ruleSet: RuleSet | null | undefined): Record<string, unknown>[] {
  const inputs = asRecord(ruleSet?.inputs)
  if (!inputs) return []
  const list = readProp(inputs, 'AllowedConnectorList')
  if (!Array.isArray(list)) return []
  return list.map(asRecord).filter((entry): entry is Record<string, unknown> => entry !== null)
}

/** `/providers/Microsoft.PowerApps/apis/shared_office365` → `shared_office365`. */
export function getConnectorKey(entry: Record<string, unknown>): string {
  const raw = readProp(entry, 'AllowedConnector')
  const value = typeof raw === 'string' ? raw : ''
  return (value.split('/').pop() ?? '').toLowerCase()
}

function getActionsMode(entry: Record<string, unknown>): string {
  const mode = readProp(entry, 'AllowedActionsMode')
  return typeof mode === 'string' && mode ? mode : 'AllAllowed'
}

function isSomeAllowed(mode: string): boolean {
  return mode.toLowerCase() === 'someallowed'
}

function getAllowedActions(entry: Record<string, unknown>): string[] {
  const actions = readProp(entry, 'AllowedActions')
  if (!Array.isArray(actions)) return []
  return actions.filter((action): action is string => typeof action === 'string' && action.length > 0)
}

/**
 * Stable, human-readable description of a connector's action restriction,
 * e.g. `AllAllowed` or `SomeAllowed: CreateRecord, GetItem`.
 */
export function describeActions(entry: Record<string, unknown>): string {
  const mode = getActionsMode(entry)
  if (!isSomeAllowed(mode)) return mode
  const actions = [...getAllowedActions(entry)].sort((a, b) => a.localeCompare(b))
  return `${mode}: ${actions.join(', ')}`
}

/** Action identifiers compare case-insensitively, matching the service behavior. */
function actionSignature(entry: Record<string, unknown>): string {
  return describeActions(entry).toLowerCase()
}

function indexByConnector(entries: Record<string, unknown>[]): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>()
  for (const entry of entries) {
    const key = getConnectorKey(entry)
    if (key && !map.has(key)) map.set(key, entry)
  }
  return map
}

export function countRestrictedActionConnectors(ruleSet: RuleSet | null | undefined): number {
  return getAllowedConnectorList(ruleSet).filter((entry) => isSomeAllowed(getActionsMode(entry))).length
}

export function diffConnectors(
  sourceCm: RuleSet | null | undefined,
  targetCm: RuleSet | null | undefined
): ConnectorDiff {
  const source = indexByConnector(getAllowedConnectorList(sourceCm))
  const target = indexByConnector(getAllowedConnectorList(targetCm))
  const added: string[] = []
  const actionsChanged: string[] = []
  for (const [key, entry] of source) {
    const existing = target.get(key)
    if (!existing) added.push(key)
    else if (actionSignature(entry) !== actionSignature(existing)) actionsChanged.push(key)
  }
  const removed = [...target.keys()].filter((key) => !source.has(key))
  const sort = (values: string[]) => values.sort((a, b) => a.localeCompare(b))
  return { added: sort(added), removed: sort(removed), actionsChanged: sort(actionsChanged) }
}

/**
 * Copies each source connector's action restriction onto the matching target
 * connector, mutating `targetCm` in place. Connectors missing from the target
 * are reported rather than added: the rule-set copy owns the allowlist itself.
 */
export function syncConnectorActions(
  sourceCm: RuleSet,
  targetCm: RuleSet
): { changed: string[]; missingInTarget: string[] } {
  const target = indexByConnector(getAllowedConnectorList(targetCm))
  const changed: string[] = []
  const missingInTarget: string[] = []

  for (const sourceEntry of getAllowedConnectorList(sourceCm)) {
    const key = getConnectorKey(sourceEntry)
    if (!key) continue
    const targetEntry = target.get(key)
    if (!targetEntry) {
      missingInTarget.push(key)
      continue
    }
    if (actionSignature(sourceEntry) === actionSignature(targetEntry)) continue

    const mode = getActionsMode(sourceEntry)
    targetEntry[findKey(targetEntry, 'AllowedActionsMode') ?? 'AllowedActionsMode'] = mode
    const actionsKey = findKey(targetEntry, 'AllowedActions')
    if (isSomeAllowed(mode)) {
      targetEntry[actionsKey ?? 'AllowedActions'] = [...getAllowedActions(sourceEntry)]
    } else if (actionsKey !== undefined) {
      delete targetEntry[actionsKey]
    }
    changed.push(key)
  }

  return { changed, missingInTarget }
}

export function findActionMismatches(
  sourceCm: RuleSet | null | undefined,
  targetCm: RuleSet | null | undefined
): ConnectorActionMismatch[] {
  const target = indexByConnector(getAllowedConnectorList(targetCm))
  const mismatches: ConnectorActionMismatch[] = []
  for (const sourceEntry of getAllowedConnectorList(sourceCm)) {
    const key = getConnectorKey(sourceEntry)
    if (!key) continue
    const targetEntry = target.get(key)
    if (!targetEntry || actionSignature(sourceEntry) !== actionSignature(targetEntry)) {
      mismatches.push({
        connector: key,
        source: describeActions(sourceEntry),
        target: targetEntry ? describeActions(targetEntry) : null,
      })
    }
  }
  return mismatches
}

/** The rule sets a copy sends, deep-cloned so callers can mutate them safely. */
export function selectRuleSetsToCopy(source: RuleBasedPolicy, scope: AcpCopyScope): RuleSet[] {
  const ruleSets =
    scope === 'all'
      ? (source.ruleSets ?? []).filter((ruleSet) => typeof ruleSet?.id === 'string' && ruleSet.id)
      : [getConnectorManagement(source)].filter((ruleSet): ruleSet is RuleSet => !!ruleSet)
  return structuredClone(ruleSets)
}

export function buildCopyPlan(input: {
  sourceGroupId: string
  targetGroupId: string
  scope: AcpCopyScope
  sourcePolicyId: string
  source: RuleBasedPolicy
  targetPolicyId: string | null
  target: RuleBasedPolicy | null
  targetSharedScopeCount: number | null
}): AcpCopyPlan {
  const { scope, source, target, targetPolicyId } = input
  const sourceCm = getConnectorManagement(source)
  const targetCm = target ? getConnectorManagement(target) : undefined
  const ruleSetsToCopy = ruleSetIdsOf({ ruleSets: selectRuleSetsToCopy(source, scope) })
  const targetRuleSetIds = ruleSetIdsOf(target)
  const copying = new Set(ruleSetsToCopy.map((id) => id.toLowerCase()))
  const mode: AcpCopyPlan['mode'] = targetPolicyId ? 'patch' : 'create'
  const warnings: string[] = []

  let blockedReason: string | null = null
  if (targetPolicyId && targetPolicyId.toLowerCase() === input.sourcePolicyId.toLowerCase()) {
    blockedReason = 'Both environment groups already use the same policy, so there is nothing to copy.'
  } else if (scope === 'connectors' && !sourceCm) {
    blockedReason = 'The source policy has no ConnectorManagement rule set to copy.'
  } else if (ruleSetsToCopy.length === 0) {
    blockedReason = 'The source policy has no rule sets to copy.'
  } else if (mode === 'patch' && !target?.name) {
    blockedReason = 'The target policy has no name, which the update request requires.'
  }

  if (mode === 'patch' && input.targetSharedScopeCount === null) {
    warnings.push(
      'Could not confirm whether the target policy is shared. If other environments or groups use it, they change too.'
    )
  } else if (mode === 'patch' && (input.targetSharedScopeCount ?? 0) > 0) {
    const count = input.targetSharedScopeCount ?? 0
    warnings.push(
      `The target policy is also assigned to ${count} other environment${count === 1 ? '' : 's'} or group${count === 1 ? '' : 's'}. They receive the same changes.`
    )
  }
  if (!sourceCm) {
    warnings.push('The source policy has no ConnectorManagement rule set, so no connector actions are copied.')
  }

  const connectorDiff = sourceCm && copying.has(CONNECTOR_MANAGEMENT_RULE_SET_ID.toLowerCase())
    ? diffConnectors(sourceCm, targetCm)
    : null
  if (connectorDiff && mode === 'patch' && connectorDiff.removed.length > 0) {
    warnings.push(
      `${connectorDiff.removed.length} connector${connectorDiff.removed.length === 1 ? ' leaves' : 's leave'} the target allowlist and will be blocked in the target group.`
    )
  }

  return {
    sourceGroupId: input.sourceGroupId,
    targetGroupId: input.targetGroupId,
    scope,
    mode,
    source: {
      policyId: input.sourcePolicyId,
      policyName: source.name ?? null,
      ruleSetIds: ruleSetIdsOf(source),
      hasConnectorManagement: !!sourceCm,
      connectorCount: getAllowedConnectorList(sourceCm).length,
      restrictedActionConnectorCount: countRestrictedActionConnectors(sourceCm),
    },
    target: {
      policyId: targetPolicyId,
      policyName: target?.name ?? null,
      ruleSetIds: targetRuleSetIds,
      hasConnectorManagement: !!targetCm,
      connectorCount: getAllowedConnectorList(targetCm).length,
      sharedScopeCount: mode === 'patch' ? input.targetSharedScopeCount : 0,
    },
    ruleSetsToCopy,
    ruleSetsReplaced: targetRuleSetIds.filter((id) => copying.has(id.toLowerCase())),
    ruleSetsKept: targetRuleSetIds.filter((id) => !copying.has(id.toLowerCase())),
    connectorDiff,
    newPolicyName: mode === 'create' ? `${source.name ?? 'Policy'} (copy)` : null,
    blockedReason,
    warnings,
  }
}
