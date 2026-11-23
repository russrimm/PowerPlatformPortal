// GET /api/power-platform/dlp-impact
//
// Analyzes which apps and flows a data policy would break, across the
// environments the policy actually applies to.
//
// Query:
//   policyName       (required) the DLP policy `name` (GUID) from /v1/policies
//   environmentIds   (optional) comma-separated environment ids; defaults to every
//                    environment in the policy's scope
//   includeCompliant (optional) 'true' to return non-impacted resources too
//
// The evaluation rules — policy default connector group, `environmentType` scope
// resolution, exemptions, and ACP's certified-connector-only reach — live in
// src/lib/power-platform/dlp-impact.ts.

import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'

import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import {
  CLASSIFICATION_LABEL,
  evaluateResource,
  isEnvironmentInScope,
  normalizeGranularRules,
  normalizePolicy,
  summarize,
  type AcpContext,
  type GovernedResource,
  type ResourceImpact,
} from '@/lib/power-platform/dlp-impact'
import {
  exemptResourceIdSet,
  fetchAcpForEnvironment,
  fetchAgents,
  fetchCanvasApps,
  fetchCertifiedConnectorKeys,
  fetchCloudFlows,
  fetchConnectorConfigurations,
  fetchDlpPolicy,
  fetchEnvironments,
  fetchExemptResources,
  getResourceTokens,
  type EnvironmentSummary,
} from '@/lib/power-platform/dlp-impact-sources'

export const runtime = 'nodejs'


/** Environments analyzed per request, so one call cannot fan out across a large tenant. */
const MAX_ENVIRONMENTS = 25
const ENVIRONMENT_CONCURRENCY = 3

const QuerySchema = z.object({
  policyName: z.string().trim().min(1).max(200),
  environmentIds: z
    .string()
    .trim()
    .optional()
    .transform((value) =>
      value
        ? value
            .split(',')
            .map((id) => id.trim())
            .filter(Boolean)
        : []
    ),
  includeCompliant: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
})

