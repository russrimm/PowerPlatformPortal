import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission, requireCsrf } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { trackPortalActivity } from '@/lib/activity-telemetry'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'

const CONSENT_BYPASS_UPSTREAM = 'powerplatform/copilotstudio/bots/connectorConsentBypass'
const CONSENT_BYPASS_OPERATION = 'CopilotStudioConnectorConsentBypassSet'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const revalidate = 0

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

const QuerySchema = z.object({
  environmentId: z.string().trim().regex(GUID, 'environmentId must be a GUID'),
  botId: z.string().trim().regex(GUID, 'botId must be a GUID'),
})

const BodySchema = z.object({
  adminConsentBypass: z.boolean(),
})

async function getConnectorConsentBypassToken() {
  const { accessToken, idToken, refreshToken } = await getServerTokens()
  return getPowerPlatformDelegatedToken({
    userAccessToken: accessToken,
    userIdToken: idToken,
    refreshToken,
  })
}

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const parsed = QuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams.entries()))
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'environmentId and botId are required', details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    )
  }

  try {
    const ppToken = await getConnectorConsentBypassToken()
    const { environmentId, botId } = parsed.data
    const apiUrl =
      `https://api.powerplatform.com/copilotstudio/environments/${encodeURIComponent(environmentId)}` +
      `/bots/${encodeURIComponent(botId)}/api/connectorConsentBypass?api-version=2024-10-01`

    const upstream = await fetch(apiUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${ppToken}`,
        Accept: 'application/json',
      },
    })

    const text = await upstream.text().catch(() => '')
    if (!upstream.ok) {
      trackPortalActivity(
        req,
        {
          action: 'copilot_studio_connector_consent_bypass_get',
          area: 'power_platform',
          outcome: 'failure',
          statusCode: upstream.status,
          resourceType: 'bot',
          resourceId: botId,
          details: `Upstream error getting connector consent bypass: ${upstream.status}`,
        },
        session
      )
      return NextResponse.json({ error: `API returned ${upstream.status}` }, { status: upstream.status })
    }

    return NextResponse.json(text ? JSON.parse(text) : {})
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    const consentRequired =
      message.includes('AADSTS65001') || message.toLowerCase().includes('has not consented')

    trackPortalActivity(
      req,
      {
        action: 'copilot_studio_connector_consent_bypass_get',
        area: 'power_platform',
        outcome: 'failure',
        statusCode: 500,
        details: 'Unexpected error getting connector consent bypass',
      },
      session
    )

    if (consentRequired) {
      return NextResponse.json(
        {
          error: 'Admin consent required for Power Platform API',
          details:
            'The app registration requires Power Platform API admin consent before connector consent bypass settings can be read.',
          consentRequired: true,
          requiredScope: 'https://api.powerplatform.com/.default',
        },
        { status: 403 }
      )
    }

    return toClientError(err, { fallback: 'Unexpected error getting connector consent bypass', status: 500 })
  }
}

export async function PUT(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(req)
  if (csrfDenied) return csrfDenied

  const parsedQuery = QuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams.entries()))
  if (!parsedQuery.success) {
    return NextResponse.json(
      { error: 'environmentId and botId are required', details: parsedQuery.error.flatten().fieldErrors },
      { status: 400 }
    )
  }

  const parsedBody = BodySchema.safeParse(await req.json().catch(() => null))
  if (!parsedBody.success) {
    return NextResponse.json(
      { error: 'adminConsentBypass boolean is required', details: parsedBody.error.flatten().fieldErrors },
      { status: 400 }
    )
  }

  try {
    const ppToken = await getConnectorConsentBypassToken()
    const { environmentId, botId } = parsedQuery.data
    const apiUrl =
      `https://api.powerplatform.com/copilotstudio/environments/${encodeURIComponent(environmentId)}` +
      `/bots/${encodeURIComponent(botId)}/api/connectorConsentBypass?api-version=2024-10-01`

    const upstream = await fetch(apiUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${ppToken}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(parsedBody.data),
    })

    const text = await upstream.text().catch(() => '')
    if (!upstream.ok) {
      trackPortalActivity(
        req,
        {
          action: 'copilot_studio_connector_consent_bypass_set',
          area: 'power_platform',
          outcome: 'failure',
          statusCode: upstream.status,
          resourceType: 'bot',
          resourceId: botId,
          details: `Upstream error setting connector consent bypass: ${upstream.status}`,
        },
        session
      )
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: CONSENT_BYPASS_OPERATION,
        service: 'PowerPlatform',
        targetType: 'copilotStudioBot',
        targetId: botId,
        error: { statusCode: upstream.status },
        details: {
          upstreamApi: CONSENT_BYPASS_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: upstream.status,
          environmentId,
        },
      })
      return NextResponse.json({ error: `API returned ${upstream.status}` }, { status: upstream.status })
    }

    // The documented 200 response echoes `{ adminConsentBypass }`. The write has
    // already been applied by now, so an unreadable body must not turn it into
    // a reported failure; a contradicting echo is a failure and is reported as one.
    let echoed: boolean | undefined
    try {
      const value = (text ? JSON.parse(text) : null) as { adminConsentBypass?: unknown } | null
      if (typeof value?.adminConsentBypass === 'boolean') echoed = value.adminConsentBypass
    } catch {
      echoed = undefined
    }

    if (echoed !== undefined && echoed !== parsedBody.data.adminConsentBypass) {
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: CONSENT_BYPASS_OPERATION,
        service: 'PowerPlatform',
        targetType: 'copilotStudioBot',
        targetId: botId,
        error: { statusCode: 409 },
        details: {
          upstreamApi: CONSENT_BYPASS_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: upstream.status,
          environmentId,
          adminConsentBypass: echoed,
        },
      })
      return NextResponse.json(
        {
          error: 'Power Platform accepted the request but reports a different connector consent bypass value. Reload the agent to see the current setting.',
          adminConsentBypass: echoed,
        },
        { status: 409 },
      )
    }

    // Turning the bypass on lets the agent use connectors without prompting the
    // end user for consent, so the switch itself is the security decision and
    // its value must be recorded, not just the field name.
    await logSensitiveActionSuccess({
      request: req,
      session,
      operation: CONSENT_BYPASS_OPERATION,
      service: 'PowerPlatform',
      targetType: 'copilotStudioBot',
      targetId: botId,
      details: {
        upstreamApi: CONSENT_BYPASS_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: upstream.status,
        environmentId,
        adminConsentBypass: parsedBody.data.adminConsentBypass,
      },
    })
    return NextResponse.json({ success: true, adminConsentBypass: echoed ?? parsedBody.data.adminConsentBypass })
  } catch (err) {
    trackPortalActivity(
      req,
      {
        action: 'copilot_studio_connector_consent_bypass_set',
        area: 'power_platform',
        outcome: 'failure',
        statusCode: 500,
        details: 'Unexpected error setting connector consent bypass',
      },
      session
    )
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: CONSENT_BYPASS_OPERATION,
      service: 'PowerPlatform',
      targetType: 'copilotStudioBot',
      targetId: parsedQuery.data.botId,
      error: err,
      details: {
        upstreamApi: CONSENT_BYPASS_UPSTREAM,
        actorRole: getRoleFromSession(session),
        environmentId: parsedQuery.data.environmentId,
      },
    })
    return toClientError(err, { fallback: 'Unexpected error setting connector consent bypass', status: 500 })
  }
}
