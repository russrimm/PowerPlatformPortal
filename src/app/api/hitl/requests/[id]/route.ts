import { NextRequest, NextResponse } from 'next/server'

import { requireCsrf, requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import {
  cancelHitlReviewRequest,
  hitlStoreErrorResponse,
  isHitlConnectorAuthorized,
} from '@/lib/hitl-store'
import { resolveHitlTenantId } from '@/lib/hitl-tenant'
import { GUID_RE } from '@/lib/validators'
import { requireTenantPermission } from '@/lib/rbac/tenant-rbac'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

const HITL_CANCEL_OPERATION = 'HitlReviewRequestCancel'

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await verifyAuth()
  const connectorAuthorized = isHitlConnectorAuthorized(request)
  if (!session && !connectorAuthorized) return UNAUTHORIZED_RESPONSE()

  if (session && !connectorAuthorized) {
    const permissionResponse = requirePermission(session, 'portal.write')
    if (permissionResponse) return permissionResponse

    const csrfResponse = requireCsrf(request)
    if (csrfResponse) return csrfResponse
  }

  const { id } = await params
  if (!id || !GUID_RE.test(id)) {
    return NextResponse.json({ error: 'Invalid id (must be a GUID)' }, { status: 400 })
  }
  const tenantId = await resolveHitlTenantId(request, session)
  if (session && !connectorAuthorized) {
    const tenantDenied = await requireTenantPermission(session, tenantId, 'portal.write')
    if (tenantDenied) return tenantDenied
  }
  let cancelled: Awaited<ReturnType<typeof cancelHitlReviewRequest>>
  try {
    cancelled = await cancelHitlReviewRequest(tenantId, id, session?.user?.email ?? null)
  } catch (error) {
    const storeResponse = hitlStoreErrorResponse(error)
    if (!storeResponse) throw error
    await logSensitiveActionFailure({
      request,
      session,
      operation: HITL_CANCEL_OPERATION,
      service: 'Portal',
      targetType: 'hitlReviewRequest',
      targetId: id,
      error: { statusCode: storeResponse.status },
      details: { viaConnector: connectorAuthorized, tenantId },
    })
    return storeResponse
  }

  const auditBase = {
    request,
    session,
    operation: HITL_CANCEL_OPERATION,
    service: 'Portal',
    targetType: 'hitlReviewRequest',
    targetId: id,
  } as const
  const auditDetails = {
    actorRole: session ? getRoleFromSession(session) : undefined,
    viaConnector: connectorAuthorized,
    tenantId,
  }
  if (!cancelled) {
    await logSensitiveActionFailure({ ...auditBase, error: { statusCode: 404 }, details: auditDetails })
    return NextResponse.json({ error: 'Human review request not found' }, { status: 404 })
  }

  await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
  return NextResponse.json({ id: cancelled.id, status: cancelled.status })
}