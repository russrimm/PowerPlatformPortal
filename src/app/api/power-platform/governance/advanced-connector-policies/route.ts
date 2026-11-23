// GET /api/power-platform/governance/advanced-connector-policies
//
// Aggregates everything the tenant exposes about Advanced Connector Policies (ACP).
//
// ACP is modelled as a rule-based policy that carries a rule set with the ID
// `ConnectorManagement`. That rule set's `inputs.AllowedConnectorList` is the
// connector allowlist (default-deny: anything not listed is blocked).
//
// Upstream calls (Power Platform API, api-version 2024-10-01):
//   GET /governance/ruleBasedPolicies                                  — list policies
//   GET /governance/ruleBasedPolicies/{policyId}                       — rule sets + inputs
//   GET /governance/ruleBasedPolicies/assignments                      — every assignment
//   GET /environmentmanagement/environmentGroups (2022-03-01-preview)  — group display names
//
// https://learn.microsoft.com/en-us/power-platform/admin/programmability-tutorial-manage-advanced-connector-policies

import { NextResponse } from 'next/server'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { cache5min, scopeCacheKey } from '@/lib/cache'

import {
  fetchRuleBasedPoliciesJson,
  getPowerPlatformTokenForUser,
} from '../rule-based-policies/_shared'

export const runtime = 'nodejs'

const CONNECTOR_MANAGEMENT_RULE_SET_ID = 'connectormanagement'
const ENVIRONMENT_GROUPS_API_VERSION = '2022-03-01-preview'
const CONNECTOR_ID_REGEX = /^\/providers\/Microsoft\.PowerApps\/apis\/([^/]+)\/?$/i

interface RawRuleSet {
  id?: string
  version?: string
  inputs?: Record<string, unknown>
  [key: string]: unknown
}

interface RawPolicy {
  id?: string
  name?: string
  tenantId?: string
  lastModified?: string
  ruleSetCount?: number
  ruleSets?: RawRuleSet[]
  [key: string]: unknown
}

interface RawAssignment {
  policyId?: string
  policyName?: string
  id?: string
  resourceId?: string
  resourceType?: string
  behaviorType?: string
  assignmentType?: string
  environmentId?: string
  environmentGroupId?: string
  [key: string]: unknown
}

interface AllowedConnectorEntry {
  /** Full resource path, e.g. `/providers/Microsoft.PowerApps/apis/shared_office365`. */
  connectorId: string
  /** Last path segment, e.g. `shared_office365`. */
  connectorName: string
  actionsMode: string
  allowedActions: string[]
  connectionTypesMode: string
  allowedConnectionTypes: string[]
  /** Everything the service returned that this route does not model explicitly. */
  raw: Record<string, unknown>
}

interface AcpAssignment {
  policyId?: string
  scopeType: 'Environment' | 'EnvironmentGroup' | 'Tenant' | 'Unknown'
  scopeId?: string
  scopeName?: string
  behaviorType?: string
  raw: Record<string, unknown>
}

interface AcpPolicy {
  id?: string
  name?: string
  tenantId?: string
  lastModified?: string
  ruleSetCount: number
  /** True when the policy carries a `ConnectorManagement` rule set. */
  isAdvancedConnectorPolicy: boolean
  connectorManagement: {
    version?: string
    allowedConnectors: AllowedConnectorEntry[]
    /** Input keys other than AllowedConnectorList, surfaced verbatim. */
    additionalInputs: Record<string, unknown>
  } | null
  otherRuleSets: Array<{ id?: string; version?: string }>
  assignments: AcpAssignment[]
  detailError?: string
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (value && typeof value === 'object' && Array.isArray((value as { value?: unknown }).value)) {
    return (value as { value: unknown[] }).value
  }
  return []
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => {
      if (typeof item === 'string') return item
      if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>
        const candidate = record.id ?? record.name ?? record.value
        if (typeof candidate === 'string') return candidate
      }
      return null
    })
    .filter((item): item is string => !!item)
}

/** Case-insensitive property lookup — the service mixes PascalCase and camelCase. */
function pick(record: Record<string, unknown>, ...names: string[]): unknown {
  const lowered = new Map(Object.keys(record).map((key) => [key.toLowerCase(), key]))
  for (const name of names) {
    const actual = lowered.get(name.toLowerCase())
    if (actual !== undefined && record[actual] !== undefined) return record[actual]
  }
  return undefined
}

