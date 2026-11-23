import type { NextRequest } from 'next/server'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken';
import { getServerTokens } from '@/lib/getServerToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { EnvironmentIdParamsSchema, EnvironmentRestoreSchema } from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * POST /api/power-platform/environments/[environmentId]/restore
 *
 * Restores an environment from a backup point in time.
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/environmentmanagement/environment-backup/restore-environment-backup
 *
 * Endpoint: POST https://api.powerplatform.com/environmentmanagement/environments/{environmentId}/restoreToPointInTime?api-version=2022-03-01-preview
 *
 * Request Body:
 * {
 *   "restorePointDateTime": "2024-01-15T12:00:00Z",   // ISO 8601 datetime from backup
 *   "targetEnvironmentName": "optional-override-name"  // optional
 * }
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ environmentId: string }> }) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  try {
    const resolvedParams = await params
    const parsedParams = EnvironmentIdParamsSchema.safeParse(resolvedParams)
    if (!parsedParams.success) {
      return Response.json({ error: 'Invalid environmentId' }, { status: 400 })
    }
    const { environmentId } = parsedParams.data

    const body = await request.json().catch(() => ({}))
    const parsedBody = EnvironmentRestoreSchema.safeParse(body)

    if (!parsedBody.success) {
      return Response.json({ error: 'restorePointDateTime is required' }, { status: 400 })
    }
    const { restorePointDateTime, targetEnvironmentName } = parsedBody.data

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const token = await getPowerPlatformDelegatedToken({ userAccessToken: accessToken, userIdToken: idToken, refreshToken })

    if (!token) {
      return Response.json({ error: 'Failed to obtain Power Platform token' }, { status: 500 })
    }

    const requestBody: Record<string, unknown> = { restorePointDateTime }
    if (targetEnvironmentName?.trim()) {
      requestBody.targetEnvironmentName = targetEnvironmentName.trim()
    }

    const correlationId = `restore-env-${environmentId}-${Date.now()}`
    const auditBase = {
      request,
      session,
      operation: 'power_platform.environment.restore',
      service: 'power-platform' as const,
      targetType: 'environment',
      targetId: environmentId,
    }
    // The restore point determines which data state the environment is rolled back
    // to, so it is recorded. The target name is operator free text.
    const auditDetails = {
      correlationId,
      restorePointDateTime: String(restorePointDateTime),
      hasTargetEnvironmentName: Boolean(requestBody.targetEnvironmentName),
    }
    const apiUrl = `https://api.powerplatform.com/environmentmanagement/environments/${environmentId}/restoreToPointInTime?api-version=2022-03-01-preview`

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
      console.error('[Restore Environment] Failed:', { status: response.status, data })
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${response.status}`),
        details: { ...auditDetails, upstreamStatus: response.status },
      })
      return Response.json(
        { error: data?.error?.message || 'Failed to restore environment', status: response.status, details: data },
        { status: response.status }
      )
    }

    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })

    return Response.json({
      success: true,
      data,
      operationId: data.id || data.operationId,
      status: data.status,
      message: 'Environment restore initiated successfully'
    })

  } catch (error) {
    console.error('[Restore Environment] Error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'power_platform.environment.restore',
      service: 'power-platform',
      targetType: 'environment',
      error,
    })
    return toClientError(error, { fallback: 'Internal server error' })
  }
}
