/**
 * Client-side normalizers for raw Power Platform rule-based policy payloads.
 *
 * The aggregated `/api/power-platform/governance/advanced-connector-policies`
 * route already returns normalized data. These helpers exist so pages that talk
 * to the raw proxy routes (policy detail, per-environment assignments) can reuse
 * the same ACP components.
 */

import type { AcpAssignment, AllowedConnectorEntry } from './types'

const CONNECTOR_ID_REGEX = /^\/providers\/Microsoft\.PowerApps\/apis\/([^/]+)\/?$/i

export const CONNECTOR_MANAGEMENT_RULE_SET_ID = 'connectormanagement'

export function isConnectorManagementRuleSet(ruleSetId?: string): boolean {
  return (ruleSetId ?? '').toLowerCase() === CONNECTOR_MANAGEMENT_RULE_SET_ID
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

export function normalizeAllowedConnector(entry: unknown): AllowedConnectorEntry | null {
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
    connectionTypesMode: typeof connectionTypesMode === 'string' ? connectionTypesMode : 'AllAllowed',
    allowedConnectionTypes: asStringArray(pick(record, 'AllowedConnectionTypes')),
    raw: record,
  }
}

/** Extract and sort `inputs.AllowedConnectorList` from a `ConnectorManagement` rule set. */
export function normalizeAllowedConnectorList(inputs: unknown): AllowedConnectorEntry[] {
  if (!inputs || typeof inputs !== 'object') return []
  const list = pick(inputs as Record<string, unknown>, 'AllowedConnectorList')
  if (!Array.isArray(list)) return []
  return list
    .map(normalizeAllowedConnector)
    .filter((entry): entry is AllowedConnectorEntry => entry !== null)
    .sort((a, b) => a.connectorName.localeCompare(b.connectorName))
}

export function normalizeAssignment(assignment: unknown): AcpAssignment | null {
  if (!assignment || typeof assignment !== 'object') return null
  const record = assignment as Record<string, unknown>

  const resourceType = typeof record.resourceType === 'string' ? record.resourceType : ''
  const resourceId = typeof record.resourceId === 'string' ? record.resourceId : undefined
  const environmentId =
    (typeof record.environmentId === 'string' ? record.environmentId : undefined) ??
    (resourceType.toLowerCase() === 'environment' ? resourceId : undefined)
  const groupId =
    (typeof record.environmentGroupId === 'string' ? record.environmentGroupId : undefined) ??
    (resourceType.toLowerCase() === 'environmentgroup' ? resourceId : undefined)

  let scopeType: AcpAssignment['scopeType'] = 'Unknown'
  let scopeId: string | undefined

  if (groupId) {
    scopeType = 'EnvironmentGroup'
    scopeId = groupId
  } else if (environmentId) {
    scopeType = 'Environment'
    scopeId = environmentId
  } else if (resourceType.toLowerCase() === 'tenant') {
    scopeType = 'Tenant'
    scopeId = resourceId
  } else if (resourceId) {
    scopeId = resourceId
  }

  const scopeName = pick(record, 'resourceName', 'displayName', 'environmentName', 'groupName')
  const behaviorType = pick(record, 'behaviorType', 'assignmentType')
  const policyId = pick(record, 'policyId', 'id')

  return {
    policyId: typeof policyId === 'string' ? policyId : undefined,
    scopeType,
    scopeId,
    scopeName: typeof scopeName === 'string' ? scopeName : undefined,
    behaviorType: typeof behaviorType === 'string' ? behaviorType : undefined,
    raw: record,
  }
}

export function normalizeAssignments(value: unknown): AcpAssignment[] {
  const list = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && Array.isArray((value as { value?: unknown }).value)
      ? (value as { value: unknown[] }).value
      : []
  return list
    .map(normalizeAssignment)
    .filter((assignment): assignment is AcpAssignment => assignment !== null)
}
