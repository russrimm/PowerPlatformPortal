import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { buildEnvApiHost } from '@/lib/power-platform/env-host'
import { AppQuarantineSchema } from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { toClientError } from '@/lib/api-errors'

/**
 * Power Apps Canvas App Quarantine (Block/Unblock)
 *
 * Sets quarantine state for a canvas app using the environment-specific Power Apps API.
 * API: POST https://{envApiHost}/powerapps/apps/{appName}/setAppQuarantineState?api-version=1
 *
 * Environment host format:
 *   Strip dashes from GUID → first 30 hex chars + "." + last 2 hex chars + ".environment.api.powerplatform.com"
 *   e.g. "18571ae9-2db1-e2fc-97ef-2398a6944c06" → "18571ae92db1e2fc97ef2398a6944c.06.environment.api.powerplatform.com"
 *
 * @route POST /api/power-platform/apps/quarantine
 * @body {string} appName   - The app name/GUID (used as path segment)
 * @body {string} environmentId - The Power Platform environment GUID (with or without dashes)
 * @body {boolean} block    - true = quarantine (block), false = unquarantine (unblock)
 */

export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  // Power Platform enforces the caller's own admin role on the delegated
  // token; this portal permission additionally keeps read-only portal roles
  // from blocking apps.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = AppQuarantineSchema.safeParse(rawBody)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid app quarantine request', issues: parsed.error.issues },
      { status: 400 }
    )
  }

  const { appName, environmentId, block } = parsed.data

  let envApiHost: string
  try {
    envApiHost = buildEnvApiHost(environmentId)
  } catch (e) {
    return toClientError(e, { fallback: 'Invalid environmentId', status: 400, logPrefix: 'App Quarantine' })
  }

  const auditBase = {
    request: req,
    session,
    operation: block ? 'power_apps_app_quarantine' : 'power_apps_app_unquarantine',
    service: 'power-platform',
    targetType: 'powerApp',
    targetId: appName,
  } as const
  const auditDetails = { appName, environmentId, quarantined: block }

  try {
    const ppToken = await getPowerPlatformTokenForUser()
    if (!ppToken) {
      await logSensitiveActionFailure({
        ...auditBase,
        error: { statusCode: 401, message: 'Failed to acquire Power Platform token' },
        details: auditDetails,
      })
      return NextResponse.json(
        { error: 'Failed to acquire Power Platform token', requiresAuth: true },
        { status: 401 }
      )
    }

    const quarantineStatus = block ? 'Quarantined' : 'Unquarantined'
    const apiUrl = `https://${envApiHost}/powerapps/apps/${encodeURIComponent(appName)}/setAppQuarantineState?api-version=1`

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ppToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ quarantineStatus }),
    })

    if (!response.ok) {
      const errorText = await response.text()
      let errorMessage = `Power Apps API error ${response.status}`
      try {
        const parsed = JSON.parse(errorText)
        errorMessage = parsed?.error?.message || parsed?.message || errorMessage
      } catch {
        if (errorText) errorMessage = errorText
      }

      if (response.status === 401 || response.status === 403) {
        await logSensitiveActionFailure({
          ...auditBase,
          error: { statusCode: response.status, message: errorMessage.substring(0, 200) },
          details: auditDetails,
        })
        return NextResponse.json(
          { error: `Permission denied: ${errorMessage}. Quarantine requires the Power Platform Administrator or Environment Admin role.` },
          { status: response.status }
        )
      }
      // The upstream failure arrives as a status code rather than a thrown
      // error, so the catch below never sees it.
      await logSensitiveActionFailure({
        ...auditBase,
        error: { statusCode: response.status, message: errorMessage.substring(0, 200) },
        details: auditDetails,
      })
      return NextResponse.json({ error: errorMessage }, { status: response.status })
    }

    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })

    return NextResponse.json({
      success: true,
      quarantineStatus,
      appName,
      environmentId,
    })
  } catch (e) {
    await logSensitiveActionFailure({ ...auditBase, error: e, details: auditDetails })
    return toClientError(e, { fallback: 'Failed to update app quarantine state', logPrefix: 'PP App Quarantine' })
  }
}
