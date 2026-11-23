import 'server-only'

import { createHash } from 'node:crypto'

import { PathSegmentIdSchema } from '@/lib/schemas/primitives'

import {
  buildCopyPlan,
  findActionMismatches,
  getConnectorManagement,
  selectRuleSetsToCopy,
  syncConnectorActions,
  type AcpCopyPlan,
  type AcpCopyResult,
  type AcpCopyScope,
  type AcpCopyStep,
  type AcpCopyStepId,
  type RuleBasedPolicy,
  type RuleSet,
} from './acpCopy'

const PP_API_BASE = 'https://api.powerplatform.com'
const API_VERSION = '2024-10-01'
const REQUEST_TIMEOUT_MS = 30_000

/** Carries the upstream status so `toClientError` can preserve it. */
export class PowerPlatformRequestError extends Error {
  constructor(
    readonly status: number,
    readonly operation: string
  ) {
    super(`Power Platform API returned ${status} for ${operation}`)
    this.name = 'PowerPlatformRequestError'
  }
}

/** The copy cannot run as requested. `userMessage` is static text, safe to show. */
export class AcpCopyRejectedError extends Error {
  constructor(
    readonly userMessage: string,
    readonly status: 409 | 422,
    readonly reason: 'no_source_policy' | 'blocked' | 'stale_preview'
  ) {
    super(userMessage)
    this.name = 'AcpCopyRejectedError'
  }
}

async function ppRequest<T>(
  token: string,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  operation: string,
  body?: unknown
): Promise<T | null> {
  const response = await fetch(`${PP_API_BASE}${path}?api-version=${API_VERSION}`, {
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

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new PowerPlatformRequestError(response.status, operation)
  }
  const text = await response.text()
  if (!text.trim()) return null
  return JSON.parse(text) as T
}

function upstreamId(value: unknown, what: string): string {
  const parsed = PathSegmentIdSchema.safeParse(value)
  if (!parsed.success) throw new Error(`Power Platform returned an invalid ${what}`)
  if (/^\.+$/.test(parsed.data)) throw new Error(`Power Platform returned an invalid ${what}`)
  return parsed.data
}

function policyPath(policyId: string): string {
  return `/governance/ruleBasedPolicies/${encodeURIComponent(policyId)}`
}

async function getGroupPolicyId(token: string, groupId: string, which: string): Promise<string | null> {
  const payload = await ppRequest<{ value?: unknown }>(
    token,
    'GET',
    `/governance/ruleBasedPolicies/environmentGroups/${encodeURIComponent(groupId)}/assignments`,
    `read ${which} group assignment`
  )
  if (!Array.isArray(payload?.value)) {
    throw new Error(`Power Platform returned unreadable ${which} group assignments`)
  }
  if (payload.value.length === 0) return null

  const first = payload.value[0]
  if (!first || typeof first !== 'object' || Array.isArray(first)) {
    throw new Error(`Power Platform returned unreadable ${which} group assignments`)
  }
  const policyId = (first as Record<string, unknown>).policyId
  if (policyId === undefined || policyId === null) {
    throw new Error(`Power Platform returned unreadable ${which} group assignments`)
  }
  return upstreamId(policyId, 'policy id')
}

async function getPolicy(token: string, policyId: string, which: string): Promise<RuleBasedPolicy> {
  const policy = await ppRequest<RuleBasedPolicy>(token, 'GET', policyPath(policyId), `read ${which} policy`)
  if (!policy || !Array.isArray(policy.ruleSets)) {
    throw new Error(`Power Platform returned an unreadable ${which} policy`)
  }
  return policy
}

interface OtherScopeState {
  count: number | null
  scopeIds: string[] | null
}

/** Assignments of `policyId` to any scope other than `groupId`; null when unknown. */
async function getOtherScopeState(token: string, policyId: string, groupId: string): Promise<OtherScopeState> {
  try {
    const payload = await ppRequest<{ value?: Array<Record<string, unknown>> }>(
      token,
      'GET',
      `${policyPath(policyId)}/assignments`,
      'read target policy assignments'
    )
    if (!Array.isArray(payload?.value)) return { count: null, scopeIds: null }
    const target = groupId.toLowerCase()
    const scopeIds: string[] = []
    for (const assignment of payload.value) {
      if (!assignment || typeof assignment !== 'object' || Array.isArray(assignment)) {
        return { count: null, scopeIds: null }
      }
      const assignmentScopeIds = [assignment.environmentGroupId, assignment.environmentId, assignment.resourceId]
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.toLowerCase())
      if (assignmentScopeIds.length === 0) return { count: null, scopeIds: null }
      scopeIds.push(...assignmentScopeIds.filter((id) => id !== target))
    }
    const uniqueScopeIds = [...new Set(scopeIds)].sort((a, b) => a.localeCompare(b))
    return { count: uniqueScopeIds.length, scopeIds: uniqueScopeIds }
  } catch {
    return { count: null, scopeIds: null }
  }
}