function normalizeAllowedConnector(entry: unknown): AllowedConnectorEntry | null {
  if (!entry || typeof entry !== 'object') return null
  const record = entry as Record<string, unknown>

  const connectorIdRaw = pick(record, 'AllowedConnector', 'connectorId', 'id')
  const connectorId = typeof connectorIdRaw === 'string' ? connectorIdRaw : ''
  if (!connectorId) return null

  const match = connectorId.match(CONNECTOR_ID_REGEX)
  const connectorName = match
    ? match[1]
    : connectorId.split('/').filter(Boolean).pop() ?? connectorId

  const actionsMode = pick(record, 'AllowedActionsMode')
  const connectionTypesMode = pick(record, 'AllowedConnectionTypesMode')

  return {
    connectorId,
    connectorName,
    actionsMode: typeof actionsMode === 'string' ? actionsMode : 'AllAllowed',
    allowedActions: asStringArray(pick(record, 'AllowedActions')),
    connectionTypesMode:
      typeof connectionTypesMode === 'string' ? connectionTypesMode : 'AllAllowed',
    allowedConnectionTypes: asStringArray(pick(record, 'AllowedConnectionTypes')),
    raw: record,
  }
}

function normalizeAssignment(
  assignment: RawAssignment,
  groupNames: Map<string, string>
): AcpAssignment {
  const record = assignment as Record<string, unknown>

  const explicitType = typeof assignment.resourceType === 'string' ? assignment.resourceType : ''
  const environmentId =
    assignment.environmentId ??
    (explicitType.toLowerCase() === 'environment' ? assignment.resourceId : undefined)
  const groupId =
    assignment.environmentGroupId ??
    (explicitType.toLowerCase() === 'environmentgroup' ? assignment.resourceId : undefined)

  let scopeType: AcpAssignment['scopeType'] = 'Unknown'
  let scopeId: string | undefined

  if (typeof groupId === 'string' && groupId) {
    scopeType = 'EnvironmentGroup'
    scopeId = groupId
  } else if (typeof environmentId === 'string' && environmentId) {
    scopeType = 'Environment'
    scopeId = environmentId
  } else if (explicitType.toLowerCase() === 'tenant') {
    scopeType = 'Tenant'
    scopeId = assignment.resourceId
  } else if (assignment.resourceId) {
    scopeId = assignment.resourceId
  }

  const nameFromPayload = pick(record, 'resourceName', 'displayName', 'environmentName', 'groupName')

  return {
    policyId: assignment.policyId ?? assignment.id,
    scopeType,
    scopeId,
    scopeName:
      (typeof nameFromPayload === 'string' ? nameFromPayload : undefined) ??
      (scopeId ? groupNames.get(scopeId.toLowerCase()) : undefined),
    behaviorType: assignment.behaviorType ?? assignment.assignmentType,
    raw: record,
  }
}

