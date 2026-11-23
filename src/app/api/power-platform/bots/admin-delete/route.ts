import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission, requireCsrf } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getServerTokens } from '@/lib/getServerToken'
import { createLogger } from '@/lib/logger'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { BotAdminDeleteSchema } from '@/lib/schemas/power-platform-admin'
import {
  logSensitiveActionSuccess,
  logSensitiveActionFailure,
  logSensitiveActionOutcome,
} from '@/lib/securityAudit'

const log = createLogger('[Bot Admin Delete]')

/**
 * Power Platform Copilot Studio Admin Delete API
 *
 * Deletes a Copilot Studio agent using the official Power Platform Admin API
 * (api.powerplatform.com). This is the documented, supported replacement for
 * the older Dataverse PvaDeleteBot action; it also removes the associated
 * Microsoft Entra Agent ID / app registration where applicable.
 *
 * Reference: https://learn.microsoft.com/en-us/microsoft-copilot-studio/admin-api-delete
 *
 * Endpoint:
 *   DELETE https://api.powerplatform.com/copilotstudio/environments/{envId}/bots/{botId}/api/botAdminOperations?api-version=1
 *
 * Auth:
 *   - Delegated user token via OBO
 *   - Scope: https://api.powerplatform.com/.default
 *   - App registration must have CopilotStudio.AdminActions.Invoke (Power Platform API)
 *   - Caller must hold Global / AI / Power Platform admin role
 *
 * @route POST /api/power-platform/bots/admin-delete
 * @body  { botId: string, environmentId: string }
 */
export const runtime = 'nodejs'
export const maxDuration = 60

const UPSTREAM_TIMEOUT_MS = 55_000
const RETRYABLE_STATUSES = new Set([408, 502, 503, 504])

