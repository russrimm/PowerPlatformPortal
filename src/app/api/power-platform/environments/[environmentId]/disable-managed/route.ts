import type { NextRequest } from 'next/server'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken';
import { getServerTokens } from '@/lib/getServerToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { GUID_RE } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'

const isDevelopment = process.env.NODE_ENV === 'development';
const enableApiLogging = process.env.ENABLE_API_LOGGING === 'true';

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * POST /api/power-platform/environments/[environmentId]/disable-managed
 * 
 * Disables managed governance for the specified environment
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/environmentmanagement/environment-managed-governance/disable-managed-environment
 * 
 * Endpoint: POST https://api.powerplatform.com/environmentmanagement/environments/{environmentId}/governancesetting/disablemanaged?api-version=2022-03-01-preview
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ environmentId: string }> }) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  try {
    const resolvedParams = await params
    const environmentId = resolvedParams?.environmentId

    if (!environmentId || !GUID_RE.test(environmentId)) {
      return Response.json({ error: 'Invalid environmentId (must be a GUID)' }, { status: 400 })
    }

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const token = await getPowerPlatformDelegatedToken({ userAccessToken: accessToken, userIdToken: idToken, refreshToken })

    if (!token) {
      return Response.json({ error: 'Failed to obtain Power Platform token' }, { status: 500 })
    }

    // Generate correlation ID for tracking
    const correlationId = `disable-managed-${environmentId}-${Date.now()}`
    const auditBase = {
      request,
      session,
      operation: 'power_platform.environment.managed_disable',
      service: 'power-platform' as const,
      targetType: 'environment',
      targetId: environmentId,
    }
    const auditDetails = { correlationId, managedState: 'disabled' }

    // Disable managed environment
    const apiUrl = `https://api.powerplatform.com/environmentmanagement/environments/${environmentId}/governancesetting/disablemanaged?api-version=2022-03-01-preview`
    
    if (isDevelopment) {
      logger.debug(`[Disable Managed Environment] Disabling managed governance for environment: ${environmentId}`)
    }

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'x-ms-client-request-id': correlationId,
        'x-ms-correlation-id': correlationId,
      },
    })

    const responseText = await response.text()
    let data

    try {
      data = responseText ? JSON.parse(responseText) : {}
    } catch (parseError) {
      console.error('[Disable Managed Environment] Failed to parse response:', parseError)
      data = { rawResponse: responseText }
    }

    if (!response.ok) {
      console.error(`[Disable Managed Environment] Failed:`, {
        status: response.status,
        statusText: response.statusText,
        data
      })

      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${response.status}`),
        details: { ...auditDetails, upstreamStatus: response.status },
      })

      return Response.json(
        { 
          error: 'Failed to disable managed environment',
          status: response.status,
          details: data 
        },
        { status: response.status }
      )
    }

    
    if (isDevelopment) {
      logger.debug('[Disable Managed Environment] Successfully disabled managed governance')
    }    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
    return Response.json({
      success: true,
      data,
      message: 'Managed environment disabled successfully'
    })

  } catch (error) {
    console.error('[Disable Managed Environment] Error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'power_platform.environment.managed_disable',
      service: 'power-platform',
      targetType: 'environment',
      error,
    })
    return toClientError(error, { fallback: "Failed to disable managed environment", status: 500 })
  }
}
