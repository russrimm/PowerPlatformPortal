// GET  /api/power-platform/governance/advanced-connector-policies/remove
//      Preview removing advanced connector policy (ACP) enforcement from one
//      environment, or from an environment group and every environment in it.
//      Read-only.
// POST /api/power-platform/governance/advanced-connector-policies/remove
//      Apply a previewed removal. The request must carry the preview
//      fingerprint; if a policy or assignment changed since the preview, the
//      removal is refused.
//
// Upstream (Power Platform API, api-version 2024-10-01, delegated):
//   GET   /governance/ruleBasedPolicies/environmentGroups/{groupId}/assignments
//   GET   /governance/ruleBasedPolicies/environments/{environmentId}/assignments
//   GET   /governance/ruleBasedPolicies/{policyId}
//   GET   /governance/ruleBasedPolicies/{policyId}/assignments
//   PATCH /governance/ruleBasedPolicies/{policyId}/removeRule  (ConnectorManagement rule set)
// plus the BAP environment list (2021-04-01) to enumerate a group's members.
//
// https://learn.microsoft.com/power-platform/admin/programmability-tutorial-manage-advanced-connector-policies

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import {
  hasPermissionForSession,
  requireCsrf,
  requirePermission,
  UNAUTHORIZED_RESPONSE,
  verifyAuth,
} from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { invalidateCacheScope } from '@/lib/cache'
import { getBapTokenForUser, getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { logger } from '@/lib/logger'
import type {
  AcpRemoveItemResult,
  AcpRemoveResult,
  AcpRemoveTarget,
} from '@/lib/power-platform/acpRemove'
import {
  AcpRemoveRejectedError,
  executeAcpRemove,
  loadAcpRemovePlan,
} from '@/lib/power-platform/acpRemove.server'
import { getRoleFromSession } from '@/lib/rbac'
import { GuidSchema, PathSegmentIdSchema } from '@/lib/schemas/primitives'
import {
  logSensitiveActionFailure,
  logSensitiveActionOutcome,
  logSensitiveActionSuccess,
} from '@/lib/securityAudit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Must match the read cache prefix in ../route.ts. */
const ACP_LIST_CACHE_PREFIX = 'pp:advanced-connector-policies'
const AUDIT_OPERATION = 'PowerPlatformAdvancedConnectorPolicyRemove'
const UPSTREAM_API = 'powerplatform/governance/ruleBasedPolicies/removeRule'
const RULE_SET_ID = 'ConnectorManagement'
const NO_STORE = { 'Cache-Control': 'no-store' }

const GroupIdSchema = GuidSchema.transform((value) => value.toLowerCase())
const EnvironmentIdSchema = PathSegmentIdSchema.transform((value) => value.toLowerCase())
const ONE_TARGET = { message: 'Provide exactly one of environmentId or groupId', path: ['environmentId'] }

const TargetFields = {
  environmentId: EnvironmentIdSchema.optional(),
  groupId: GroupIdSchema.optional(),
}

const PreviewQuerySchema = z
  .object(TargetFields)
  .strict()
  .refine((value) => Number(!!value.environmentId) + Number(!!value.groupId) === 1, ONE_TARGET)

const ExecuteBodySchema = z
  .object({
    ...TargetFields,
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/, 'Expected a preview fingerprint'),
    acknowledgeOtherScopes: z.boolean().default(false),
  })
  .strict()
  .refine((value) => Number(!!value.environmentId) + Number(!!value.groupId) === 1, ONE_TARGET)

function toTarget(value: { environmentId?: string; groupId?: string }): AcpRemoveTarget {
  return value.groupId
    ? { kind: 'group', groupId: value.groupId }
    : { kind: 'environment', environmentId: value.environmentId! }
}

function rejectedResponse(error: AcpRemoveRejectedError) {
  return NextResponse.json(
    { error: error.userMessage, reason: error.reason },
    { status: error.status, headers: NO_STORE }
  )
}

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const parsed = PreviewQuerySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams))
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request', details: parsed.error.flatten() },
      { status: 400 }
    )
  }

  try {
    const token = await getPowerPlatformTokenForUser()
    const { plan, fingerprint } = await loadAcpRemovePlan(
      token,
      getBapTokenForUser,
      toTarget(parsed.data)
    )
    return NextResponse.json(
      { plan, fingerprint, canExecute: hasPermissionForSession(session, 'portal.write') },
      { headers: NO_STORE }
    )
  } catch (error) {
    if (error instanceof AcpRemoveRejectedError) return rejectedResponse(error)
    return toClientError(error, {
      fallback: 'Failed to preview the advanced connector policy removal',
      logPrefix: 'ACP Remove',
    })
  }
}

