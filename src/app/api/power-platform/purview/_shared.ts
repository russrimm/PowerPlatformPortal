import { NextResponse } from 'next/server'
import type { Session } from 'next-auth'

import { requireAccountTenantId } from '@/lib/accountTenant'
import { UNAUTHORIZED_RESPONSE, requirePermission, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { TenantAccessError, authorizeTenant } from '@/lib/dal/authorized-tenant'
import { parseAccountKey, type AccountTarget } from '@/lib/power-platform/purview/validation'

export const NO_STORE = { 'Cache-Control': 'private, no-store' } as const

const WRONG_TENANT_MESSAGE =
  'Microsoft Purview reads the organization you signed in with. Switch to that organization to use it.'

/**
 * Shared entry guard: session first, then the portal permission, then the
 * selected tenant. Delegated Purview tokens always belong to the account's own
 * organization, so a different selected tenant is refused rather than read with
 * the wrong identity.
 */
export async function authorizePurviewRequest(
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
    return { response: purviewErrorResponse(error, 'Purview') }
  }
  return { session }
}

export function invalidRequest(issues?: unknown): NextResponse {
  return NextResponse.json(
    { error: 'Invalid request', ...(issues ? { issues } : {}) },
    { status: 400, headers: NO_STORE },
  )
}

/** Resolves the browser's account key, or a 400 response when it is not an allowed Purview endpoint. */
export function resolveAccount(value: unknown): { target: AccountTarget } | { response: NextResponse } {
  const target = parseAccountKey(value ?? 'tenant')
  if (!target) {
    return {
      response: NextResponse.json(
        { error: 'The account must be the tenant endpoint or a *.purview.azure.com account name.' },
        { status: 400, headers: NO_STORE },
      ),
    }
  }
  return { target }
}

/**
 * Maps every failure to a client-safe body. A missing delegated grant becomes a
 * 401 flagged `consentRequired` with a short vetted detail; raw upstream text
 * never leaves the server.
 */
export function purviewErrorResponse(error: unknown, logPrefix: string): NextResponse {
  if (error instanceof TenantAccessError) {
    return NextResponse.json(
      { error: error.status === 401 ? 'Unauthorized' : 'You do not have access to this tenant.' },
      { status: error.status, headers: NO_STORE },
    )
  }
  const response = toClientError(error, { fallback: 'Failed to load Microsoft Purview data', logPrefix })
  response.headers.set('Cache-Control', NO_STORE['Cache-Control'])
  return response
}