export interface AcpCopyRequest {
  sourceGroupId: string
  targetGroupId: string
  scope: AcpCopyScope
}

interface CopyContext {
  plan: AcpCopyPlan
  source: RuleBasedPolicy
  target: RuleBasedPolicy | null
  fingerprint: string
}

/**
 * Binds a preview to the exact policies it describes. Any change to either
 * policy, the assignments, or the request makes an execution request stale.
 */
function fingerprintOf(
  request: AcpCopyRequest,
  plan: AcpCopyPlan,
  source: RuleBasedPolicy,
  target: RuleBasedPolicy | null,
  targetSharedScopeIds: string[] | null
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        request.sourceGroupId.toLowerCase(),
        request.targetGroupId.toLowerCase(),
        request.scope,
        plan.source.policyId,
        plan.target.policyId,
        source.name ?? null,
        source.ruleSets ?? [],
        target?.name ?? null,
        target?.ruleSets ?? [],
        plan.target.sharedScopeCount,
        targetSharedScopeIds,
      ])
    )
    .digest('hex')
}

export async function loadAcpCopyPlan(token: string, request: AcpCopyRequest): Promise<CopyContext> {
  const [sourcePolicyId, targetPolicyId] = await Promise.all([
    getGroupPolicyId(token, request.sourceGroupId, 'source'),
    getGroupPolicyId(token, request.targetGroupId, 'target'),
  ])
  if (!sourcePolicyId) {
    throw new AcpCopyRejectedError(
      'No policy is assigned to the source environment group.',
      422,
      'no_source_policy'
    )
  }

  const [source, target, targetSharedScopeState] = await Promise.all([
    getPolicy(token, sourcePolicyId, 'source'),
    targetPolicyId ? getPolicy(token, targetPolicyId, 'target') : Promise.resolve(null),
    targetPolicyId
      ? getOtherScopeState(token, targetPolicyId, request.targetGroupId)
      : Promise.resolve({ count: 0, scopeIds: [] }),
  ])

  const plan = buildCopyPlan({
    ...request,
    sourcePolicyId,
    source,
    targetPolicyId,
    target,
    targetSharedScopeCount: targetSharedScopeState.count,
  })
  return { plan, source, target, fingerprint: fingerprintOf(request, plan, source, target, targetSharedScopeState.scopeIds) }
}

function failedStep(id: AcpCopyStepId, error: unknown): AcpCopyStep {
  // A response status proves the service rejected the write. Anything else
  // (timeout, dropped connection, unreadable body) leaves its effect unknown.
  return error instanceof PowerPlatformRequestError
    ? { id, status: 'failed', upstreamStatus: error.status }
    : { id, status: 'unknown' }
}

