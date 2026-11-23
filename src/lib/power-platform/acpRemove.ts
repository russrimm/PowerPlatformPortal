/**
 * Shared types for removing an advanced connector policy (ACP) from one
 * environment, or from an environment group and every environment in it.
 *
 * Mirrors Step 7 of Microsoft's programmatic ACP tutorial: the
 * `ConnectorManagement` rule set is removed with
 * `PATCH /governance/ruleBasedPolicies/{policyId}/removeRule`, first on the
 * group's policy and then on each environment's own policy. Removing the rule
 * from a group policy does not clear the member environments, which keep their
 * last-applied ACP.
 * https://learn.microsoft.com/power-platform/admin/programmability-tutorial-manage-advanced-connector-policies
 */

export type AcpRemoveTarget =
  | { kind: 'environment'; environmentId: string }
  | { kind: 'group'; groupId: string }

export interface AcpRemoveScopeRef {
  scopeType: 'Environment' | 'EnvironmentGroup' | 'Tenant' | 'Unknown'
  scopeId: string | null
}

export interface AcpRemovePolicyPlan {
  policyId: string
  policyName: string | null
  connectorCount: number
  /** Requested environments that reach this policy through their own assignment. */
  environmentIds: string[]
  /** True when this is the requested group's policy. */
  isGroupPolicy: boolean
  /**
   * Scopes outside this request that share the policy and lose ACP enforcement
   * too. Null when the assignment lookup failed, so the blast radius is unknown.
   */
  otherScopes: AcpRemoveScopeRef[] | null
}

export interface AcpRemoveEnvironmentPlan {
  environmentId: string
  displayName: string | null
  /** ACP policies assigned to this environment. Empty when it has none to remove. */
  policyIds: string[]
}

export interface AcpRemovePlan {
  target: AcpRemoveTarget
  environments: AcpRemoveEnvironmentPlan[]
  /** Policies carrying a `ConnectorManagement` rule set, group policy first. */
  policies: AcpRemovePolicyPlan[]
  /** Policies assigned to the requested scopes that have no ACP rule set. */
  policiesWithoutAcpCount: number
  /** True when any policy is shared beyond this request, or that is unknown. */
  affectsOtherScopes: boolean
  blockedReason: string | null
}

export type AcpRemoveItemStatus = 'removed' | 'failed' | 'unknown'

export interface AcpRemoveItemResult {
  policyId: string
  policyName: string | null
  status: AcpRemoveItemStatus
  /** Upstream HTTP status for a rejected or unconfirmed write. */
  upstreamStatus?: number
  /** Whether a re-read confirmed the rule set is gone; null when it could not be read. */
  verified: boolean | null
}

export interface AcpRemoveResult {
  /**
   * `completed`: every rule set was removed. `partial`: at least one was removed
   * and another failed or is unconfirmed. `failed`: nothing was changed.
   * `unknown`: a write may or may not have landed and none is confirmed.
   */
  outcome: 'completed' | 'partial' | 'failed' | 'unknown'
  items: AcpRemoveItemResult[]
}

export function summarizeRemoveOutcome(items: AcpRemoveItemResult[]): AcpRemoveResult['outcome'] {
  const removed = items.filter((item) => item.status === 'removed').length
  if (removed === items.length) return 'completed'
  if (removed > 0) return 'partial'
  return items.some((item) => item.status === 'unknown') ? 'unknown' : 'failed'
}

export function describeScope(scope: AcpRemoveScopeRef): string {
  const label =
    scope.scopeType === 'EnvironmentGroup'
      ? 'Environment group'
      : scope.scopeType === 'Unknown'
        ? 'Scope'
        : scope.scopeType
  return scope.scopeId ? `${label} ${scope.scopeId}` : label
}
