import { NextRequest, NextResponse } from 'next/server'
import { ZodError } from 'zod'

import { requireCsrf, requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import {
  claimHitlReviewRequest,
  completeHitlReviewRequest,
  getHitlClaimState,
  getHitlReviewRequest,
  hitlStoreErrorResponse,
  releaseHitlReviewRequest,
} from '@/lib/hitl-store'
import { assertHitlNotificationUrl, HitlResponseSchema } from '@/lib/schemas/hitl'
import { logSensitiveAction } from '@/lib/securityAudit'
import { GUID_RE } from '@/lib/validators'
import { getActiveTenantId } from '@/lib/dal/tenant-context'
import { requireTenantPermission } from '@/lib/rbac/tenant-rbac'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const permissionResponse = requirePermission(session, 'portal.write')
  if (permissionResponse) return permissionResponse

  const csrfResponse = requireCsrf(request)
  if (csrfResponse) return csrfResponse

  const { id } = await params
  if (!id || !GUID_RE.test(id)) {
    return NextResponse.json({ error: 'Invalid id (must be a GUID)' }, { status: 400 })
  }
  const tenantId = await getActiveTenantId()
  const tenantDenied = await requireTenantPermission(session, tenantId, 'portal.write')
  if (tenantDenied) return tenantDenied
  let record: Awaited<ReturnType<typeof getHitlReviewRequest>>
  try {
    record = await getHitlReviewRequest(tenantId, id)
  } catch (error) {
    return hitlStoreErrorResponse(error) ?? toClientError(error, {
      fallback: 'Failed to load human review request',
      logPrefix: 'HITL',
    })
  }
  if (!record) {
    return NextResponse.json({ error: 'Human review request not found' }, { status: 404 })
  }

  const claimState = getHitlClaimState(record)
  const recoveringExpiredClaim = claimState === 'expired'
  if (claimState === 'terminal' || claimState === 'active') {
    await logSensitiveAction({
      request,
      session,
      operation: 'hitl.request.respond',
      service: 'power-platform',
      resultStatus: 'failure',
      targetType: 'human-review-request',
      targetId: record.id,
      details: { reason: claimState === 'terminal' ? 'already-completed' : 'claim-active' },
    })
    return NextResponse.json(
      {
        error: claimState === 'terminal'
          ? 'Human review request has already been completed'
          : 'Human review request is already being processed',
      },
      { status: 409 },
    )
  }

  const actorEmail = session.user?.email?.trim().toLowerCase() ?? null
  if (record.assignedTo && record.assignedTo.trim().toLowerCase() !== actorEmail) {
    return NextResponse.json({ error: 'This review request is assigned to another approver' }, { status: 403 })
  }

  // An expired claim means the earlier callback outcome is unknown. Recovery
  // needs a fresh, explicit reviewer submission and is flagged in audit and
  // response; it is never replayed automatically.
  const recoveryDetails = recoveringExpiredClaim
    ? { recoveredExpiredClaim: true, priorCallbackOutcome: 'unknown' }
    : {}

  let claimAcquired = false
  let callbackDelivered = false
  try {
    const parsed = HitlResponseSchema.parse(await request.json())
    const claimedRecord = await claimHitlReviewRequest(tenantId, record.id, actorEmail)
    if (!claimedRecord) {
      await logSensitiveAction({
        request,
        session,
        operation: 'hitl.request.respond',
        service: 'power-platform',
        resultStatus: 'failure',
        targetType: 'human-review-request',
        targetId: record.id,
        details: { reason: 'claim-conflict', ...recoveryDetails },
      })
      return NextResponse.json({ error: 'Human review request is already being processed' }, { status: 409 })
    }
    claimAcquired = true

    const respondedAt = new Date().toISOString()
    const response = {
      ...(parsed.response ?? {}),
      decision: parsed.decision,
      responseText: parsed.responseText,
      respondedBy: actorEmail,
      respondedAt,
    }

    const callbackUrl = assertHitlNotificationUrl(claimedRecord.notificationUrl)
    const callbackResponse = await fetch(callbackUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        id: record.id,
        status: parsed.decision,
        response,
        responseText: parsed.responseText,
        respondedAt,
      }),
    })

    if (!callbackResponse.ok) {
      await releaseHitlReviewRequest(tenantId, record.id, actorEmail)
      claimAcquired = false
      await logSensitiveAction({
        request,
        session,
        operation: 'hitl.request.respond',
        service: 'power-platform',
        resultStatus: 'failure',
        targetType: 'human-review-request',
        targetId: record.id,
        details: {
          action: parsed.decision,
          upstreamStatus: callbackResponse.status,
          ...recoveryDetails,
        },
      })
      return NextResponse.json(
        { error: 'Power Platform callback failed', status: callbackResponse.status },
        { status: 502 },
      )
    }

    callbackDelivered = true
    const completed = await completeHitlReviewRequest({
      tenantId,
      id: record.id,
      decision: parsed.decision,
      responseText: parsed.responseText,
      response,
      respondedBy: actorEmail,
    })
    claimAcquired = false
    if (!completed) {
      return NextResponse.json({ error: 'Human review request completion conflicted' }, { status: 409 })
    }

    await logSensitiveAction({
      request,
      session,
      operation: 'hitl.request.respond',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'human-review-request',
      targetId: record.id,
      details: {
        action: parsed.decision,
        upstreamStatus: callbackResponse.status,
        ...recoveryDetails,
      },
    })

    return NextResponse.json(
      recoveringExpiredClaim ? { request: completed, recoveredExpiredClaim: true } : { request: completed },
    )
  } catch (error) {
    // After a delivered callback the claim must stay held: releasing it would let
    // a second reviewer resend the decision. Its lease expires on its own.
    if (claimAcquired && !callbackDelivered) {
      await releaseHitlReviewRequest(tenantId, record.id, actorEmail)
    }
    if (error instanceof ZodError) {
      return NextResponse.json({ error: 'Invalid human review response', issues: error.issues }, { status: 400 })
    }

    console.error('[HITL] Failed to complete review request:', error)
    await logSensitiveAction({
      request,
      session,
      operation: 'hitl.request.respond',
      service: 'power-platform',
      resultStatus: 'failure',
      targetType: 'human-review-request',
      targetId: record.id,
      details: recoveryDetails,
    })
    return hitlStoreErrorResponse(error) ?? NextResponse.json({ error: 'Failed to complete review request' }, { status: 500 })
  }
}