export async function buildAdvancedConnectorPolicies() {
  const token = await getPowerPlatformTokenForUser()
  const errors: string[] = []

  const [policiesResult, assignmentsResult, groupsResult] = await Promise.allSettled([
    fetchRuleBasedPoliciesJson<{ value?: RawPolicy[] }>({
      path: '/governance/ruleBasedPolicies',
      token,
    }),
    fetchRuleBasedPoliciesJson<{ value?: RawAssignment[] }>({
      path: '/governance/ruleBasedPolicies/assignments',
      query: new URLSearchParams({ includeRuleSetCounts: 'true' }),
      token,
    }),
    fetchRuleBasedPoliciesJson<{ value?: Array<Record<string, unknown>> }>({
      path: '/environmentmanagement/environmentGroups',
      apiVersion: ENVIRONMENT_GROUPS_API_VERSION,
      token,
    }),
  ])

  if (policiesResult.status === 'rejected') {
    throw policiesResult.reason instanceof Error
      ? policiesResult.reason
      : new Error(String(policiesResult.reason))
  }

  if (assignmentsResult.status === 'rejected') {
    errors.push(`Policy assignments unavailable: ${String(assignmentsResult.reason)}`)
  }
  if (groupsResult.status === 'rejected') {
    errors.push(`Environment group names unavailable: ${String(groupsResult.reason)}`)
  }

  const groupNames = new Map<string, string>()
  if (groupsResult.status === 'fulfilled') {
    for (const group of asArray(groupsResult.value) as Array<Record<string, unknown>>) {
      const id = typeof group.id === 'string' ? group.id : undefined
      const name =
        (typeof group.displayName === 'string' && group.displayName) ||
        (typeof group.name === 'string' && group.name) ||
        undefined
      if (id && name) groupNames.set(id.toLowerCase(), name)
    }
  }

  const rawAssignments =
    assignmentsResult.status === 'fulfilled'
      ? (asArray(assignmentsResult.value) as RawAssignment[])
      : []

  const assignmentsByPolicy = new Map<string, AcpAssignment[]>()
  for (const assignment of rawAssignments) {
    const normalized = normalizeAssignment(assignment, groupNames)
    const key = (normalized.policyId ?? '').toLowerCase()
    if (!key) continue
    const bucket = assignmentsByPolicy.get(key)
    if (bucket) bucket.push(normalized)
    else assignmentsByPolicy.set(key, [normalized])
  }

  const listedPolicies = asArray(policiesResult.value) as RawPolicy[]

  // The list response only carries counts, so fetch full detail (rule sets + inputs)
  // per policy. Bounded concurrency keeps us clear of Power Platform throttling.
  const details = new Map<string, { policy?: RawPolicy; error?: string }>()
  const CONCURRENCY = 5
  for (let index = 0; index < listedPolicies.length; index += CONCURRENCY) {
    const slice = listedPolicies.slice(index, index + CONCURRENCY)
    await Promise.all(
      slice.map(async (policy) => {
        if (!policy.id) return
        try {
          const detail = await fetchRuleBasedPoliciesJson<RawPolicy>({
            path: `/governance/ruleBasedPolicies/${encodeURIComponent(policy.id)}`,
            token,
          })
          details.set(policy.id, { policy: detail })
        } catch (error) {
          details.set(policy.id, { error: String(error) })
        }
      })
    )
  }

  const policies: AcpPolicy[] = listedPolicies.map((listed) => {
    const detail = listed.id ? details.get(listed.id) : undefined
    const merged: RawPolicy = { ...listed, ...(detail?.policy ?? {}) }
    const ruleSets = Array.isArray(merged.ruleSets) ? merged.ruleSets : []

    const connectorRuleSet = ruleSets.find(
      (ruleSet) => ruleSet.id?.toLowerCase() === CONNECTOR_MANAGEMENT_RULE_SET_ID
    )

    let connectorManagement: AcpPolicy['connectorManagement'] = null
    if (connectorRuleSet) {
      const inputs = (connectorRuleSet.inputs ?? {}) as Record<string, unknown>
      const allowedConnectors = asArray(pick(inputs, 'AllowedConnectorList'))
        .map(normalizeAllowedConnector)
        .filter((entry): entry is AllowedConnectorEntry => entry !== null)
        .sort((a, b) => a.connectorName.localeCompare(b.connectorName))

      const additionalInputs: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(inputs)) {
        if (key.toLowerCase() !== 'allowedconnectorlist') additionalInputs[key] = value
      }

      connectorManagement = {
        version: connectorRuleSet.version,
        allowedConnectors,
        additionalInputs,
      }
    }

    return {
      id: merged.id,
      name: merged.name,
      tenantId: merged.tenantId,
      lastModified: merged.lastModified,
      ruleSetCount:
        typeof merged.ruleSetCount === 'number' ? merged.ruleSetCount : ruleSets.length,
      isAdvancedConnectorPolicy: !!connectorRuleSet,
      connectorManagement,
      otherRuleSets: ruleSets
        .filter((ruleSet) => ruleSet.id?.toLowerCase() !== CONNECTOR_MANAGEMENT_RULE_SET_ID)
        .map((ruleSet) => ({ id: ruleSet.id, version: ruleSet.version })),
      assignments: listed.id ? assignmentsByPolicy.get(listed.id.toLowerCase()) ?? [] : [],
      ...(detail?.error ? { detailError: detail.error } : {}),
    }
  })

  const acpPolicies = policies.filter((policy) => policy.isAdvancedConnectorPolicy)

  const distinctConnectors = new Set<string>()
  let restrictedActionConnectors = 0
  let restrictedConnectionTypeConnectors = 0
  for (const policy of acpPolicies) {
    for (const connector of policy.connectorManagement?.allowedConnectors ?? []) {
      distinctConnectors.add(connector.connectorName.toLowerCase())
      if (connector.actionsMode.toLowerCase() === 'someallowed') restrictedActionConnectors += 1
      if (connector.connectionTypesMode.toLowerCase() === 'someallowed') {
        restrictedConnectionTypeConnectors += 1
      }
    }
  }

  const coveredEnvironments = new Set<string>()
  const coveredGroups = new Set<string>()
  for (const policy of acpPolicies) {
    for (const assignment of policy.assignments) {
      if (!assignment.scopeId) continue
      if (assignment.scopeType === 'Environment') coveredEnvironments.add(assignment.scopeId)
      if (assignment.scopeType === 'EnvironmentGroup') coveredGroups.add(assignment.scopeId)
    }
  }

  return {
    policies,
    summary: {
      totalPolicies: policies.length,
      acpPolicyCount: acpPolicies.length,
      unassignedAcpPolicyCount: acpPolicies.filter((policy) => policy.assignments.length === 0)
        .length,
      distinctAllowedConnectorCount: distinctConnectors.size,
      restrictedActionConnectorCount: restrictedActionConnectors,
      restrictedConnectionTypeConnectorCount: restrictedConnectionTypeConnectors,
      coveredEnvironmentCount: coveredEnvironments.size,
      coveredEnvironmentGroupCount: coveredGroups.size,
    },
    errors,
  }
}

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const data = await cache5min(scopeCacheKey('pp:advanced-connector-policies', session), buildAdvancedConnectorPolicies)
    return NextResponse.json(data)
  } catch (error) {
    console.error('[Advanced Connector Policies] Aggregation error:', error)
    return toClientError(error, {
      fallback: 'Failed to load advanced connector policies',
      status: 500,
    })
  }
}
