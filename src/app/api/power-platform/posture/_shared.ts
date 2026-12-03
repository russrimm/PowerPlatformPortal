import { NextResponse } from 'next/server'

import {
  UNAUTHORIZED_RESPONSE,
  hasPermissionForSession,
  requirePermission,
  verifyAuth,
} from '@/lib/api-auth'
import { tenantAccessErrorBody } from '@/lib/accessErrors'
import { toClientError } from '@/lib/api-errors'
import { TenantAccessError, authorizeTenant } from '@/lib/dal/authorized-tenant'
import type { PostureContext } from '@/lib/power-platform/posture.server'

export const NO_STORE = { 'Cache-Control': 'private, no-store' }

/**
 * Shared entry guard for the posture routes: a session first, then the portal
 * permission, then the selected tenant. `run` may return a `Response` to answer
 * directly; anything else is sent as JSON.
 */
export async function handlePostureRequest(
  run: (context: PostureContext) => Promise<unknown>,
): Promise<Response> {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  try {
    const tenant = await authorizeTenant('portal.read')
    const result = await run({
      tenantId: tenant.tenantId,
      session,
      canViewAudit: hasPermissionForSession(session, 'audit.view'),
    })
    return result instanceof Response ? result : NextResponse.json(result, { headers: NO_STORE })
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
