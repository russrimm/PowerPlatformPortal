// GET /api/power-platform/governance/environment-policies
//
// Per-environment governance matrix: for every Power Platform environment in the
// tenant, resolves which Advanced Connector Policy (ACP) is in effect and which
// Data Loss Prevention (DLP) policies apply.
//
// Upstream calls:
//   GET https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments (2021-04-01)
//   GET https://api.bap.microsoft.com/providers/PowerPlatform.Governance/v1/policies (DLP policies)
//   GET https://api.powerplatform.com/governance/ruleBasedPolicies + /assignments (2024-10-01) — reused from
//     the Advanced Connector Policies aggregation so both features stay consistent.
//
// ACP precedence follows the Power Platform admin model: a direct environment
// assignment wins over an environment-group assignment, which wins over a
// tenant-wide assignment. Each environment has at most one effective ACP.
//
// DLP applicability follows the policy's `environmentType`:
//   - 'OnlyEnvironments'  → applies only to the environments listed on the policy
//   - 'ExceptEnvironments'→ applies to every environment EXCEPT those listed
//   - anything else (including 'AllEnvironments' or unset) → applies tenant-wide

import { NextResponse } from 'next/server'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { cache5min, scopeCacheKey } from '@/lib/cache'
import { getBapTokenForUser } from '@/lib/graphClient'

import { buildAdvancedConnectorPolicies } from '../advanced-connector-policies/route'

export const runtime = 'nodejs'

const BAP_API_BASE = 'https://api.bap.microsoft.com'
const BAP_API_VERSION = '2021-04-01'

interface BapEnvironment {
  name?: string
  properties?: {
    displayName?: string
    environmentSku?: string
    parentEnvironmentGroup?: { id?: string }
    linkedEnvironmentMetadata?: { instanceUrl?: string }
    [key: string]: unknown
  }
  [key: string]: unknown
}

interface DlpPolicyEnvironmentRef {
  id?: string
  name?: string
}

interface DlpPolicy {
  policyDefinition?: {
    displayName?: string
    environmentType?: string
    environments?: DlpPolicyEnvironmentRef[]
  }
  name?: string
  displayName?: string
  environmentType?: string
  environments?: DlpPolicyEnvironmentRef[]
  [key: string]: unknown
}

interface EnvironmentPolicySummary {
  id: string
  displayName: string
  type?: string
  environmentGroupId?: string
  environmentGroupName?: string
  acp: {
    policyId?: string
    policyName?: string
    scopeType: 'Environment' | 'EnvironmentGroup' | 'Tenant'
    allowedConnectorCount: number
  } | null
  dlpPolicies: Array<{ id?: string; displayName?: string; environmentType?: string }>
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (value && typeof value === 'object' && Array.isArray((value as { value?: unknown }).value)) {
    return (value as { value: unknown[] }).value
  }
  return []
}

async function fetchEnvironments(): Promise<BapEnvironment[]> {
  const token = await getBapTokenForUser()
  const url = `${BAP_API_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=${BAP_API_VERSION}`
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`Environments fetch failed: ${response.status}${detail ? ` ${detail.substring(0, 300)}` : ''}`)
  }
  const payload = await response.json()
  return asArray(payload) as BapEnvironment[]
}

async function fetchDlpPolicies(): Promise<DlpPolicy[]> {
  const token = await getBapTokenForUser()
  const url = `${BAP_API_BASE}/providers/PowerPlatform.Governance/v1/policies?$top=100`
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`DLP policies fetch failed: ${response.status}${detail ? ` ${detail.substring(0, 300)}` : ''}`)
  }
  const payload = await response.json()
  return asArray(payload) as DlpPolicy[]
}

function dlpEnvironmentType(policy: DlpPolicy): string {
  return policy.policyDefinition?.environmentType ?? policy.environmentType ?? 'AllEnvironments'
}

function dlpEnvironmentIds(policy: DlpPolicy): Set<string> {
  const refs = policy.policyDefinition?.environments ?? policy.environments ?? []
  const ids = new Set<string>()
  for (const ref of refs) {
    const candidate = ref?.name ?? ref?.id
    if (typeof candidate === 'string' && candidate) ids.add(candidate.toLowerCase())
  }
  return ids
}

function dlpDisplayName(policy: DlpPolicy): string | undefined {
  return policy.policyDefinition?.displayName ?? policy.displayName
}

