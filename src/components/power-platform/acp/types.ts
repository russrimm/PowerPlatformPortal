/**
 * Shared client types for Advanced Connector Policies (ACP).
 *
 * Mirrors the normalized payload returned by
 * `GET /api/power-platform/governance/advanced-connector-policies`.
 */

export interface AllowedConnectorEntry {
  /** Full resource path, e.g. `/providers/Microsoft.PowerApps/apis/shared_office365`. */
  connectorId: string
  /** Last path segment, e.g. `shared_office365`. */
  connectorName: string
  actionsMode: string
  allowedActions: string[]
  connectionTypesMode: string
  allowedConnectionTypes: string[]
  raw?: Record<string, unknown>
}

export interface AcpAssignment {
  policyId?: string
  scopeType: 'Environment' | 'EnvironmentGroup' | 'Tenant' | 'Unknown'
  scopeId?: string
  scopeName?: string
  behaviorType?: string
  raw?: Record<string, unknown>
}

export interface AcpConnectorManagement {
  version?: string
  allowedConnectors: AllowedConnectorEntry[]
  additionalInputs: Record<string, unknown>
}

export interface AcpPolicy {
  id?: string
  name?: string
  tenantId?: string
  lastModified?: string
  ruleSetCount: number
  isAdvancedConnectorPolicy: boolean
  connectorManagement: AcpConnectorManagement | null
  otherRuleSets: Array<{ id?: string; version?: string }>
  assignments: AcpAssignment[]
  detailError?: string
}

export interface AcpSummary {
  totalPolicies: number
  acpPolicyCount: number
  unassignedAcpPolicyCount: number
  distinctAllowedConnectorCount: number
  restrictedActionConnectorCount: number
  restrictedConnectionTypeConnectorCount: number
  coveredEnvironmentCount: number
  coveredEnvironmentGroupCount: number
}

export interface AcpResponse {
  policies: AcpPolicy[]
  summary: AcpSummary
  errors: string[]
}

/** `AllAllowed` permits every action/connection type; `SomeAllowed` restricts to a list. */
export function isRestrictedMode(mode?: string): boolean {
  return (mode ?? '').toLowerCase() === 'someallowed'
}

/** Derive the Microsoft Learn connector doc URL, e.g. `shared_office365` → .../connectors/office365/ */
export function getConnectorLearnUrl(connectorName?: string): string | null {
  if (!connectorName) return null
  const slug = connectorName.replace(/^shared_/i, '').toLowerCase()
  return slug ? `https://learn.microsoft.com/en-us/connectors/${slug}/` : null
}
