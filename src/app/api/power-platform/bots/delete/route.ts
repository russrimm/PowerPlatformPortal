import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission, requireCsrf } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { BotDeleteSchema } from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { toClientError } from '@/lib/api-errors'
import { createLogger } from '@/lib/logger'

const log = createLogger('[Bot Delete API]')

/**
 * Power Platform Copilot Studio Bot Delete API
 *
 * Deletes a Copilot Studio agent using the Dataverse Web API PvaDeleteBot action.
 * The `tag=deprovisionbotondelete` parameter triggers full deprovisioning/cleanup.
 *
 * @route POST /api/power-platform/bots/delete
 * @body {string} botId - The bot GUID
 * @body {string} instanceUrl - The Dataverse environment instance URL (e.g. https://org5e15fdde.crm.dynamics.com)
 */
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

  // botId is interpolated into the Dataverse action path below, so it must
  // normalize to a bare GUID -- otherwise a caller could append path or query
  // segments and redirect the call to a different Dataverse action.
  const parsed = BotDeleteSchema.safeParse(rawBody)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid agent delete request', issues: parsed.error.issues },
      { status: 400 },
    )
  }
  const { botId: cleanBotId, instanceUrl } = parsed.data

  const auditBase = {
    request: req,
    session,
    operation: 'copilot_studio.bot.delete',
    service: 'power-platform' as const,
    targetType: 'copilot_studio_bot',
    targetId: cleanBotId,
  }
  const auditDetails = { instanceHost: new URL(instanceUrl).hostname }
  let requestSent = false

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) {
      return NextResponse.json(
        { error: 'Failed to acquire Dataverse token', requiresAuth: true },
        { status: 401 }
      )
    }

    const base = instanceUrl.replace(/\/+$/, '')
    const apiUrl = `${base}/api/data/v9.2/bots(${cleanBotId})/Microsoft.Dynamics.CRM.PvaDeleteBot?tag=deprovisionbotondelete`

    requestSent = true
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        Accept: 'application/json',
      },
      body: '{}',
    })

    if (!response.ok) {
      // The body can echo record details, so only its status and error code are
      // used; neither the body nor any text from it is logged or returned.
      const errorText = await response.text().catch(() => '')
      let upstreamCode: string | undefined
      try {
        const code = (JSON.parse(errorText) as { error?: { code?: unknown } })?.error?.code
        if (typeof code === 'string') upstreamCode = code
      } catch {
        // not a Dataverse error envelope
      }
      log.warn('Dataverse rejected the agent delete', { status: response.status, code: upstreamCode })

      await logSensitiveActionFailure({
        ...auditBase,
        error: new Error(`Upstream returned ${response.status}`),
        // A 5xx can follow a partly applied deprovision, so it is not proof the agent still exists.
        details: { ...auditDetails, upstreamStatus: response.status, indeterminate: response.status >= 500 },
      })

      if (response.status === 401) {
        return NextResponse.json(
          { error: 'Dataverse did not accept the sign-in for this environment. Sign in again and retry.', requiresAuth: true },
          { status: 401 }
        )
      }
      if (response.status === 403) {
        return NextResponse.json(
          { error: 'You do not have permission to delete this agent in the environment.', permissionError: true },
          { status: 403 }
        )
      }

      // 0x80040265 = agent is a managed solution component — cannot be deleted directly
      if (response.status === 400 && upstreamCode === '0x80040265') {
        return NextResponse.json(
          {
            error:
              'This agent cannot be deleted because it is part of a managed solution. To delete it, remove it from the solution first or uninstall the managed solution.',
            code: upstreamCode,
          },
          { status: 422 }
        )
      }

      return NextResponse.json(
        {
          error:
            response.status >= 500
              ? `Dataverse returned an error (${response.status}) while deleting the agent. Refresh the agent list to confirm whether it was deleted before trying again.`
              : `Dataverse rejected the delete request (${response.status}).`,
        },
        { status: response.status }
      )
    }

    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })

    return NextResponse.json({ success: true, message: 'Bot deleted successfully' })
  } catch (error) {
    // A failure before the request was sent leaves the agent untouched; after
    // that (timeout, reset) the delete may still have been applied.
    await logSensitiveActionFailure({ ...auditBase, error, details: { ...auditDetails, indeterminate: requestSent } })
    return toClientError(error, {
      fallback: requestSent
        ? 'The delete result could not be confirmed. Refresh the agent list to check whether the agent still exists before trying again.'
        : 'Could not delete the agent',
      extra: { operationUnconfirmed: requestSent },
      status: 500,
      logPrefix: 'Bot Delete API',
    })
  }
}