async function buildEnvironmentPolicies() {
  const errors: string[] = []

  const [environmentsResult, acpResult, dlpResult] = await Promise.allSettled([
    fetchEnvironments(),
    buildAdvancedConnectorPolicies(),
    fetchDlpPolicies(),
  ])

  if (environmentsResult.status === 'rejected') {
    throw environmentsResult.reason instanceof Error
      ? environmentsResult.reason
      : new Error(String(environmentsResult.reason))
  }
  const environments = environmentsResult.value

  if (acpResult.status === 'rejected') {
    errors.push(`Advanced connector policies unavailable: ${String(acpResult.reason)}`)
  }
  if (dlpResult.status === 'rejected') {
    errors.push(`DLP policies unavailable: ${String(dlpResult.reason)}`)
  }

  const acpPolicies = acpResult.status === 'fulfilled' ? acpResult.value.policies : []
  const acpErrors = acpResult.status === 'fulfilled' ? acpResult.value.errors : []
  errors.push(...acpErrors)

  const dlpPolicies = dlpResult.status === 'fulfilled' ? dlpResult.value : []

  // Index ACP assignments by scope so each environment can resolve its
  // effective policy with Environment > EnvironmentGroup > Tenant precedence.
  const directAcpByEnv = new Map<string, { policyId?: string; policyName?: string; count: number }>()
  const acpByGroup = new Map<string, { policyId?: string; policyName?: string; count: number }>()
  let tenantAcp: { policyId?: string; policyName?: string; count: number } | null = null

  for (const policy of acpPolicies) {
    if (!policy.isAdvancedConnectorPolicy) continue
    const entry = {
      policyId: policy.id,
      policyName: policy.name,
      count: policy.connectorManagement?.allowedConnectors.length ?? 0,
    }
    for (const assignment of policy.assignments) {
      if (assignment.scopeType === 'Environment' && assignment.scopeId) {
        directAcpByEnv.set(assignment.scopeId.toLowerCase(), entry)
      } else if (assignment.scopeType === 'EnvironmentGroup' && assignment.scopeId) {
        acpByGroup.set(assignment.scopeId.toLowerCase(), entry)
      } else if (assignment.scopeType === 'Tenant') {
        tenantAcp = entry
      }
    }
  }

  const environmentPolicies: EnvironmentPolicySummary[] = environments.map((environment) => {
    const id = environment.name ?? ''
    const idLower = id.toLowerCase()
    const groupId = environment.properties?.parentEnvironmentGroup?.id
    const groupIdLower = groupId?.toLowerCase()

    const direct = directAcpByEnv.get(idLower)
    const viaGroup = groupIdLower ? acpByGroup.get(groupIdLower) : undefined
    const resolved = direct
      ? { ...direct, scopeType: 'Environment' as const }
      : viaGroup
        ? { ...viaGroup, scopeType: 'EnvironmentGroup' as const }
        : tenantAcp
          ? { ...tenantAcp, scopeType: 'Tenant' as const }
          : null

    const matchedDlp = dlpPolicies
      .filter((policy) => {
        const type = dlpEnvironmentType(policy)
        const ids = dlpEnvironmentIds(policy)
        if (type === 'OnlyEnvironments') return ids.has(idLower)
        if (type === 'ExceptEnvironments') return !ids.has(idLower)
        return true // AllEnvironments or unset
      })
      .map((policy) => ({
        id: policy.name,
        displayName: dlpDisplayName(policy),
        environmentType: dlpEnvironmentType(policy),
      }))

    return {
      id,
      displayName: environment.properties?.displayName ?? id,
      type: environment.properties?.environmentSku,
      environmentGroupId: groupId,
      acp: resolved
        ? {
            policyId: resolved.policyId,
            policyName: resolved.policyName,
            scopeType: resolved.scopeType,
            allowedConnectorCount: resolved.count,
          }
        : null,
      dlpPolicies: matchedDlp,
    }
  })

  const environmentsWithAcp = environmentPolicies.filter((env) => env.acp !== null).length
  const environmentsWithDlp = environmentPolicies.filter((env) => env.dlpPolicies.length > 0).length

  return {
    environments: environmentPolicies,
    summary: {
      totalEnvironments: environmentPolicies.length,
      environmentsWithAcp,
      environmentsWithoutAcp: environmentPolicies.length - environmentsWithAcp,
      environmentsWithDlp,
      environmentsWithoutDlp: environmentPolicies.length - environmentsWithDlp,
      totalAcpPolicies: acpPolicies.filter((policy) => policy.isAdvancedConnectorPolicy).length,
      totalDlpPolicies: dlpPolicies.length,
    },
    errors,
  }
}

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const data = await cache5min(scopeCacheKey('pp:environment-policies', session), buildEnvironmentPolicies)
    return NextResponse.json(data)
  } catch (error) {
    console.error('[Environment Policies] Aggregation error:', error)
    return toClientError(error, {
      fallback: 'Failed to load environment governance policies',
      status: 500,
    })
  }
}
