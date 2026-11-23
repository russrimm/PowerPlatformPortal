import type { NextRequest } from 'next/server'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { getServerTokens } from '@/lib/getServerToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { GUID_RE } from '@/lib/validators'

/**
 * POST /api/power-platform/environments/[environmentId]/failover
 * 
 * Performs a force failover operation on a Power Platform environment.
 * This is a disaster recovery operation that triggers failover to a secondary geo-redundant region.
 * 
 * WARNING: This is a disruptive operation that:
 * - Makes the environment temporarily unavailable
 * - May result in loss of in-progress transactions
 * - Should only be used in disaster recovery scenarios
 * 
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/environmentmanagement/failover/perform-force-failover
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ environmentId: string }> }) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let auditTargetId = 'unknown'
  let auditCorrelationId: string | undefined

  try {
    const resolvedParams = await params
    const environmentId = resolvedParams?.environmentId
    if (!environmentId || !GUID_RE.test(environmentId)) {
      return Response.json({ error: 'Invalid environmentId (must be a GUID)' }, { status: 400 })
    }
    auditTargetId = environmentId

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken,
    })
    if (!ppToken) {
      return Response.json({ error: 'Failed to acquire Power Platform token' }, { status: 500 })
    }

    const correlationId = `failover-env-${environmentId}-${Date.now()}`
    auditCorrelationId = correlationId
    const auditBase = {
      request,
      session,
      operation: 'power_platform.environment.failover',
      service: 'power-platform' as const,
      targetType: 'environment',
      targetId: environmentId,
    }

    // Call Microsoft's force failover API
    // API: POST https://api.powerplatform.com/environmentmanagement/environments/{environmentId}/failover?api-version=2022-03-01-preview
    const apiUrl = `https://api.powerplatform.com/environmentmanagement/environments/${encodeURIComponent(environmentId)}/failover?api-version=2022-03-01-preview`

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ppToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-ms-client-request-id': correlationId,
      },
    })

    const data = await response.json().catch(() => ({}))

    if (!response.ok) {
      console.error('[Force Failover] API error:', {
        status: response.status,
        statusText: response.statusText,
        environmentId,
        error: data,
      })

      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${response.status}`),
        details: { correlationId, upstreamStatus: response.status },
      })

      // Return appropriate error message
      if (response.status === 404) {
        return Response.json({ 
          error: 'Environment not found or force failover not available for this environment' 
        }, { status: 404 })
      } else if (response.status === 403) {
        return Response.json({ 
          error: 'Insufficient permissions to perform force failover' 
        }, { status: 403 })
      } else if (response.status === 429) {
        return Response.json({ 
          error: 'Too many requests. Please wait before retrying.' 
        }, { status: 429 })
      } else {
        return Response.json({ 
          error: data.error?.message || 'Force failover operation failed' 
        }, { status: response.status })
      }
    }

    await logSensitiveActionSuccess({ ...auditBase, details: { correlationId } })

    // Success - return operation details
    return Response.json({
      success: true,
      message: 'Force failover initiated successfully',
      environmentId,
      operation: data
    })

  } catch (error) {
    console.error('[Force Failover] Unexpected error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'power_platform.environment.failover',
      service: 'power-platform',
      targetType: 'environment',
      targetId: auditTargetId,
      error,
      details: { correlationId: auditCorrelationId },
    })
    return toClientError(error, { fallback: "Internal server error during force failover operation", status: 500 })
  }
}