async function analyzeEnvironment(
  environment: EnvironmentSummary,
  powerAppsToken: string,
  ppToken: string | null
): Promise<{ resources: GovernedResource[]; acp: AcpContext | null; warnings: string[] }> {
  const warnings: string[] = []

  const [appsResult, flowsResult, agentsResult, acpResult] = await Promise.allSettled([
    fetchCanvasApps(environment, powerAppsToken),
    fetchCloudFlows(environment, powerAppsToken),
    environment.instanceUrl ? fetchAgents(environment) : Promise.resolve([]),
    ppToken ? fetchAcpForEnvironment(environment.id, ppToken) : Promise.resolve(null),
  ])

  const resources: GovernedResource[] = []

  if (appsResult.status === 'fulfilled') {
    resources.push(...appsResult.value)
  } else {
    console.error(`[DLP Impact] Canvas apps failed for ${environment.id}:`, appsResult.reason)
    warnings.push(`${environment.displayName}: canvas apps could not be read.`)
  }

  if (flowsResult.status === 'fulfilled') {
    resources.push(...flowsResult.value.resources)
    if (flowsResult.value.truncated) {
      warnings.push(
        `${environment.displayName}: too many flows to resolve individually — some are reported without connectors.`
      )
    }
  } else {
    console.error(`[DLP Impact] Cloud flows failed for ${environment.id}:`, flowsResult.reason)
    warnings.push(`${environment.displayName}: cloud flows could not be read.`)
  }

  if (agentsResult.status === 'fulfilled') {
    resources.push(...agentsResult.value)
  } else {
    console.error(`[DLP Impact] Agents failed for ${environment.id}:`, agentsResult.reason)
    // Agents need Dataverse, so this fails independently of apps and flows —
    // usually because the caller has no security role in the org.
    warnings.push(
      `${environment.displayName}: Copilot Studio agents could not be read from Dataverse.`
    )
  }

  let acp: AcpContext | null = null
  if (acpResult.status === 'fulfilled') {
    acp = acpResult.value
  } else {
    console.error(`[DLP Impact] ACP failed for ${environment.id}:`, acpResult.reason)
    warnings.push(`${environment.displayName}: advanced connector policy state is unknown.`)
  }

  return { resources, acp, warnings }
}

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const parsed = QuerySchema.safeParse({
    policyName: request.nextUrl.searchParams.get('policyName') ?? undefined,
    environmentIds: request.nextUrl.searchParams.get('environmentIds') ?? undefined,
    includeCompliant: request.nextUrl.searchParams.get('includeCompliant') ?? undefined,
  })

  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request', details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    )
  }

  const TENANT_ID = session.user?.tenantId
  if (!TENANT_ID) {
    return NextResponse.json({ error: 'Sign in again to establish the account organization.' }, { status: 401 })
  }

  const { policyName, environmentIds, includeCompliant } = parsed.data

  try {
    const warnings: string[] = []

    // 1. Policy, its granular rules, its exemptions, the environment list and the
    //    connector catalog. Only the policy itself is fatal.
    const [policyRaw, configurations, exemptions, environmentsFetch, certified] = await Promise.all([
      fetchDlpPolicy(policyName),
      Promise.allSettled([fetchConnectorConfigurations(TENANT_ID, policyName)]).then((r) => r[0]),
      Promise.allSettled([fetchExemptResources(TENANT_ID, policyName)]).then((r) => r[0]),
      Promise.allSettled([fetchEnvironments()]).then((r) => r[0]),
      Promise.allSettled([fetchCertifiedConnectorKeys()]).then((r) => r[0]),
    ])

    const policy = normalizePolicy(policyRaw)

    if (configurations.status === 'rejected') {
      console.error('[DLP Impact] Connector configurations failed:', configurations.reason)
      warnings.push('Connector action and endpoint rules could not be read for this policy.')
    }
    const granular = normalizeGranularRules(
      configurations.status === 'fulfilled' ? configurations.value : null
    )

    if (exemptions.status === 'rejected') {
      console.error('[DLP Impact] Exempt resources failed:', exemptions.reason)
      warnings.push('Policy exemptions could not be read — exempt resources may appear as impacted.')
    }
    const exemptIds = exemptResourceIdSet(exemptions.status === 'fulfilled' ? exemptions.value : [])

    if (environmentsFetch.status === 'rejected') {
      return toClientError(environmentsFetch.reason, {
        fallback: 'Failed to list Power Platform environments',
        logPrefix: 'DLP Impact',
      })
    }
    const allEnvironments = environmentsFetch.value

    const certifiedKeys = certified.status === 'fulfilled' ? certified.value : new Set<string>()
    if (certified.status === 'rejected') {
      console.error('[DLP Impact] Connector catalog failed:', certified.reason)
      warnings.push(
        'Connector catalog unavailable — custom connectors may be evaluated as if certified.'
      )
    }

    // 2. Resolve scope BEFORE evaluating anything. Under ExceptEnvironments the
    //    policy's `environments` array lists what it does *not* cover.
    const requested = new Set(environmentIds.map((id) => id.toLowerCase()))
    const candidates = allEnvironments.filter((environment) => {
      if (requested.size > 0 && !requested.has(environment.id.toLowerCase())) return false
      return isEnvironmentInScope(policy, environment.id)
    })

    const targets = candidates.slice(0, MAX_ENVIRONMENTS)
    if (candidates.length > MAX_ENVIRONMENTS) {
      warnings.push(
        `Analyzed the first ${MAX_ENVIRONMENTS} of ${candidates.length} in-scope environments. Narrow the selection to cover the rest.`
      )
    }

    // 3. Collect resources and ACP state per environment.
    const { powerApps: powerAppsToken } = await getResourceTokens()

    let ppToken: string | null = null
    try {
      ppToken = await getPowerPlatformTokenForUser()
    } catch (error) {
      console.error('[DLP Impact] Power Platform API token unavailable:', error)
      warnings.push('Advanced connector policies were not evaluated (no Power Platform API token).')
    }

    const acpByEnvironment = new Map<string, AcpContext>()
    const resources: GovernedResource[] = []

    for (let index = 0; index < targets.length; index += ENVIRONMENT_CONCURRENCY) {
      const slice = targets.slice(index, index + ENVIRONMENT_CONCURRENCY)
      const results = await Promise.all(
        slice.map((environment) => analyzeEnvironment(environment, powerAppsToken, ppToken))
      )
      results.forEach((result, offset) => {
        const environment = slice[offset]
        resources.push(...result.resources)
        if (result.acp?.assigned) acpByEnvironment.set(environment.id.toLowerCase(), result.acp)
        warnings.push(...result.warnings)
      })
    }

    // 4. Evaluate.
    const withoutDataverse = targets.filter((environment) => !environment.instanceUrl).length
    if (withoutDataverse > 0) {
      warnings.push(
        `${withoutDataverse} in-scope environment(s) have no Dataverse database, so Copilot Studio agents were not analyzed there.`
      )
    }

    const withoutConnectors = resources.filter((resource) => resource.connectors.length === 0).length

    const impacts: ResourceImpact[] = []
    for (const resource of resources) {
      if (resource.connectors.length === 0) continue
      const impact = evaluateResource(resource, {
        policy,
        granular,
        acpByEnvironment,
        exemptResourceIds: exemptIds,
        certifiedKeys,
      })
      if (impact) impacts.push(impact)
    }

    const summary = summarize(impacts, resources.length, withoutConnectors)
    const visible = includeCompliant ? impacts : impacts.filter((impact) => impact.impacted)

    return NextResponse.json({
      policy: {
        name: policy.name,
        displayName: policy.displayName,
        scope: policy.scope,
        scopedEnvironmentIds: policy.scopedEnvironmentIds,
        defaultClassification: policy.defaultClassification,
        defaultClassificationLabel: CLASSIFICATION_LABEL[policy.defaultClassification],
        classifiedConnectorCounts: {
          business: policy.counts.Confidential,
          nonBusiness: policy.counts.General,
          blocked: policy.counts.Blocked,
        },
      },
      environments: targets.map((environment) => {
        const acp = acpByEnvironment.get(environment.id.toLowerCase())
        return {
          id: environment.id,
          displayName: environment.displayName,
          sku: environment.sku,
          hasDataverse: !!environment.instanceUrl,
          acp: acp
            ? {
                assigned: true,
                enforcementMode: acp.enforcementMode,
                allowedConnectorCount: acp.allowedConnectors.length,
              }
            : { assigned: false },
        }
      }),
      granularRulesAvailable: granular.available,
      exemptResourceCount: exemptIds.size,
      summary,
      results: visible,
      warnings: [...new Set(warnings)],
    })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to analyze data policy impact',
      logPrefix: 'DLP Impact',
    })
  }
}
