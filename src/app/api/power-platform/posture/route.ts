import { NextResponse } from 'next/server'

import {
  UNAUTHORIZED_RESPONSE,
  hasPermissionForSession,
  requirePermission,
  verifyAuth,
} from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { TenantAccessError, authorizeTenant } from '@/lib/dal/authorized-tenant'
import { tenantAccessErrorBody } from '@/lib/accessErrors'
import { buildPostureReport } from '@/lib/power-platform/posture.server'

/**
 * GET /api/power-platform/posture
 *
 * A fast summary of tenant posture for the home page. Each signal is loaded
 * independently, so one unavailable source reports its own status instead of
 * failing the response. Drift comes from the latest stored snapshot and never
 * triggers a live collection.
 */

export const runtime = 'nodejs'
export const maxDuration = 30

const NO_STORE = { 'Cache-Control': 'private, no-store' }

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  try {
    const tenant = await authorizeTenant('portal.read')
    const report = await buildPostureReport({
      tenantId: tenant.tenantId,
      session,
      canViewAudit: hasPermissionForSession(session, 'audit.view'),
    })
    return NextResponse.json(report, { headers: NO_STORE })
  } catch (error) {
    if (error instanceof TenantAccessError) {
      return NextResponse.json(
        tenantAccessErrorBody(error, 'You do not have access to this tenant.'),
        { status: error.status, headers: NO_STORE },
      )
    }
    return toClientError(error, {
      fallback: 'Failed to load tenant posture',
      logPrefix: 'Power Platform Posture',
    })
  }
}
