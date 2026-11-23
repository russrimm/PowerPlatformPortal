import type { NextRequest } from 'next/server'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken';
import { getServerTokens } from '@/lib/getServerToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { parseJsonBody } from '@/lib/parseBody'
import { EnvironmentBackupSchema, EnvironmentIdParamsSchema } from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { logger } from '@/lib/logger'

const isDevelopment = process.env.NODE_ENV === 'development';

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * POST /api/power-platform/environments/[environmentId]/backup
 * 
 * Creates a backup of the specified environment
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/environmentmanagement/environment-backup/create-environment-backup
 * 
 * Endpoint: POST https://api.powerplatform.com/environmentmanagement/environments/{environmentId}/backups?api-version=2022-03-01-preview
 * 
 * Request Body:
 * {
 *   "label": "optional-backup-label"
 * }
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ environmentId: string }> }) {
  // Verify authentication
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

    const { value: body, error: bodyError } = await parseJsonBody(request, EnvironmentBackupSchema)
    if (bodyError) return bodyError

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const token = await getPowerPlatformDelegatedToken({ userAccessToken: accessToken, userIdToken: idToken, refreshToken })

    if (!token) {
      return Response.json({ error: 'Failed to obtain Power Platform token' }, { status: 500 })
    }

    // Generate correlation ID for tracking
    const correlationId = `backup-env-${environmentId}-${Date.now()}`

    // Build request body with optional label
    const requestBody: Record<string, unknown> = {}
    if (body.label) {
      requestBody.label = body.label
    }

    const auditBase = {
      request,
      session,
      operation: 'power_platform.environment.backup_create',
      service: 'power-platform' as const,
      targetType: 'environment',
      targetId: environmentId,
    }
    // The backup label is operator free text, so record only whether one was given.
    const auditDetails = { correlationId, hasLabel: Boolean(requestBody.label) }

    // Create environment backup
    const apiUrl = `https://api.powerplatform.com/environmentmanagement/environments/${environmentId}/backups?api-version=2022-03-01-preview`
    
    if (isDevelopment) {
      logger.debug(`[Create Environment Backup] Creating backup for environment: ${environmentId}`)
      if (requestBody.label) {
        logger.debug(`[Create Environment Backup] Label: ${requestBody.label}`)
      }
    }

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

    try {
      data = responseText ? JSON.parse(responseText) : {}
    } catch (parseError) {
      console.error('[Create Environment Backup] Failed to parse response:', parseError)
      data = { rawResponse: responseText }
    }

    if (!response.ok) {
      console.error(`[Create Environment Backup] Failed:`, {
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
          error: 'Failed to create environment backup',
          status: response.status,
          details: data 
        },
        { status: response.status }
      )
    }

    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })

    if (isDevelopment) {
      logger.debug('[Create Environment Backup] Successfully created backup')
      logger.debug('[Create Environment Backup] Response:', data)
    }

    return Response.json({
      success: true,
      data,
      label: data.label,
      backupId: data.id,
      backupPointDateTime: data.backupPointDateTime,
      backupExpiryDateTime: data.backupExpiryDateTime,
      message: 'Environment backup created successfully'
    })

  } catch (error) {
    console.error('[Create Environment Backup] Error:', error)
    await logSensitiveActionFailure({
      request,
      session,
      operation: 'power_platform.environment.backup_create',
      service: 'power-platform',
      targetType: 'environment',
      error,
    })
    return toClientError(error, { fallback: 'Internal server error' })
  }
}
