import type { NextRequest } from 'next/server'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { getServerTokens } from '@/lib/getServerToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import {
  EnvironmentApplyAdminRoleSchema,
  EnvironmentIdParamsSchema,
} from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionFailure, logSensitiveActionSuccess } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'

export const runtime = 'nodejs'

const AUDIT_SERVICE = 'Power Platform'
const AUDIT_TARGET_TYPE = 'environmentAdminRole'

/**
 * POST /api/power-platform/environments/[environmentId]/apply-admin-role
 * 
 * Apply an admin role to a user in a Power Platform environment
 * Uses Power Platform User Management API
 * 
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/usermanagement/users/apply-admin-role
 * 
 * Request Body:
 * {
 *   "userId": "string" // User email or principal name
 * }
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ environmentId: string }> }) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  // `environmentId` and `userId` are read outside the try block so the failure
  // record can still name the environment and grantee if anything below throws.
  const parsedParams = EnvironmentIdParamsSchema.safeParse(await params)
  if (!parsedParams.success) {
    return Response.json({ error: 'Invalid environmentId' }, { status: 400 })
  }
  const { environmentId } = parsedParams.data
  let userId: string | undefined

  try {
    const body = await request.json().catch(() => null)
    const parsedBody = EnvironmentApplyAdminRoleSchema.safeParse(body)
    if (!parsedBody.success) {
      return Response.json({ error: 'userId is required' }, { status: 400 })
    }
    userId = parsedBody.data.userId

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const token = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken ?? undefined,
      userIdToken: idToken ?? undefined,
      refreshToken: refreshToken ?? undefined,
    })

    if (!token) {
      return Response.json({ error: 'Failed to obtain Power Platform token' }, { status: 500 })
    }

    // Generate correlation ID for tracking
    const correlationId = `apply-admin-role-${environmentId}-${userId}-${Date.now()}`

    // Use Power Platform User Management API to apply admin role
    // Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/usermanagement/users/apply-admin-role
    const apiUrl = `https://api.powerplatform.com/usermanagement/environments/${environmentId}/user/applyAdminRole?api-version=2022-03-01-preview`
    
    logger.debug('[Apply Admin Role] Attempting to apply admin role:', { environmentId, userId, apiUrl })

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'x-ms-client-request-id': correlationId,
        'x-ms-correlation-id': correlationId,
      },
      body: JSON.stringify({ userId })
    })

    const responseText = await response.text()
    let data

    try {
      data = responseText ? JSON.parse(responseText) : {}
    } catch (parseError) {
      console.error('[Apply Admin Role] Failed to parse response:', parseError)
      data = { rawResponse: responseText }
    }

    if (!response.ok) {
      console.error(`[Apply Admin Role] Failed:`, {
        status: response.status,
        statusText: response.statusText,
        data
      })

      await logSensitiveActionFailure({
        request,
        session,
        operation: 'power-platform.environment.apply-admin-role',
        service: AUDIT_SERVICE,
        targetType: AUDIT_TARGET_TYPE,
        targetId: environmentId,
        error: { statusCode: response.status, message: responseText.slice(0, 400) },
        details: { principalId: userId, correlationId },
      })

      return Response.json(
        { 
          error: 'Failed to apply admin role',
          status: response.status,
          details: data 
        },
        { status: response.status }
      )
    }

    logger.debug('[Apply Admin Role] Success:', data)

    // Granting the environment admin role hands the grantee full control of the
    // environment, so both outcomes are recorded. The grantee is a subject
    // identifier, which the audit trail needs in order to answer "who was given
    // admin on this environment, and by whom".
    await logSensitiveActionSuccess({
      request,
      session,
      operation: 'power-platform.environment.apply-admin-role',
      service: AUDIT_SERVICE,
      targetType: AUDIT_TARGET_TYPE,
      targetId: environmentId,
      details: { principalId: userId, correlationId },
    })

    return Response.json({
      success: true,
      message: 'Successfully applied admin role',
      data
    })

  } catch (error) {
    console.error('[Apply Admin Role] Error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'power-platform.environment.apply-admin-role',
      service: AUDIT_SERVICE,
      targetType: AUDIT_TARGET_TYPE,
      targetId: environmentId,
      error,
      details: { principalId: userId },
    })
    return toClientError(error, { fallback: 'Internal server error' })
  }
}
