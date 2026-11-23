import 'server-only'

import { createHash } from 'node:crypto'

import { normalizeAssignments } from '@/components/power-platform/acp/normalize'
import { PathSegmentIdSchema } from '@/lib/schemas/primitives'

import {
  getAllowedConnectorList,
  getConnectorManagement,
  type RuleBasedPolicy,
} from './acpCopy'
import { PowerPlatformRequestError } from './acpCopy.server'
import {
  summarizeRemoveOutcome,
  type AcpRemoveEnvironmentPlan,
  type AcpRemoveItemResult,
  type AcpRemovePlan,
  type AcpRemovePolicyPlan,
  type AcpRemoveResult,
  type AcpRemoveScopeRef,
  type AcpRemoveTarget,
} from './acpRemove'

const PP_API_BASE = 'https://api.powerplatform.com'
const PP_API_VERSION = '2024-10-01'
const BAP_API_BASE = 'https://api.bap.microsoft.com'
const BAP_API_VERSION = '2021-04-01'
const REQUEST_TIMEOUT_MS = 30_000
const READ_CONCURRENCY = 5
const WRITE_CONCURRENCY = 3
const MAX_READ_ATTEMPTS = 3
const MAX_RETRY_DELAY_MS = 10_000

/** The removal cannot run as requested. `userMessage` is static text, safe to show. */
export class AcpRemoveRejectedError extends Error {
  constructor(
    readonly userMessage: string,
    readonly status: 409 | 422,
    readonly reason: 'nothing_to_remove' | 'stale_preview' | 'shared_policy_unacknowledged' | 'incomplete_membership'
  ) {
    super(userMessage)
    this.name = 'AcpRemoveRejectedError'
  }
}

function retryDelayMs(response: Response): number {
  const seconds = Number(response.headers.get('retry-after'))
  if (!Number.isFinite(seconds) || seconds < 0) return 1_000
  return Math.min(seconds * 1_000, MAX_RETRY_DELAY_MS)
}

/**
 * Reads retry throttling and transient gateway failures. Writes retry only on
 * 429, which the service rejects before acting; a 5xx write may have landed.
 */
async function request<T>(
  url: string,
  token: string,
  method: 'GET' | 'PATCH',
  operation: string,
  body?: unknown
): Promise<T | null> {
  const attempts = method === 'GET' ? MAX_READ_ATTEMPTS : 2
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (response.ok) {
      const text = await response.text()
      return text.trim() ? (JSON.parse(text) as T) : null
    }

    const retryable =
      response.status === 429 || (method === 'GET' && [502, 503, 504].includes(response.status))
    if (retryable && attempt < attempts) {
      const delay = retryDelayMs(response)
      await response.body?.cancel().catch(() => undefined)
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
      continue
    }
    await response.body?.cancel().catch(() => undefined)
    throw new PowerPlatformRequestError(response.status, operation)
  }
}

const ppRequest = <T>(
  token: string,
  method: 'GET' | 'PATCH',
  path: string,
  operation: string,
  body?: unknown
) => request<T>(`${PP_API_BASE}${path}?api-version=${PP_API_VERSION}`, token, method, operation, body)

function upstreamId(value: unknown, what: string): string {
  const parsed = PathSegmentIdSchema.safeParse(value)
  if (!parsed.success) throw new Error(`Power Platform returned an invalid ${what}`)
  return parsed.data
}

const policyPath = (policyId: string) => `/governance/ruleBasedPolicies/${encodeURIComponent(policyId)}`

async function mapLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await work(items[index])
    }
  })
  await Promise.all(runners)
  return results
}

