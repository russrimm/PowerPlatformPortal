/**
 * Power Automate Cloud Flow Delete
 *
 * Deletes a cloud flow via the legacy Power Automate API.
 *
 * User scope:  DELETE https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple
 *              /environments/{environmentId}/flows/{flowId}?api-version=2016-11-01
 * Admin scope: DELETE https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple
 *              /scopes/admin/environments/{environmentId}/flows/{flowId}?api-version=2016-11-01
 *
 * The user-scoped endpoint only works when the caller owns the flow. When it
 * returns 401/403/404 we retry using the admin scope, which works for tenant and
 * environment admins even when they are not a flow owner.
 *
 * @route POST /api/power-platform/flows/delete
 */

import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { validateCsrf } from '@/lib/csrf'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerAutomateDelegatedToken } from '@/lib/ppToken'
import { FlowDeleteSchema } from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'

const enableApiLogging = process.env.ENABLE_API_LOGGING === 'true'

function parseUpstreamError(text: string, status: number): string {
  const fallback = `Power Automate API error ${status}`
  try {
    const parsed = JSON.parse(text)
    const message = parsed?.error?.message || parsed?.message || parsed?.error
    if (typeof message === 'string' && message) return message
  } catch {
    if (text) return text.substring(0, 500)
  }
  return fallback
}

export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const csrf = validateCsrf(request)
  if (!csrf.ok) {
    return NextResponse.json(
      { error: 'CSRF validation failed', reason: csrf.reason },
      { status: 403 }
    )
  }

  let rawBody: unknown
  try {
    rawBody = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = FlowDeleteSchema.safeParse(rawBody)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid flow delete request', issues: parsed.error.issues },
      { status: 400 }
    )
  }

  const { environmentId, flowId: cleanFlowId, flowName } = parsed.data

  const { accessToken, idToken, refreshToken } = await getServerTokens()
  if (!accessToken) {
    return NextResponse.json(
      { error: 'No access token available', requiresAuth: true },
      { status: 401 }
    )
  }

  let paToken: string
  try {
    paToken = await getPowerAutomateDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[Flow Delete] Token acquisition failed:', message)
    return NextResponse.json(
      {
        error:
          'Failed to acquire Power Automate token. Sign out and sign in again to re-consent.',
        requiresAuth: true,
      },
      { status: 401 }
    )
  }

  const base = 'https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple'
  const suffix =
    `environments/${encodeURIComponent(environmentId)}` +
    `/flows/${encodeURIComponent(cleanFlowId)}?api-version=2016-11-01`
  const attempts: Array<{ scope: 'user' | 'admin'; url: string }> = [
    { scope: 'user', url: `${base}/${suffix}` },
    { scope: 'admin', url: `${base}/scopes/admin/${suffix}` },
  ]

  logger.debug(
    `[Flow Delete] ${session?.user?.email} deleting flow "${flowName || cleanFlowId}" in environment ${environmentId}`
  )

  let lastStatus = 500
  let lastError = 'Failed to delete flow'

  for (const attempt of attempts) {
    if (enableApiLogging) logger.debug('[Flow Delete] DELETE', attempt.scope, attempt.url)

    const res = await fetch(attempt.url, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${paToken}`,
        Accept: 'application/json',
      },
    })

    if (res.ok || res.status === 204) {
      await logSensitiveActionSuccess({
        request,
        session,
        operation: 'power_automate.flow.delete',
        service: 'power-platform',
        targetType: 'power_automate_flow',
        targetId: cleanFlowId,
        // `scope` records whether the delete succeeded as the flow owner or had
        // to be escalated to the tenant/environment admin endpoint.
        details: { environmentId, scope: attempt.scope },
      })
      return NextResponse.json({
        success: true,
        flowId: cleanFlowId,
        flowName,
        scope: attempt.scope,
      })
    }

    const text = await res.text()
    lastStatus = res.status
    lastError = parseUpstreamError(text, res.status)
    console.error('[Flow Delete] Upstream error', attempt.scope, res.status, lastError)

    // Retry with admin scope only on permission/visibility failures
    if (res.status !== 401 && res.status !== 403 && res.status !== 404) break
  }

  const clientStatus =
    lastStatus === 401 || lastStatus === 403 || lastStatus === 404 ? lastStatus : 500

  await logSensitiveActionFailure({
    request,
    session,
    operation: 'power_automate.flow.delete',
    service: 'power-platform',
    targetType: 'power_automate_flow',
    targetId: cleanFlowId,
    error: new Error(`Upstream returned ${lastStatus}`),
    details: { environmentId, upstreamStatus: lastStatus },
  })

  return toClientError(new Error(`Flow delete failed with upstream status ${lastStatus}`), {
    fallback: 'Failed to delete flow',
    status: clientStatus,
    extra: { status: lastStatus },
    logPrefix: 'Flow Delete',
  })
}
