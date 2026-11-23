import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getServerTokens } from '@/lib/getServerToken'
import { createLogger } from '@/lib/logger'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { GuidSchema, PathSegmentIdSchema } from '@/lib/schemas/primitives'
import { BotQuarantineStatusSchema } from '@/lib/schemas/power-platform-admin'

const log = createLogger('[Bot Quarantine Status API]')

/**
 * The only api-version the Copilot Studio bot quarantine endpoints document.
 * https://learn.microsoft.com/en-us/rest/api/power-platform/copilotstudio/bots/get-bot-quarantine-status
 */
const COPILOT_STUDIO_API_VERSION = '2024-10-01'

/**
 * Power Platform Copilot Studio Bot Quarantine Status API
 *
 * Retrieves the quarantine status of a specific bot.
 *
 * Authentication Reference: https://learn.microsoft.com/en-us/power-platform/admin/security/authenticate-services
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/copilotstudio/bots/get-bot-quarantine-status
 *
 * @route GET /api/power-platform/bots/quarantine-status?botId={id}&environmentId={envId}
 * @param {string} botId - The bot GUID
 * @param {string} environmentId - The environment ID
 * @returns {Object} Quarantine status data
 */
export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url)
    const botId = GuidSchema.safeParse(searchParams.get('botId') ?? '')
    const environmentId = PathSegmentIdSchema.safeParse(searchParams.get('environmentId') ?? '')

    if (!botId.success || !environmentId.success) {
      return NextResponse.json(
        { error: 'Valid botId and environmentId parameters are required' },
        { status: 400 }
      )
    }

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

    const apiUrl =
      `https://api.powerplatform.com/copilotstudio/environments/${encodeURIComponent(environmentId.data)}` +
      `/bots/${encodeURIComponent(botId.data)}/api/botQuarantine?api-version=${COPILOT_STUDIO_API_VERSION}`

    const response = await fetch(apiUrl, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        'Authorization': `Bearer ${ppToken}`,
        'Accept': 'application/json',
      },
    })

    // A 404 here is an ordinary outcome, not a failure. The Dataverse `bots`
    // table this list is built from also holds rows Copilot Studio does not
    // manage (component-library and classic rows), and the agents modal probes
    // every one of them when it opens. Reporting each miss as an error filled
    // the App Service log stream with "BotNotFound" and echoed the upstream
    // body back to the browser. A bot the service does not know cannot be
    // quarantined, so answer that plainly and flag it as indeterminate.
    if (response.status === 404) {
      log.debug('Agent not tracked by Copilot Studio quarantine service')
      return NextResponse.json({ isQuarantined: false, quarantineStatusUnavailable: true },
        { headers: { 'Cache-Control': 'private, no-store' } })
    }

    if (!response.ok) {
      throw Object.assign(new Error('Power Platform rejected the quarantine status request'), { statusCode: response.status })
    }

    const parsedStatus = BotQuarantineStatusSchema.safeParse(await response.json())
    if (!parsedStatus.success) {
      throw Object.assign(new Error('Invalid quarantine status response'), { statusCode: 502 })
    }
    const data = parsedStatus.data
    const isQuarantined = data.isBotQuarantined
    return NextResponse.json({
      ...data,
      isQuarantined,
      quarantinedAt: isQuarantined ? data.lastUpdateTimeUtc ?? null : null,
    }, { headers: { 'Cache-Control': 'private, no-store' } })

  } catch (error) {
    return toClientError(error, { fallback: 'Failed to retrieve agent quarantine status', logPrefix: 'Bot Quarantine Status API' })
  }
}
