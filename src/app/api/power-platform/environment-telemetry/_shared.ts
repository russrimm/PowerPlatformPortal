import { NextResponse } from 'next/server'
import type { Session } from 'next-auth'

import { requireAccountTenantId } from '@/lib/accountTenant'
import { APP_INSIGHTS_ACCESS_MESSAGE, AppInsightsAccessError } from '@/lib/appInsightsQuery'
import { UNAUTHORIZED_RESPONSE, requirePermission, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { TenantAccessError, authorizeTenant } from '@/lib/dal/authorized-tenant'
import { TelemetryRequestError } from '@/lib/power-platform/environment-telemetry/service.server'
import { TelemetrySourceError } from '@/lib/power-platform/environment-telemetry/sources.server'

export const NO_STORE = { 'Cache-Control': 'private, no-store' } as const

const WRONG_TENANT_MESSAGE =
  'Environment telemetry reads the organization you signed in with. Switch to that organization to use it.'

/**
 * Shared entry guard: session first, then the portal permission, then the
 * selected tenant. Delegated tokens always belong to the account's own
 * organization, so a different selected tenant is refused rather than read
 * with the wrong identity.
 */
export async function authorizeTelemetryRequest(
  options: { beforeAuthorization?: () => NextResponse | null } = {},
): Promise<{ session: Session } | { response: NextResponse }> {
  const session = await verifyAuth()
  if (!session) return { response: UNAUTHORIZED_RESPONSE() }

  const early = options.beforeAuthorization?.()
  if (early) return { response: early }

  const denied = requirePermission(session, 'portal.read')
  if (denied) return { response: denied }

  try {
    const tenant = await authorizeTenant('portal.read')
    const accountTenantId = await requireAccountTenantId()
    if (tenant.tenantId.toLowerCase() !== accountTenantId.toLowerCase()) {
      return { response: NextResponse.json({ error: WRONG_TENANT_MESSAGE }, { status: 409, headers: NO_STORE }) }
    }
  } catch (error) {
    return { response: telemetryErrorResponse(error, 'Environment Telemetry') }
  }
  return { session }
}

/** Maps every failure to a client-safe body; raw upstream text never leaves the server. */
export function telemetryErrorResponse(error: unknown, logPrefix: string): NextResponse {
  if (error instanceof TenantAccessError) {
    return NextResponse.json(
      { error: error.status === 401 ? 'Unauthorized' : 'You do not have access to this tenant.' },
      { status: error.status, headers: NO_STORE },
    )
  }
  if (error instanceof TelemetryRequestError) {
    return NextResponse.json({ error: error.message }, { status: error.status, headers: NO_STORE })
  }
  if (error instanceof TelemetrySourceError) {
    console.error(`[${logPrefix}] ${error.kind}:`, error.message)
    return NextResponse.json(
      { error: error.message },
      { status: error.kind === 'forbidden' ? 403 : 502, headers: NO_STORE },
    )
  }

  const response = error instanceof AppInsightsAccessError
    ? toClientError(error, { fallback: APP_INSIGHTS_ACCESS_MESSAGE, extra: { permissionError: true }, logPrefix })
    : toClientError(error, { fallback: 'Failed to load environment telemetry', logPrefix })
  response.headers.set('Cache-Control', NO_STORE['Cache-Control'])
  return response
}
