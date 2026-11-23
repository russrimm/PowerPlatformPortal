// GET  /api/power-platform/governance/advanced-connector-policies/copy
//      Preview copying one environment group's policy rule sets and connector
//      action restrictions onto another group. Read-only.
// POST /api/power-platform/governance/advanced-connector-policies/copy
//      Apply a previewed copy. The request must carry the preview fingerprint;
//      if either policy changed since the preview, the copy is refused.
//
// Upstream (Power Platform API, api-version 2024-10-01, delegated):
//   GET   /governance/ruleBasedPolicies/environmentGroups/{groupId}/assignments
//   GET   /governance/ruleBasedPolicies/{policyId}
//   GET   /governance/ruleBasedPolicies/{policyId}/assignments
//   POST  /governance/ruleBasedPolicies                        (target has no policy)
//   POST  /governance/ruleBasedPolicies/{policyId}/environmentGroups/{groupId}/assignments
//   PATCH /governance/ruleBasedPolicies/{policyId}             (rule sets, then connector actions)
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
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { logger } from '@/lib/logger'
import type { AcpCopyResult } from '@/lib/power-platform/acpCopy'
import {
  AcpCopyRejectedError,
  executeAcpCopy,
  loadAcpCopyPlan,
} from '@/lib/power-platform/acpCopy.server'
import { getRoleFromSession } from '@/lib/rbac'
import { GuidSchema } from '@/lib/schemas/primitives'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Must match the read cache prefix in ../route.ts. */
const ACP_LIST_CACHE_PREFIX = 'pp:advanced-connector-policies'
const AUDIT_OPERATION = 'PowerPlatformAdvancedConnectorPolicyCopy'
const UPSTREAM_API = 'powerplatform/governance/ruleBasedPolicies'

const GroupIdSchema = GuidSchema.transform((value) => value.toLowerCase())
const ScopeSchema = z.enum(['all', 'connectors'])
const DIFFERENT_GROUPS = {
  message: 'Source and target environment groups must differ',
  path: ['targetGroupId'],
}

const PreviewQuerySchema = z
  .object({ sourceGroupId: GroupIdSchema, targetGroupId: GroupIdSchema, scope: ScopeSchema })
  .strict()
  .refine((value) => value.sourceGroupId !== value.targetGroupId, DIFFERENT_GROUPS)

const ExecuteBodySchema = z
  .object({
    sourceGroupId: GroupIdSchema,
    targetGroupId: GroupIdSchema,
    scope: ScopeSchema,
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/, 'Expected a preview fingerprint'),
  })
  .strict()
  .refine((value) => value.sourceGroupId !== value.targetGroupId, DIFFERENT_GROUPS)

const NO_STORE = { 'Cache-Control': 'no-store' }

function rejectedResponse(error: AcpCopyRejectedError) {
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
    const { plan, fingerprint } = await loadAcpCopyPlan(token, parsed.data)
    return NextResponse.json(
      { plan, fingerprint, canExecute: hasPermissionForSession(session, 'portal.write') },
      { headers: NO_STORE }
    )
  } catch (error) {
    if (error instanceof AcpCopyRejectedError) return rejectedResponse(error)
    return toClientError(error, {
      fallback: 'Failed to preview the policy copy',
      logPrefix: 'ACP Copy',
    })
  }
}

function httpStatusFor(result: AcpCopyResult): number {
  if (result.outcome === 'completed') return 200
  // Some writes landed, or may have; the body records exactly which.
  if (result.outcome === 'partial' || result.outcome === 'unknown') return 207
  const upstream = result.steps.at(-1)?.upstreamStatus
  return upstream === 400 || upstream === 403 || upstream === 404 || upstream === 409 ? upstream : 502
}

const OUTCOME_ERRORS: Record<Exclude<AcpCopyResult['outcome'], 'completed'>, string> = {
  failed: 'Power Platform rejected the copy. Nothing was changed.',
  partial: 'The copy was only partly applied. Review the target policy before trying again.',
  unknown: 'The copy may or may not have been applied. Check the target policy before trying again.',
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
    logger.error('[ACP Copy] Audit record was not persisted', error)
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
  const { fingerprint, ...copyRequest } = parsed.data

  const auditBase = {
    request,
    session,
    operation: AUDIT_OPERATION,
    service: 'PowerPlatform',
    targetType: 'environmentGroup',
    targetId: copyRequest.targetGroupId,
    requirePersistence: true,
  } as const
  const baseDetails = {
    upstreamApi: UPSTREAM_API,
    actorRole: getRoleFromSession(session),
    sourceEnvironmentGroupId: copyRequest.sourceGroupId,
    environmentGroupId: copyRequest.targetGroupId,
  }

  let outcome: Awaited<ReturnType<typeof executeAcpCopy>>
  try {
    const token = await getPowerPlatformTokenForUser()
    outcome = await executeAcpCopy(token, copyRequest, fingerprint)
  } catch (error) {
    // Nothing was written: executeAcpCopy performs every read before its first
    // write, and returns (rather than throws) any write failure.
    await recordAudit(() =>
      logSensitiveActionFailure({
        ...auditBase,
        error,
        details: {
          ...baseDetails,
          reason: error instanceof AcpCopyRejectedError ? error.reason : 'preflight_failed',
        },
      })
    )
    if (error instanceof AcpCopyRejectedError) return rejectedResponse(error)
    return toClientError(error, { fallback: 'Failed to copy the policy', logPrefix: 'ACP Copy' })
  }

  const { plan, result } = outcome
  const details = {
    ...baseDetails,
    sourcePolicyId: plan.source.policyId,
    policyId: result.targetPolicyId ?? undefined,
    ruleSetId: result.ruleSetsCopied,
    mode: plan.mode,
    status: result.outcome,
    overwritten: plan.ruleSetsReplaced.length > 0,
    appliedCount: result.actionsUpdated.length,
    failedCount: result.verification.mismatches.length,
  }
  const auditRecorded = await recordAudit(() =>
    result.outcome === 'completed'
      ? logSensitiveActionSuccess({ ...auditBase, details })
      : logSensitiveActionFailure({
          ...auditBase,
          error: { statusCode: result.steps.at(-1)?.upstreamStatus },
          details,
        })
  )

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
