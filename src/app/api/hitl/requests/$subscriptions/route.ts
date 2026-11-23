import { NextRequest, NextResponse } from 'next/server'
import { ZodError } from 'zod'

import { requireCsrf, requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { createHitlReviewRequest, hitlStoreErrorResponse, isHitlConnectorAuthorized } from '@/lib/hitl-store'
import { resolveHitlTenantId } from '@/lib/hitl-tenant'
import { HitlSubscriptionBodySchema } from '@/lib/schemas/hitl'
import { logSensitiveAction } from '@/lib/securityAudit'
import { requireTenantPermission } from '@/lib/rbac/tenant-rbac'

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  const connectorAuthorized = isHitlConnectorAuthorized(request)
  if (!session && !connectorAuthorized) return UNAUTHORIZED_RESPONSE()

  if (session && !connectorAuthorized) {
    const permissionResponse = requirePermission(session, 'portal.write')
    if (permissionResponse) return permissionResponse

    const csrfResponse = requireCsrf(request)
    if (csrfResponse) return csrfResponse
  }

  try {
    const parsed = HitlSubscriptionBodySchema.parse(await request.json())
    const tenantId = await resolveHitlTenantId(request, session)
    if (session && !connectorAuthorized) {
      const tenantDenied = await requireTenantPermission(session, tenantId, 'portal.write')
      if (tenantDenied) return tenantDenied
    }
    const review = await createHitlReviewRequest({
      tenantId,
      notificationUrl: parsed.notificationUrl,
      title: parsed.body.title,
      message: parsed.body.message,
      assignedTo: parsed.body.assignedTo,
      inputs: parsed.body.inputs,
      metadata: parsed.body.metadata,
    })

    await logSensitiveAction({
      request,
      session,
      operation: 'hitl.request.create',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'human-review-request',
      targetId: review.id,
      tenantId,
      actorId: connectorAuthorized ? 'hitl-connector' : undefined,
      details: { action: connectorAuthorized ? 'connector' : 'portal' },
    })

    return NextResponse.json({ id: review.id, status: review.status }, { status: 201 })
  } catch (error) {
    if (error instanceof ZodError) {
      return NextResponse.json({ error: 'Invalid human review request', issues: error.issues }, { status: 400 })
    }

    console.error('[HITL] Failed to create review request:', error)
    await logSensitiveAction({
      request,
      session,
      operation: 'hitl.request.create',
      service: 'power-platform',
      resultStatus: 'failure',
      targetType: 'human-review-request',
    })
    return hitlStoreErrorResponse(error) ?? NextResponse.json({ error: 'Failed to create review request' }, { status: 500 })
  }
}