async function callDelete(apiUrl: string, ppToken: string): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS)
  try {
    return await fetch(apiUrl, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${ppToken}`, Accept: 'application/json' },
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
  }
}

export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(req)
  if (csrfDenied) return csrfDenied

  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const parsed = BotAdminDeleteSchema.safeParse(rawBody)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid agent delete request', issues: parsed.error.issues },
      { status: 400 },
    )
  }
  const { botId, environmentId } = parsed.data

  const { accessToken, idToken, refreshToken } = await getServerTokens()

  // The agent and its Entra Agent ID registration are destroyed by this call,
  // so every exit path below records an outcome.
  const auditBase = {
    request: req,
    session,
    operation: 'copilot_studio_agent_delete',
    service: 'power-platform',
    targetType: 'copilotStudioAgent',
    targetId: botId,
  } as const
  const auditDetails = { botId, environmentId }

  if (!accessToken && !idToken && !refreshToken) {
    await logSensitiveActionFailure({
      ...auditBase,
      error: { statusCode: 401, message: 'No user tokens available' },
      details: auditDetails,
    })
    return NextResponse.json(
      { error: 'No user tokens available — sign in required', requiresAuth: true },
      { status: 401 },
    )
  }

  let ppToken: string | null = null
  try {
    ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken,
    })
  } catch (tokenError) {
    const message = tokenError instanceof Error ? tokenError.message : 'Unknown error'
    await logSensitiveActionFailure({ ...auditBase, error: tokenError, details: auditDetails })
    if (message.includes('AADSTS65001') || message.includes('has not consented')) {
      return NextResponse.json(
        {
          error: 'Admin consent required for Power Platform API',
          details:
            'The app registration requires CopilotStudio.AdminActions.Invoke (Power Platform API) granted with admin consent.',
          consentRequired: true,
        },
        { status: 403 },
      )
    }
    return toClientError(tokenError, { fallback: 'Failed to acquire Power Platform API token', status: 500 })
  }

  if (!ppToken) {
    await logSensitiveActionFailure({
      ...auditBase,
      error: { statusCode: 500, message: 'Failed to acquire Power Platform API token' },
      details: auditDetails,
    })
    return NextResponse.json(
      { error: 'Failed to acquire Power Platform API token' },
      { status: 500 },
    )
  }

  const apiUrl =
    `https://api.powerplatform.com/copilotstudio/environments/${encodeURIComponent(environmentId)}` +
    `/bots/${encodeURIComponent(botId)}/api/botAdminOperations?api-version=1`

  let response: Response
  let retried = false
  try {
    response = await callDelete(apiUrl, ppToken)
    if (RETRYABLE_STATUSES.has(response.status)) {
      log.warn('Upstream returned a transient status; retrying the delete once', { status: response.status })
      await response.body?.cancel().catch(() => undefined)
      retried = true
      await new Promise((r) => setTimeout(r, 1500))
      response = await callDelete(apiUrl, ppToken)
    }
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError'
    log.error('Network error calling the Power Platform API', err)
    // A timeout or reset is not proof the delete did not happen upstream, so
    // the attempt is recorded as an unknown outcome rather than a failure.
    await logSensitiveActionOutcome({
      ...auditBase,
      resultStatus: 'unknown',
      details: { ...auditDetails, indeterminate: true },
    })
    if (aborted) {
      return NextResponse.json(
        {
          error:
            'Delete request timed out waiting for the Power Platform API. The agent may still be deleting in the background — refresh in a minute to confirm.',
          upstreamTimeout: true,
          operationUnconfirmed: true,
        },
        { status: 504 },
      )
    }
    return toClientError(err, {
      fallback:
        'The delete result could not be confirmed. Refresh the agent list to check whether the agent still exists before trying again.',
      extra: { operationUnconfirmed: true },
      status: 502,
      logPrefix: 'Bot Admin Delete',
    })
  }

  if (response.status === 204 || response.ok) {
    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
    return NextResponse.json({ success: true, message: 'Bot deleted successfully' })
  }

  // The body is never read into a log or a response: it can echo record details.
  const status = response.status
  await response.body?.cancel().catch(() => undefined)
  log.warn('Power Platform API rejected the agent delete', { status, retried })

  if (RETRYABLE_STATUSES.has(status)) {
    // Both attempts ended in a transient error; either may have been applied.
    await logSensitiveActionOutcome({
      ...auditBase,
      resultStatus: 'unknown',
      details: { ...auditDetails, upstreamStatus: status, indeterminate: true },
    })
    return NextResponse.json(
      {
        error:
          'The Power Platform API returned a transient error (' +
          status +
          '). The deletion may still complete in the background — refresh the agent list in a minute to confirm. If the agent is still present, try again.',
        upstreamTransient: true,
        operationUnconfirmed: true,
      },
      { status },
    )
  }

  if (status === 404 && retried) {
    // The first attempt failed transiently and the retry found nothing left to
    // delete, so the agent is gone but this request cannot claim the credit.
    await logSensitiveActionOutcome({
      ...auditBase,
      resultStatus: 'unknown',
      details: { ...auditDetails, upstreamStatus: status, indeterminate: true },
    })
    return NextResponse.json(
      {
        error:
          'The first delete attempt failed with a transient error and the agent no longer exists. Portal 360 cannot confirm that this request removed it. Refresh the agent list to confirm.',
        operationUnconfirmed: true,
      },
      { status: 409 },
    )
  }

  // Every remaining branch is a definite failed delete; the upstream reports
  // them as status codes rather than thrown errors.
  await logSensitiveActionFailure({
    ...auditBase,
    error: { statusCode: status },
    details: auditDetails,
  })

  if (status === 401 || status === 403) {
    let friendly = 'Authentication failed or insufficient permissions.'
    if (status === 403) {
      friendly +=
        ' Caller must hold Global tenant administrator, AI administrator, or Power Platform administrator role.'
    }
    return NextResponse.json(
      { error: friendly, requiresAuth: status === 401, permissionError: status === 403 },
      { status },
    )
  }

  if (status === 404) {
    return NextResponse.json(
      { error: 'The agent was not found in this environment. It may already have been deleted.' },
      { status },
    )
  }

  return NextResponse.json(
    {
      error:
        `The Power Platform API rejected the delete (HTTP ${status}). ` +
        'This API deletes only Agent Builder agents; delete other agents from Copilot Studio.',
    },
    { status },
  )
}
