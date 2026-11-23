import type { NextRequest } from 'next/server'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken';
import { getServerTokens } from '@/lib/getServerToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { EnvironmentCopySchema, EnvironmentIdParamsSchema } from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * POST /api/power-platform/environments/[environmentId]/copy
 *
 * Copies an environment to an existing target environment.
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/environmentmanagement/environment-copy/copy-environment
 *
 * Endpoint: POST https://api.powerplatform.com/environmentmanagement/environments/{environmentId}/copy?api-version=2022-03-01-preview
 *
 * Request Body:
 * {
 *   "targetEnvironmentId": "guid-of-target-environment",
 *   "copyType": "MinimalCopy" | "FullCopy",
 *   "skipAuditData": false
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
    const parsedBody = EnvironmentCopySchema.safeParse(body)

    if (!parsedBody.success) {
      const invalidFields = new Set(parsedBody.error.issues.map(issue => issue.path[0]))
      if (invalidFields.has('targetEnvironmentId')) {
        return Response.json({ error: 'targetEnvironmentId is required' }, { status: 400 })
      }
      if (invalidFields.has('copyType')) {
        return Response.json({ error: 'copyType must be one of: MinimalCopy, FullCopy' }, { status: 400 })
      }
      return Response.json({ error: 'targetEnvironmentId is required' }, { status: 400 })
    }
    const { targetEnvironmentId, copyType, skipAuditData } = parsedBody.data

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const token = await getPowerPlatformDelegatedToken({ userAccessToken: accessToken, userIdToken: idToken, refreshToken })

    if (!token) {
      return Response.json({ error: 'Failed to obtain Power Platform token' }, { status: 500 })
    }

    const requestBody = { targetEnvironmentId, copyType, skipAuditData }

    const correlationId = `copy-env-${environmentId}-${Date.now()}`
    const auditBase = {
      request,
      session,
      operation: 'power_platform.environment.copy',
      service: 'power-platform' as const,
      targetType: 'environment',
      targetId: environmentId,
    }
    // A copy overwrites the target environment, so the target ID and whether audit
    // history was deliberately skipped are both part of the security decision.
    const auditDetails = { correlationId, targetEnvironmentId, copyType, skipAuditData: Boolean(skipAuditData) }
    const apiUrl = `https://api.powerplatform.com/environmentmanagement/environments/${environmentId}/copy?api-version=2022-03-01-preview`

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
      console.error('[Copy Environment] Failed:', { status: response.status, data })
      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${response.status}`),
        details: { ...auditDetails, upstreamStatus: response.status },
      })
      return Response.json(
        { error: data?.error?.message || 'Failed to copy environment', status: response.status, details: data },
        { status: response.status }
      )
    }

    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })

    return Response.json({
      success: true,
      data,
      operationId: data.id || data.operationId,
      status: data.status,
      message: 'Environment copy initiated successfully'
    })

  } catch (error) {
    console.error('[Copy Environment] Error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'power_platform.environment.copy',
      service: 'power-platform',
      targetType: 'environment',
      error,
    })
    return toClientError(error, { fallback: 'Internal server error' })
  }
}