/** Distinct policy ids from an assignment list, in the order the service returned them. */
async function readAssignedPolicyIds(token: string, path: string, operation: string): Promise<string[]> {
  const payload = await ppRequest<{ value?: unknown }>(token, 'GET', path, operation)
  if (!payload || !Array.isArray(payload.value)) {
    throw new Error('Power Platform returned unreadable policy assignments')
  }
  const ids: string[] = []
  for (const assignment of normalizeAssignments(payload)) {
    if (assignment.policyId === undefined) continue
    const id = upstreamId(assignment.policyId, 'policy id')
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

interface EnvironmentRef {
  id: string
  displayName: string | null
}

/** Environments whose parent environment group is `groupId`. */
async function listGroupEnvironments(getBapToken: () => Promise<string>, groupId: string): Promise<EnvironmentRef[]> {
  const token = await getBapToken()
  const payload = await request<{
    value?: Array<{ name?: unknown; properties?: Record<string, unknown> }>
    nextLink?: unknown
    '@odata.nextLink'?: unknown
  }>(
    `${BAP_API_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=${BAP_API_VERSION}`,
    token,
    'GET',
    'list environments'
  )
  if (!payload || !Array.isArray(payload.value)) {
    throw new Error('Power Platform returned an unreadable environment list')
  }
  // A partial list would let a "complete" removal silently skip environments.
  if (payload.nextLink || payload['@odata.nextLink']) {
    throw new AcpRemoveRejectedError(
      'The environment list is too large to read in one request, so the group membership cannot be confirmed.',
      422,
      'incomplete_membership'
    )
  }

  const wanted = groupId.toLowerCase()
  const members: EnvironmentRef[] = []
  for (const environment of payload.value) {
    const parent = environment.properties?.parentEnvironmentGroup as { id?: unknown } | undefined
    if (typeof parent?.id !== 'string' || parent.id.toLowerCase() !== wanted) continue
    const displayName = environment.properties?.displayName
    members.push({
      id: upstreamId(environment.name, 'environment id'),
      displayName: typeof displayName === 'string' ? displayName : null,
    })
  }
  return members.sort((a, b) => a.id.localeCompare(b.id))
}

async function getPolicy(token: string, policyId: string): Promise<RuleBasedPolicy> {
  const policy = await ppRequest<RuleBasedPolicy>(token, 'GET', policyPath(policyId), 'read policy')
  if (!policy || !Array.isArray(policy.ruleSets)) {
    throw new Error('Power Platform returned an unreadable policy')
  }
  return policy
}

/** Scopes of `policyId` outside `covered`; null when the lookup is unreadable. */
async function readOtherScopes(
  token: string,
  policyId: string,
  covered: Set<string>
): Promise<AcpRemoveScopeRef[] | null> {
  try {
    const payload = await ppRequest<{ value?: unknown }>(
      token,
      'GET',
      `${policyPath(policyId)}/assignments`,
      'read policy assignments'
    )
    if (!payload || !Array.isArray(payload.value)) return null
    const others = new Map<string, AcpRemoveScopeRef>()
    for (const assignment of normalizeAssignments(payload)) {
      if (!assignment.scopeId && assignment.scopeType !== 'Tenant') return null
      const id = assignment.scopeId?.toLowerCase() ?? null
      if (id && covered.has(id)) continue
      others.set(`${assignment.scopeType}:${id ?? ''}`, { scopeType: assignment.scopeType, scopeId: id })
    }
    return [...others.values()].sort((a, b) =>
      `${a.scopeType}:${a.scopeId}`.localeCompare(`${b.scopeType}:${b.scopeId}`)
    )
  } catch {
    return null
  }
}

export interface AcpRemoveContext {
  plan: AcpRemovePlan
  policies: Map<string, RuleBasedPolicy>
  fingerprint: string
}

function fingerprintOf(plan: AcpRemovePlan, policies: Map<string, RuleBasedPolicy>): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        plan.target,
        plan.environments.map((environment) => [environment.environmentId, environment.policyIds]),
        plan.policies.map((policy) => [
          policy.policyId,
          policy.isGroupPolicy,
          policy.otherScopes,
          policies.get(policy.policyId)?.name ?? null,
          getConnectorManagement(policies.get(policy.policyId)) ?? null,
        ]),
      ])
    )
    .digest('hex')
}

export async function loadAcpRemovePlan(
  token: string,
  getBapToken: () => Promise<string>,
  target: AcpRemoveTarget
): Promise<AcpRemoveContext> {
  let groupPolicyIds: string[] = []
  let environmentRefs: EnvironmentRef[]
  if (target.kind === 'group') {
    const groupId = target.groupId.toLowerCase()
    const [assigned, members] = await Promise.all([
      readAssignedPolicyIds(
        token,
        `/governance/ruleBasedPolicies/environmentGroups/${encodeURIComponent(groupId)}/assignments`,
        'read group assignments'
      ),
      listGroupEnvironments(getBapToken, groupId),
    ])
    groupPolicyIds = assigned
    environmentRefs = members
  } else {
    environmentRefs = [{ id: upstreamId(target.environmentId, 'environment id'), displayName: null }]
  }

  const environmentPolicyIds = await mapLimit(environmentRefs, READ_CONCURRENCY, (environment) =>
    readAssignedPolicyIds(
      token,
      `/governance/ruleBasedPolicies/environments/${encodeURIComponent(environment.id)}/assignments`,
      'read environment assignments'
    )
  )

  const allPolicyIds = [...new Set([...groupPolicyIds, ...environmentPolicyIds.flat()])]
  const loaded = await mapLimit(allPolicyIds, READ_CONCURRENCY, async (policyId) => ({
    policyId,
    policy: await getPolicy(token, policyId),
  }))

  const policies = new Map<string, RuleBasedPolicy>()
  for (const { policyId, policy } of loaded) {
    if (getConnectorManagement(policy)) policies.set(policyId, policy)
  }
  const policiesWithoutAcpCount = allPolicyIds.length - policies.size

  const covered = new Set<string>(environmentRefs.map((environment) => environment.id.toLowerCase()))
  if (target.kind === 'group') covered.add(target.groupId.toLowerCase())

  const orderedIds = [...policies.keys()].sort((a, b) => {
    const aGroup = groupPolicyIds.includes(a) ? 0 : 1
    const bGroup = groupPolicyIds.includes(b) ? 0 : 1
    return aGroup - bGroup || a.localeCompare(b)
  })
  const policyPlans: AcpRemovePolicyPlan[] = await mapLimit(orderedIds, READ_CONCURRENCY, async (policyId) => {
    const policy = policies.get(policyId)!
    return {
      policyId,
      policyName: typeof policy.name === 'string' && policy.name ? policy.name : null,
      connectorCount: getAllowedConnectorList(getConnectorManagement(policy)).length,
      environmentIds: environmentRefs
        .filter((_, index) => environmentPolicyIds[index].includes(policyId))
        .map((environment) => environment.id),
      isGroupPolicy: groupPolicyIds.includes(policyId),
      otherScopes: await readOtherScopes(token, policyId, covered),
    }
  })

  const environments: AcpRemoveEnvironmentPlan[] = environmentRefs.map((environment, index) => ({
    environmentId: environment.id,
    displayName: environment.displayName,
    policyIds: environmentPolicyIds[index].filter((policyId) => policies.has(policyId)),
  }))

  const plan: AcpRemovePlan = {
    target,
    environments,
    policies: policyPlans,
    policiesWithoutAcpCount,
    affectsOtherScopes: policyPlans.some(
      (policy) => policy.otherScopes === null || policy.otherScopes.length > 0
    ),
    blockedReason:
      policyPlans.length === 0
        ? target.kind === 'group'
          ? 'Neither this environment group nor its environments have an advanced connector policy to remove.'
          : 'This environment has no advanced connector policy assigned to it directly. If it inherits one from an environment group, remove ACP from that group instead.'
        : null,
  }
  return { plan, policies, fingerprint: fingerprintOf(plan, policies) }
}

