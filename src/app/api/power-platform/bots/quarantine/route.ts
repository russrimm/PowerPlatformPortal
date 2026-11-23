import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission, requireCsrf } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { BotQuarantineSchema, BotQuarantineStatusSchema } from '@/lib/schemas/power-platform-admin'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'

/**
 * Power Platform Copilot Studio Bot Quarantine Management API
 * 
 * Sets or removes quarantine status for a specific bot.
 * 
 * Authentication Reference: https://learn.microsoft.com/en-us/power-platform/admin/security/authenticate-services
 * API References:
 * - Set as quarantined: https://learn.microsoft.com/en-us/rest/api/power-platform/copilotstudio/bots/set-bot-as-quarantined
 * - Set as unquarantined: https://learn.microsoft.com/en-us/rest/api/power-platform/copilotstudio/bots/set-bot-as-unquarantined
 * 
 * @route POST /api/power-platform/bots/quarantine
 * @body {string} botId - The bot GUID
 * @body {string} environmentId - The environment ID
 * @body {boolean} quarantine - True to quarantine, false to unquarantine
 * @returns {Object} Operation result
 */
export async function POST(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(req)
  if (csrfDenied) return csrfDenied

  // Populated once the body is validated; the audit record is written from the
  // catch as well, so these have to survive a mid-handler throw.
  let auditDetails: Record<string, unknown> = {}
  let operation = 'copilot_studio_agent_quarantine'
  let targetId: string | undefined
  let operationAccepted = false
  let confirmedStatus: { isQuarantined: boolean; quarantinedAt: string | null } | undefined

  try {
    const rawBody: unknown = await req.json().catch(() => null)
    const parsed = BotQuarantineSchema.safeParse(rawBody)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid agent quarantine request', issues: parsed.error.issues },
        { status: 400 }
      )
    }

    const { botId, environmentId, quarantine } = parsed.data

    operation = quarantine
      ? 'copilot_studio_agent_quarantine'
      : 'copilot_studio_agent_unquarantine'
    targetId = botId
    auditDetails = { botId, environmentId, quarantined: quarantine }

    // Get Power Platform delegated token
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken
    })

    if (!ppToken) {
      return NextResponse.json(
        { error: 'Failed to acquire Power Platform token', requiresAuth: true },
        { status: 401 }
      )
    }

    // Current Copilot Studio quarantine API shape.
    // https://learn.microsoft.com/en-us/rest/api/power-platform/copilotstudio/bots/set-bot-as-quarantined
    const action = quarantine ? 'SetAsQuarantined' : 'SetAsUnquarantined'
    const baseUrl = `https://api.powerplatform.com/copilotstudio/environments/${encodeURIComponent(environmentId)}/bots/${encodeURIComponent(botId)}/api/botQuarantine`
    const apiUrl = `${baseUrl}/${action}?api-version=2024-10-01`

    const response = await fetch(apiUrl, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Authorization': `Bearer ${ppToken}`,
        'Accept': 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}), // Empty body as per API spec
    })

    if (!response.ok) {
      throw Object.assign(new Error('Power Platform rejected the quarantine change'), { statusCode: response.status })
    }
    operationAccepted = true

    // A successful command may have no body, including HTTP 200. Read its
    // state back instead of parsing an empty body or guessing the applied value.
    const text = await response.text()
    let rawStatus: unknown
    if (text.trim()) {
      rawStatus = JSON.parse(text)
    } else {
      const statusResponse = await fetch(`${baseUrl}?api-version=2024-10-01`, {
        method: 'GET',
        cache: 'no-store',
        redirect: 'error',
        headers: { Authorization: `Bearer ${ppToken}`, Accept: 'application/json' },
      })
      if (!statusResponse.ok) {
        throw Object.assign(new Error('Quarantine status read-back failed'), { statusCode: statusResponse.status })
      }
      rawStatus = await statusResponse.json()
    }
    const parsedStatus = BotQuarantineStatusSchema.safeParse(rawStatus)
    if (!parsedStatus.success) {
      throw Object.assign(new Error('Invalid quarantine status response'), { statusCode: 502 })
    }
    const data = parsedStatus.data
    confirmedStatus = {
      isQuarantined: data.isBotQuarantined,
      quarantinedAt: data.isBotQuarantined ? data.lastUpdateTimeUtc ?? null : null,
    }
    if (confirmedStatus.isQuarantined !== quarantine) {
      throw Object.assign(new Error('Quarantine status does not match the requested change'), { statusCode: 409 })
    }

    await logSensitiveActionSuccess({
      request: req,
      session,
      operation,
      service: 'power-platform',
      targetType: 'copilotStudioAgent',
      targetId,
      details: auditDetails,
    })

    return NextResponse.json({ 
      success: true, 
      ...confirmedStatus,
      data,
      message: quarantine ? 'Bot quarantined successfully' : 'Bot unquarantined successfully'
    }, { headers: { 'Cache-Control': 'private, no-store' } })

  } catch (error) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation,
      service: 'power-platform',
      targetType: 'copilotStudioAgent',
      targetId,
      error,
      details: { ...auditDetails, indeterminate: operationAccepted && !confirmedStatus },
    })
    return toClientError(error, {
      fallback: operationAccepted
        ? 'Power Platform accepted the change, but the requested quarantine state could not be confirmed. Refresh quarantine status before trying again.'
        : 'Failed to update agent quarantine status',
      extra: { operationAccepted, ...confirmedStatus },
      logPrefix: 'Bot Quarantine API',
    })
  }
}