function httpStatusFor(result: AcpRemoveResult): number {
  if (result.outcome === 'completed') return 200
  // Some writes landed, or may have; the body records exactly which.
  if (result.outcome === 'partial' || result.outcome === 'unknown') return 207
  const upstream = result.items.find((item) => item.upstreamStatus !== undefined)?.upstreamStatus
  return upstream === 400 || upstream === 403 || upstream === 404 || upstream === 409 ? upstream : 502
}

const OUTCOME_ERRORS: Record<Exclude<AcpRemoveResult['outcome'], 'completed'>, string> = {
  failed: 'Power Platform rejected the removal. Nothing was changed.',
  partial: 'Advanced connector policies were only partly removed. Review the results before trying again.',
  unknown: 'The removal may or may not have been applied. Check the policies before trying again.',
}

/**
 * The provider outcome is already settled when this runs, so a lost audit
 * write is reported alongside that outcome rather than replacing it.
 */
async function recordAudit(write: () => Promise<void>): Promise<boolean> {
  try {
    await write()
    return true
  } catch (error) {
    logger.error('[ACP Remove] Audit record was not persisted', error)
    return false
  }
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfFailure = requireCsrf(request)
  if (csrfFailure) return csrfFailure

  const body = await request.json().catch(() => null)
  const parsed = ExecuteBodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten() },
      { status: 400 }
    )
  }
  const target = toTarget(parsed.data)
  const baseDetails = {
    upstreamApi: UPSTREAM_API,
    actorRole: getRoleFromSession(session),
    ruleSetId: RULE_SET_ID,
    ...(target.kind === 'group'
      ? { environmentGroupId: target.groupId }
      : { environmentId: target.environmentId }),
  }
  const auditBase = {
    request,
    session,
    operation: AUDIT_OPERATION,
    service: 'PowerPlatform',
    requirePersistence: true,
  } as const

  let outcome: Awaited<ReturnType<typeof executeAcpRemove>>
  try {
    const token = await getPowerPlatformTokenForUser()
    outcome = await executeAcpRemove(
      token,
      getBapTokenForUser,
      target,
      parsed.data.fingerprint,
      parsed.data.acknowledgeOtherScopes
    )
  } catch (error) {
    // Nothing was written: executeAcpRemove performs every read before its
    // first write, and returns (rather than throws) any write failure.
    await recordAudit(() =>
      logSensitiveActionFailure({
        ...auditBase,
        targetType: target.kind === 'group' ? 'environmentGroup' : 'environment',
        targetId: target.kind === 'group' ? target.groupId : target.environmentId,
        error,
        details: {
          ...baseDetails,
          reason: error instanceof AcpRemoveRejectedError ? error.reason : 'preflight_failed',
        },
      })
    )
    if (error instanceof AcpRemoveRejectedError) return rejectedResponse(error)
    return toClientError(error, {
      fallback: 'Failed to remove the advanced connector policy',
      logPrefix: 'ACP Remove',
    })
  }

  const { plan, result } = outcome
  const removedCount = result.items.filter((item) => item.status === 'removed').length
  const auditItem = (item: AcpRemoveItemResult) => {
    const itemBase = {
      ...auditBase,
      targetType: 'ruleBasedPolicy',
      targetId: item.policyId,
      details: {
        ...baseDetails,
        policyId: item.policyId,
        status: item.status,
        upstreamStatus: item.upstreamStatus,
        requestedCount: plan.policies.length,
        affectedCount: removedCount,
      },
    }
    if (item.status === 'removed') return logSensitiveActionSuccess(itemBase)
    if (item.status === 'failed') {
      return logSensitiveActionFailure({ ...itemBase, error: { statusCode: item.upstreamStatus } })
    }
    return logSensitiveActionOutcome({ ...itemBase, resultStatus: 'unknown' })
  }
  const audited = await Promise.all(result.items.map((item) => recordAudit(() => auditItem(item))))
  const auditRecorded = audited.every(Boolean)

  const cacheRefreshed =
    result.outcome === 'failed' ? true : await invalidateCacheScope(ACP_LIST_CACHE_PREFIX, session)

  return NextResponse.json(
    {
      ...(result.outcome === 'completed' ? {} : { error: OUTCOME_ERRORS[result.outcome] }),
      plan,
      result,
      auditRecorded,
      cacheRefreshed,
    },
    { status: httpStatusFor(result), headers: NO_STORE }
  )
}
