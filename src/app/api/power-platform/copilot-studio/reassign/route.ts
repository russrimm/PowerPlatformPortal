import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission, requireCsrf } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { createLogger } from '@/lib/logger'
import { logSensitiveActionSuccess, logSensitiveActionFailure, logSensitiveActionOutcome } from '@/lib/securityAudit'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { CopilotStudioReassignBodySchema } from '@/lib/schemas/power-platform-writes'

const log = createLogger('[Agent Reassign]')

/**
 * POST /api/power-platform/copilot-studio/reassign
 *
 * Reassigns the owner of a Copilot Studio agent to a new AAD user.
 *
 * Request body:
 *   { environmentId: string; botId: string; newOwnerAadUserId: string }
 *
 * Calls:
 *   POST https://api.powerplatform.com/copilotstudio/environments/{EnvironmentId}/bots/{BotId}/api/botAdminOperations/reassign?api-version=2024-10-01
 *
 * Docs: https://learn.microsoft.com/en-us/rest/api/power-platform/copilotstudio/bots/reassign-copilot-agent
 *
 * Required scope: https://api.powerplatform.com/.default
 * The signed-in user needs the Global, AI, Power Platform, or Environment
 * administrator role. Classic chatbots are not supported (HTTP 405).
 */

// The client-credentials constants that used to sit here were dead: the route
// calls getPowerPlatformTokenForUser(), so the transfer runs as the signed-in
// admin. They only served to read a client secret into module scope.

export async function POST(req: NextRequest) {
  // Verify authentication FIRST
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  // Transferring ownership hands the new owner full control of the agent and
  // everything its connections reach, so it is not a read-tier operation.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(req)
  if (csrfDenied) return csrfDenied

  const parsedBody = CopilotStudioReassignBodySchema.safeParse(await req.json().catch(() => null))
  if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)

  const { environmentId, botId, newOwnerAadUserId } = parsedBody.data

  const auditBase = {
    request: req,
    session,
    operation: 'copilot_studio_agent_reassign',
    service: 'power-platform',
    targetType: 'copilotStudioAgent',
    targetId: botId,
  } as const
  const auditDetails = { environmentId, botId, newOwnerId: newOwnerAadUserId }

  let token: string | null
  try {
    token = await getPowerPlatformTokenForUser()
  } catch (error) {
    // A consent or sign-in gap surfaces as 401 reauth_required instead of an unhandled 500.
    await logSensitiveActionFailure({ ...auditBase, error, details: auditDetails })
    return toClientError(error, {
      fallback: 'Failed to acquire a Power Platform API token',
      status: 502,
      logPrefix: 'Agent Reassign',
    })
  }
  if (!token) {
    await logSensitiveActionFailure({
      ...auditBase,
      error: { statusCode: 502, message: 'Failed to acquire Power Platform API token' },
      details: auditDetails,
    })
    return NextResponse.json(
      { error: 'Failed to acquire a Power Platform API token. Sign out and back in, then try again.' },
      { status: 502 }
    )
  }

  const url =
    `https://api.powerplatform.com/copilotstudio/environments/${encodeURIComponent(environmentId)}` +
    `/bots/${encodeURIComponent(botId)}/api/botAdminOperations/reassign?api-version=2024-10-01`

  let ppRes: Response
  try {
    ppRes = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ NewOwnerAadUserId: newOwnerAadUserId }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch (error) {
    // A transport-level failure (DNS, TLS, timeout, reset) would otherwise escape
    // this handler uncaught and leave no record of the attempted transfer. The
    // request may have reached the service, so the outcome is unknown, not failed.
    log.error('Reassign request did not complete', error)
    await logSensitiveActionOutcome({
      ...auditBase,
      resultStatus: 'unknown',
      details: { ...auditDetails, indeterminate: true },
    })
    return NextResponse.json(
      {
        error:
          'The ownership change could not be confirmed. Check the agent owner in Copilot Studio before trying again.',
        operationUnconfirmed: true,
      },
      { status: 502 }
    )
  }

  // The documented success is 204 No Content.
  if (ppRes.ok) {
    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
    return NextResponse.json({ success: true })
  }

  // The body can echo request details, so only the status is used.
  const status = ppRes.status
  await ppRes.body?.cancel().catch(() => undefined)
  log.warn('Power Platform API rejected the reassignment', { status })

  // Every remaining branch is a rejected transfer. The upstream failure arrives
  // as a status code rather than a thrown error, so the catch above never fires
  // for these and each has to be recorded here.
  await logSensitiveActionFailure({
    ...auditBase,
    error: { statusCode: status },
    details: { ...auditDetails, indeterminate: status >= 500 },
  })

  if (status === 400) {
    return NextResponse.json(
      { error: 'The Power Platform API rejected the request. Check that the new owner is a user in this tenant.' },
      { status: 400 }
    )
  }
  if (status === 403 || status === 401) {
    return NextResponse.json(
      {
        error:
          'Permission denied. Reassigning ownership requires the Global, AI, Power Platform, or Environment administrator role.',
        permissionError: true,
      },
      { status: 403 }
    )
  }
  if (status === 405) {
    return NextResponse.json(
      { error: 'Reassigning ownership is not supported for classic chatbots.' },
      { status: 422 }
    )
  }
  if (status === 404) {
    return NextResponse.json({ error: 'The agent was not found in this environment.' }, { status: 404 })
  }

  return NextResponse.json(
    {
      error:
        status >= 500
          ? `The Power Platform API returned an error (${status}). Check the agent owner in Copilot Studio before trying again.`
          : `The Power Platform API rejected the request (HTTP ${status}).`,
    },
    { status: status >= 400 && status < 600 ? status : 502 }
  )
}