export async function executeAcpCopy(
  token: string,
  request: AcpCopyRequest,
  expectedFingerprint: string
): Promise<{ plan: AcpCopyPlan; result: AcpCopyResult }> {
  const { plan, source, fingerprint } = await loadAcpCopyPlan(token, request)
  if (plan.blockedReason) throw new AcpCopyRejectedError(plan.blockedReason, 422, 'blocked')
  if (fingerprint !== expectedFingerprint) {
    throw new AcpCopyRejectedError(
      'One of the policies changed after it was previewed. Preview the copy again before applying it.',
      409,
      'stale_preview'
    )
  }

  const ruleSets = selectRuleSetsToCopy(source, request.scope)
  const steps: AcpCopyStep[] = []
  const result: AcpCopyResult = {
    outcome: 'completed',
    mode: plan.mode,
    targetPolicyId: plan.target.policyId,
    ruleSetsCopied: plan.ruleSetsToCopy,
    steps,
    actionsUpdated: [],
    connectorsMissingInTarget: [],
    verification: { status: 'skipped', mismatches: [] },
  }
  // Once any write lands, a later failure is partial rather than failed.
  let anyWriteLanded = false
  const stop = (step: AcpCopyStep) => {
    steps.push(step)
    result.outcome = step.status === 'unknown' ? 'unknown' : anyWriteLanded ? 'partial' : 'failed'
    return { plan, result }
  }

  let targetPolicyId = plan.target.policyId
  if (targetPolicyId === null) {
    try {
      const created = await ppRequest<{ id?: unknown }>(
        token,
        'POST',
        '/governance/ruleBasedPolicies',
        'create target policy',
        { name: plan.newPolicyName, ruleSets }
      )
      targetPolicyId = upstreamId(created?.id, 'new policy id')
    } catch (error) {
      return stop(failedStep('createPolicy', error))
    }
    anyWriteLanded = true
    result.targetPolicyId = targetPolicyId
    steps.push({ id: 'createPolicy', status: 'succeeded' })

    try {
      await ppRequest(
        token,
        'POST',
        `${policyPath(targetPolicyId)}/environmentGroups/${encodeURIComponent(request.targetGroupId)}/assignments`,
        'assign target policy',
        {}
      )
    } catch (error) {
      return stop(failedStep('assignPolicy', error))
    }
    steps.push({ id: 'assignPolicy', status: 'succeeded' })
  } else {
    try {
      await ppRequest(token, 'PATCH', policyPath(targetPolicyId), 'update target policy', {
        name: plan.target.policyName,
        ruleSets,
      })
    } catch (error) {
      return stop(failedStep('copyRuleSets', error))
    }
    anyWriteLanded = true
    steps.push({ id: 'copyRuleSets', status: 'succeeded' })
  }

  const sourceCm = getConnectorManagement(source)
  if (!sourceCm || !targetPolicyId) {
    steps.push({ id: 'syncActions', status: 'skipped' })
    return { plan, result }
  }

  // Re-read what the service actually stored before syncing actions.
  let targetCm: RuleSet | undefined
  let targetName: string | undefined
  try {
    const stored = await getPolicy(token, targetPolicyId, 'target')
    targetCm = getConnectorManagement(stored)
    targetName = stored.name
  } catch (error) {
    // A lost read changes nothing, so the outcome is partial, never unknown.
    return stop({
      id: 'syncActions',
      status: 'failed',
      ...(error instanceof PowerPlatformRequestError ? { upstreamStatus: error.status } : {}),
    })
  }
  if (!targetCm || !targetName) return stop({ id: 'syncActions', status: 'failed' })

  const { changed, missingInTarget } = syncConnectorActions(sourceCm, targetCm)
  result.connectorsMissingInTarget = missingInTarget
  if (changed.length > 0) {
    try {
      await ppRequest(token, 'PATCH', policyPath(targetPolicyId), 'sync connector actions', {
        name: targetName,
        ruleSets: [targetCm],
      })
    } catch (error) {
      return stop(failedStep('syncActions', error))
    }
    result.actionsUpdated = changed
  }
  steps.push({ id: 'syncActions', status: 'succeeded' })

  try {
    const verified = await getPolicy(token, targetPolicyId, 'target')
    const mismatches = findActionMismatches(sourceCm, getConnectorManagement(verified))
    result.verification = { status: mismatches.length === 0 ? 'matched' : 'mismatched', mismatches }
  } catch {
    result.verification = { status: 'unavailable', mismatches: [] }
  }

  return { plan, result }
}