async function removeOne(
  token: string,
  policyId: string,
  policy: RuleBasedPolicy
): Promise<AcpRemoveItemResult> {
  const policyName = typeof policy.name === 'string' && policy.name ? policy.name : null
  const ruleSet = getConnectorManagement(policy)
  if (!policyName || !ruleSet) return { policyId, policyName, status: 'failed', verified: null }

  try {
    await ppRequest(token, 'PATCH', `${policyPath(policyId)}/removeRule`, 'remove rule set', {
      name: policyName,
      ruleSets: [ruleSet],
    })
  } catch (error) {
    if (error instanceof PowerPlatformRequestError) {
      // A 5xx may have been applied before the service failed; 4xx was refused.
      return {
        policyId,
        policyName,
        status: error.status >= 500 ? 'unknown' : 'failed',
        upstreamStatus: error.status,
        verified: null,
      }
    }
    return { policyId, policyName, status: 'unknown', verified: null }
  }

  try {
    const stored = await getPolicy(token, policyId)
    const gone = !getConnectorManagement(stored)
    return { policyId, policyName, status: gone ? 'removed' : 'unknown', verified: gone }
  } catch {
    // The write was accepted; only the confirming read was lost.
    return { policyId, policyName, status: 'removed', verified: null }
  }
}

export async function executeAcpRemove(
  token: string,
  getBapToken: () => Promise<string>,
  target: AcpRemoveTarget,
  expectedFingerprint: string,
  acknowledgeOtherScopes: boolean
): Promise<{ plan: AcpRemovePlan; result: AcpRemoveResult }> {
  const { plan, policies, fingerprint } = await loadAcpRemovePlan(token, getBapToken, target)
  if (plan.blockedReason) {
    throw new AcpRemoveRejectedError(plan.blockedReason, 422, 'nothing_to_remove')
  }
  if (fingerprint !== expectedFingerprint) {
    throw new AcpRemoveRejectedError(
      'A policy or assignment changed after it was previewed. Preview the removal again before applying it.',
      409,
      'stale_preview'
    )
  }
  if (plan.affectsOtherScopes && !acknowledgeOtherScopes) {
    throw new AcpRemoveRejectedError(
      'A policy is shared with scopes outside this request. Confirm that those scopes lose ACP enforcement too.',
      409,
      'shared_policy_unacknowledged'
    )
  }

  // Group policy first, as in the tutorial, then the environments' own policies.
  const groupFirst = plan.policies.filter((policy) => policy.isGroupPolicy)
  const rest = plan.policies.filter((policy) => !policy.isGroupPolicy)
  const items: AcpRemoveItemResult[] = []
  for (const policy of groupFirst) {
    items.push(await removeOne(token, policy.policyId, policies.get(policy.policyId)!))
  }
  items.push(
    ...(await mapLimit(rest, WRITE_CONCURRENCY, (policy) =>
      removeOne(token, policy.policyId, policies.get(policy.policyId)!)
    ))
  )

  return { plan, result: { outcome: summarizeRemoveOutcome(items), items } }
}
