import { NextRequest, NextResponse } from 'next/server'

import { requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { getActiveTenantId } from '@/lib/dal/tenant-context'
import { toClientError } from '@/lib/api-errors'
import { hitlStoreErrorResponse, listHitlReviewRequests, type HitlStatus } from '@/lib/hitl-store'
import { requireTenantPermission } from '@/lib/rbac/tenant-rbac'

const VALID_STATUSES = new Set<HitlStatus>([
  'pending',
  'responding',
  'approved',
  'rejected',
  'needs-info',
  'cancelled',
])

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const permissionResponse = requirePermission(session, 'portal.read')
  if (permissionResponse) return permissionResponse
  const tenantId = await getActiveTenantId()
  const tenantDenied = await requireTenantPermission(session, tenantId, 'portal.read')
  if (tenantDenied) return tenantDenied

  const status = request.nextUrl.searchParams.get('status')
  const scenario = request.nextUrl.searchParams.get('scenario') ?? undefined
  const normalizedStatus = status && VALID_STATUSES.has(status as HitlStatus)
    ? (status as HitlStatus)
    : undefined

  try {
    const requests = await listHitlReviewRequests(tenantId, { status: normalizedStatus, scenario })
    return NextResponse.json({ requests })
  } catch (error) {
    return hitlStoreErrorResponse(error) ?? toClientError(error, {
      fallback: 'Failed to load human review requests',
      logPrefix: 'HITL',
    })
  }
}