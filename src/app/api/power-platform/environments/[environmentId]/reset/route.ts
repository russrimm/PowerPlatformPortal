import type { NextRequest } from 'next/server'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken';
import { getServerTokens } from '@/lib/getServerToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import {
  EnvironmentGuidParamsSchema,
  EnvironmentResetSchema,
} from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * POST /api/power-platform/environments/[environmentId]/reset
 *
 * Resets an environment to a clean state (removes all customizations and data).
 * This is a DESTRUCTIVE operation and cannot be undone.
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/environmentmanagement/environment-reset/reset-environment
 *
 * Endpoint: POST https://api.powerplatform.com/environmentmanagement/environments/{environmentId}/reset?api-version=2022-03-01-preview
 *
 * Request Body:
 * {
 *   "currency": { "code": "USD" },            // optional: override currency
 *   "language": { "name": "English" },         // optional: override language
 *   "templates": ["D365_Sales"]                // optional: solution templates to install
 * }
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ environmentId: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  try {
    const parsedParams = EnvironmentGuidParamsSchema.safeParse(await params)
    if (!parsedParams.success) {
      return Response.json(
        { error: 'Invalid environmentId (must be a GUID)', issues: parsedParams.error.issues },
        { status: 400 },
      )
    }
    const { environmentId } = parsedParams.data

    const parsedBody = EnvironmentResetSchema.safeParse(await request.json().catch(() => ({})))
    if (!parsedBody.success) {
      return Response.json(
        { error: 'Invalid reset request', issues: parsedBody.error.issues },
        { status: 400 },
      )
    }
    const body = parsedBody.data

    // Optional override fields — pass through if provided, otherwise use environment defaults
    const requestBody: Record<string, unknown> = {}
    if (body.currency) requestBody.currency = body.currency
    if (body.language) requestBody.language = body.language
    if (body.templates && body.templates.length > 0) requestBody.templates = body.templates

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const token = await getPowerPlatformDelegatedToken({ userAccessToken: accessToken, userIdToken: idToken, refreshToken })

    if (!token) {
      return Response.json({ error: 'Failed to obtain Power Platform token' }, { status: 500 })
    }

    const correlationId = `reset-env-${environmentId}-${Date.now()}`
    const auditBase = {
      request,
      session,
      operation: 'power_platform.environment.reset',
      service: 'power-platform' as const,
      targetType: 'environment',
      targetId: environmentId,
    }
    // Record which override fields were supplied, never their values.
    const auditDetails = { correlationId, payloadFields: Object.keys(requestBody).sort() }
    const apiUrl = `https://api.powerplatform.com/environmentmanagement/environments/${encodeURIComponent(environmentId)}/reset?api-version=2022-03-01-preview`

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'x-ms-client-request-id': correlationId,
        'x-ms-correlation-id': correlationId,
      },
      body: JSON.stringify(requestBody),
    })

    const responseText = await response.text()
    let data
    try { data = responseText ? JSON.parse(responseText) : {} } catch { data = { rawResponse: responseText } }

    if (!response.ok) {
      console.error('[Reset Environment] Failed:', { status: response.status, data })
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${response.status}`),
        details: { ...auditDetails, upstreamStatus: response.status },
      })
      return Response.json(
        { error: data?.error?.message || 'Failed to reset environment', status: response.status, details: data },
        { status: response.status }
      )
    }

    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })

    return Response.json({
      success: true,
      data,
      operationId: data.id || data.operationId,
      status: data.status,
      message: 'Environment reset initiated successfully'
    })

  } catch (error) {
    console.error('[Reset Environment] Error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'power_platform.environment.reset',
      service: 'power-platform',
      targetType: 'environment',
      error,
    })
    return toClientError(error, { fallback: 'Internal server error' })
  }
}
