/**
 * Client helpers for removing a rule-based policy (ACP) assignment.
 *
 * The Power Platform API exposes exactly one live route for mutating an
 * assignment, and it is not the one the reference documents:
 *
 *   DELETE /governance/ruleBasedPolicies/{policyId}/environmentGroups/{scopeId}/assignments
 *
 * Despite the `environmentGroups` segment it is a generic scope route — it
 * removes environment-scoped assignments as well, and the service's own
 * conflict message describes any scope id as an "environment group". The
 * documented `/environments/{environmentId}/assignments` sub-resource returns
 * `RouteNotFound` for every verb on every supported api-version
 * (2021-10-01-preview, 2022-03-01-preview, 2024-10-01, 2026-05-01-preview),
 * which is why both scopes are routed through the same proxy path here.
 *
 * Tenant-scoped assignments have no removal path at all.
 */

import type { AcpAssignment } from './types'

const BASE = '/api/power-platform/governance/rule-based-policies'

export function canRemoveAssignment(assignment: AcpAssignment): boolean {
  return (
    !!assignment.scopeId &&
    (assignment.scopeType === 'Environment' || assignment.scopeType === 'EnvironmentGroup')
  )
}

/**
 * Why an assignment has no remove control, phrased as guidance. Returns null
 * when the assignment can be removed.
 */
export function getRemovalBlockedReason(assignment: AcpAssignment): string | null {
  if (canRemoveAssignment(assignment)) return null

  if (assignment.scopeType === 'Tenant') {
    return 'Power Platform exposes no API to remove a tenant-scoped assignment. Remove the rule set from this policy instead.'
  }
  return 'This assignment scope cannot be removed through the Power Platform API.'
}

/**
 * Extra caution shown before confirming a removal, or null when the removal is
 * reversible. Re-assigning uses a create operation that validates the scope id
 * as a real environment group, so an environment-scoped assignment cannot be
 * put back through the API once it is removed.
 */
export function getRemovalWarning(assignment: AcpAssignment): string | null {
  if (assignment.scopeType !== 'Environment') return null
  return 'This cannot be undone through the API — re-assigning a policy only accepts environment groups, so the environment would have to be re-assigned from the Power Platform admin center.'
}

export function getAssignmentApiPath(policyId: string, assignment: AcpAssignment): string | null {
  if (!policyId || !canRemoveAssignment(assignment)) return null

  // Both scopes intentionally use the environment-groups proxy: it is the only
  // assignment route the service actually implements.
  return `${BASE}/${encodeURIComponent(policyId)}/environment-groups/${encodeURIComponent(assignment.scopeId!)}/assignments`
}

/** Throws with the upstream Power Platform message when the removal is rejected. */
export async function removeAcpAssignment(
  policyId: string,
  assignment: AcpAssignment
): Promise<void> {
  const path = getAssignmentApiPath(policyId, assignment)
  if (!path) {
    throw new Error(
      getRemovalBlockedReason(assignment) ??
        'This assignment scope cannot be removed through the Power Platform API.'
    )
  }

  const res = await fetch(path, { method: 'DELETE' })
  if (res.ok) return

  const body = await res.json().catch(() => ({}) as Record<string, unknown>)
  const details = (body as { details?: { error?: { message?: string } } }).details
  const upstreamMessage = details?.error?.message
  const fallback = (body as { error?: string }).error ?? `Remove failed (${res.status})`
  throw new Error(upstreamMessage ?? fallback)
}
