import type { NextRequest } from 'next/server'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { getServerTokens } from '@/lib/getServerToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientErrorResponse } from '@/lib/api-errors'
import {
  EnvironmentIdParamsSchema,
  EnvironmentDeleteQuerySchema,
} from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { logger } from '@/lib/logger'

const ENV_DELETE_UPSTREAM = 'powerplatform/environmentmanagement/environments/{id}'
const ENV_DELETE_OPERATION = 'PowerPlatformEnvironmentDelete'

export const runtime = 'nodejs'

/**
 * DELETE /api/power-platform/environments/[environmentId]/delete
 * 
 * Deletes a Power Platform environment by ID.
 * 
 * Microsoft Documentation:
 * https://learn.microsoft.com/en-us/rest/api/power-platform/environmentmanagement/environments/delete-environment-by-id
 * 
 * DELETE https://api.powerplatform.com/environmentmanagement/environments/{environmentId}?api-version=2022-03-01-preview
 * 
 * Optional query parameters:
 * - ValidateOnly: Boolean flag indicating to validate instead of executing the delete operation
 * 
 * Returns 200 OK on success
 */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ environmentId: string }> }) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let envId: string | undefined

  try {
    // Check if user has permission to delete
    const userRole = String(session.user?.role ?? '')
    if (userRole === 'readonly' || userRole === 'viewer') {
      return new Response(JSON.stringify({ error: 'Permission denied: Read-only users cannot delete environments' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const parsedParams = EnvironmentIdParamsSchema.safeParse(await params)
    if (!parsedParams.success) {
      return new Response(
        JSON.stringify({ error: 'Invalid environment ID', issues: parsedParams.error.issues }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      )
    }
    const { environmentId } = parsedParams.data
    envId = environmentId

    const parsedQuery = EnvironmentDeleteQuerySchema.safeParse(
      Object.fromEntries(new URL(request.url).searchParams),
    )
    if (!parsedQuery.success) {
      return new Response(
        JSON.stringify({ error: 'Invalid query parameters', issues: parsedQuery.error.issues }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      )
    }
    // Preserves the original `=== 'true'` semantics: anything else, including an
    // absent parameter, means really delete.
    const validateOnly = parsedQuery.data.ValidateOnly === 'true'

    logger.debug(`[Delete Environment] Deleting environment: ${environmentId}`)

    // Get tokens from server-side store
    const tokens = await getServerTokens();
    if (!tokens) {
      console.error('[Delete Environment] Failed to retrieve tokens')
      return new Response(JSON.stringify({ error: 'Failed to retrieve tokens' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // Get delegated Power Platform token
    const ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: tokens.accessToken,
      userIdToken: tokens.idToken,
      refreshToken: tokens.refreshToken,
    })
    if (!ppToken) {
      console.error('[Delete Environment] Failed to get Power Platform token')
      return new Response(JSON.stringify({ error: 'Failed to obtain Power Platform token' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // Build API URL
    const apiUrl = `https://api.powerplatform.com/environmentmanagement/environments/${encodeURIComponent(environmentId)}?api-version=2022-03-01-preview${validateOnly ? '&ValidateOnly=true' : ''}`

    logger.debug(`[Delete Environment] Calling API: ${apiUrl}`)

    // Call Power Platform API
    const response = await fetch(apiUrl, {
      method: 'DELETE',
      headers: {
        'Authorization': `Bearer ${ppToken}`,
        'Accept': 'application/json',
        'Content-Type': 'application/json',
      },
    })

    const responseText = await response.text()
    logger.debug(`[Delete Environment] Response status: ${response.status}`)
    logger.debug(`[Delete Environment] Response body: ${responseText.substring(0, 500)}`)

    if (!response.ok) {
      console.error(`[Delete Environment] API error: ${response.status} ${response.statusText}`)
      await logSensitiveActionFailure({
        request,
        session,
        operation: ENV_DELETE_OPERATION,
        service: 'PowerPlatform',
        targetType: 'powerPlatformEnvironment',
        targetId: environmentId,
        error: { statusCode: response.status },
        details: {
          upstreamApi: ENV_DELETE_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: response.status,
          action: validateOnly ? 'validateOnly' : 'delete',
        },
      })
      return new Response(JSON.stringify({
        error: `Failed to delete environment: ${response.statusText}`,
        details: responseText,
        status: response.status,
      }), {
        status: response.status,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // Parse response if JSON, otherwise return text
    let data
    try {
      data = responseText ? JSON.parse(responseText) : { success: true }
    } catch {
      data = { success: true, message: responseText }
    }

    // Deleting an environment destroys every app, flow, and Dataverse database
    // inside it. This is the single most destructive Power Platform action the
    // portal exposes, so it must always be attributable.
    await logSensitiveActionSuccess({
      request,
      session,
      operation: ENV_DELETE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'powerPlatformEnvironment',
      targetId: environmentId,
      details: {
        upstreamApi: ENV_DELETE_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: response.status,
        action: validateOnly ? 'validateOnly' : 'delete',
      },
    })

    return new Response(JSON.stringify(data), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error) {
    console.error('[Delete Environment] Error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: ENV_DELETE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'powerPlatformEnvironment',
      targetId: envId,
      error,
      details: {
        upstreamApi: ENV_DELETE_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    return toClientErrorResponse(error, { fallback: "Internal server error", status: 500 })
  }
}
