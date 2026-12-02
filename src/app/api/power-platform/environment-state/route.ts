import type { NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { getServerTokens } from '@/lib/getServerToken'
import { toClientErrorResponse } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { EnvironmentStateBodySchema } from '@/lib/schemas/power-platform-writes'

export const runtime = 'nodejs'

/**
 * Enable or disable a Power Platform environment
 * POST /api/power-platform/environment-state
 * 
 * Request body:
 * {
 *   environmentId: string,
 *   action: 'enable' | 'disable',
 *   reason: string (optional)
 * }
 * 
 * API Reference:
 * - Enable: https://learn.microsoft.com/en-us/rest/api/power-platform/environmentmanagement/environment-state/enable-environment
 * - Disable: https://learn.microsoft.com/en-us/rest/api/power-platform/environmentmanagement/environment-state/disable-environment
 */
export async function POST(req: NextRequest) {
  // Get session and validate authentication FIRST
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  // Disabling an environment takes every app, flow and Dataverse row in it
  // offline for all of its users.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  // The action is only known after the body is parsed, so the operation name
  // and details are hoisted to keep the outer catch useful.
  let operation = 'power-platform.environment.state_change'
  let auditDetails: Record<string, unknown> = {}
  let targetId: string | undefined

  const auditBase = {
    request: req,
    session,
    service: 'power-platform' as const,
    targetType: 'power-platform-environment',
  }

  try {
    const parsedBody = EnvironmentStateBodySchema.safeParse(await req.json().catch(() => null))
    if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)
    const { environmentId, action, reason, disableCode } = parsedBody.data

    // Get Power Platform token
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken,
    })
    if (!ppToken) {
      await logSensitiveActionFailure({
        ...auditBase,
        operation,
        error: { statusCode: 401, message: 'Failed to get Power Platform token' },
      })
      return new Response(JSON.stringify({ error: 'Failed to get Power Platform token' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // Enable and disable are opposite decisions, so they are separate
    // operations rather than one operation with an `action` field.
    operation = action === 'enable'
      ? 'power-platform.environment.enable'
      : 'power-platform.environment.disable'
    targetId = String(environmentId)
    auditDetails = {
      environmentId: String(environmentId),
      action: String(action),
      // Fixed Microsoft enum naming the justification class for taking the
      // environment offline. `reason` on enable is admin-authored free text and
      // is deliberately not recorded.
      ...(action === 'disable' ? { disableCode: String(disableCode) } : {}),
    }

    // Build API URL
    const apiVersion = '2022-03-01-preview'
    const endpoint = action === 'enable' ? 'Enable' : 'Disable'
    const url = `https://api.powerplatform.com/environmentmanagement/environments/${environmentId}/${endpoint}?api-version=${apiVersion}`

    logger.debug(`[Environment State] ${action === 'enable' ? 'Enabling' : 'Disabling'} environment:`, environmentId)
    logger.debug(`[Environment State] API URL:`, url)

    // Make API request with correct body format
    // Based on error messages, disable requires: { reason: <enum-value> }
    // The enum values are: NoValidLicense, SuspendedLicense, TrialExpiration, 
    // UserRequested, InstanceStateUpdated, InactivityThreshold, OperationsInitiated,
    // EnvironmentLifecycleOperation, EnvironmentLoadManagement, TenantPolicyEvaluation,
    // ViralOnlyCleanup, EnterprisePolicyUnhealthy
    const requestBody = action === 'disable' 
      ? { 
          reason: disableCode || 'UserRequested'
        }
      : {
          reason: reason || 'Enabled via Power Platform Portal'
        }

    logger.debug(`[Environment State] Request body:`, requestBody)

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${ppToken}`,
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(requestBody)
    })

    logger.debug(`[Environment State] Response status:`, response.status)

    // Handle response
    if (!response.ok) {
      const errorText = await response.text()
      let errorMessage = `Failed to ${action} environment`
      let errorDetails = null
      
      console.error(`[Environment State] Error response:`, errorText)
      
      try {
        const errorJson = JSON.parse(errorText)
        errorMessage = errorJson.error?.message || errorJson.message || errorMessage
        errorDetails = errorJson.error || errorJson
      } catch {
        errorMessage = errorText || errorMessage
      }

      console.error(`[Environment State] Error ${action === 'enable' ? 'enabling' : 'disabling'} environment:`, errorMessage)

      // The Power Platform API reports a rejected state change as a status
      // code, not a throw.
      await logSensitiveActionFailure({
        ...auditBase,
        operation,
        targetId,
        error: { statusCode: response.status, message: String(errorMessage).substring(0, 200) },
        details: auditDetails,
      })

      return new Response(JSON.stringify({ 
        error: errorMessage,
        details: errorDetails,
        status: response.status,
        environmentId
      }), {
        status: response.status,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // API returns 202 Accepted for async operations
    const result = response.status === 202 ? 
      { success: true, message: `Environment ${action} request accepted. This operation may take several minutes to complete.` } :
      await response.json()

    logger.debug(`[Environment State] Successfully ${action === 'enable' ? 'enabled' : 'disabled'} environment:`, environmentId)

    // 202 means accepted, not applied — the record captures the request, which
    // is the actor-attributable event.
    await logSensitiveActionSuccess({
      ...auditBase,
      operation,
      targetId,
      details: { ...auditDetails, statusCode: response.status },
    })

    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })

  } catch (error) {
    console.error('[Environment State] Error:', error)
    await logSensitiveActionFailure({
      ...auditBase,
      operation,
      targetId,
      error,
      details: auditDetails,
    })
    return toClientErrorResponse(error, { fallback: "Request failed", status: 500 })
  }
}
