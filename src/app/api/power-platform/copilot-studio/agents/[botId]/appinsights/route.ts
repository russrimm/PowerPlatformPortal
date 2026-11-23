import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission, requireCsrf } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import {
  fetchCopilotStudioAppInsightsConfig,
  getCopilotStudioEnvInfo,
  getCopilotStudioPvaToken,
  parseAppInsightsConnectionString,
  resolveAppInsightsResourceFromInstrumentationKey,
  type AppInsightsConfig,
  type AppInsightsResource,
} from '@/lib/copilotStudioAppInsights'
import { GUID_RE } from '@/lib/validators'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { PowerPlatformEnvironmentIdSchema } from '@/lib/schemas/power-platform-admin'
import { CopilotStudioAppInsightsBodySchema } from '@/lib/schemas/power-platform-writes'

const APPINSIGHTS_OPERATION = 'CopilotStudioAgentAppInsightsUpdate'
const APPINSIGHTS_UPSTREAM = 'PVA /api/botmanagement/2022-01-15/.../applicationinsightsconfiguration'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export type { AppInsightsConfig, AppInsightsResource }

// GET /api/power-platform/copilot-studio/agents/[botId]/appinsights?environmentId=xxx
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ botId: string }> }
) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { botId } = await params
  if (!botId || !GUID_RE.test(botId)) {
    return NextResponse.json({ error: 'Invalid botId (must be a GUID)' }, { status: 400 })
  }
  const environmentId = req.nextUrl.searchParams.get('environmentId')
  if (!environmentId) return NextResponse.json({ error: 'Missing environmentId query param' }, { status: 400 })
  // environmentId is interpolated into Business Application Platform and Copilot Studio URL paths.
  if (!PowerPlatformEnvironmentIdSchema.safeParse(environmentId).success) {
    return NextResponse.json({ error: 'Invalid environmentId' }, { status: 400 })
  }

  try {
    const config = await fetchCopilotStudioAppInsightsConfig(environmentId, botId)

    let resource: AppInsightsResource | null = null
    let resourceError: string | null = null
    const connectionString = config.appInsightsConnectionString?.trim()
    if (connectionString) {
      const { instrumentationKey } = parseAppInsightsConnectionString(connectionString)
      if (instrumentationKey) {
        try {
          resource = await resolveAppInsightsResourceFromInstrumentationKey(instrumentationKey)
        } catch (e) {
          console.error('[appinsights GET] Failed to resolve App Insights resource', { botId, error: e })
          resourceError = 'request failed'
        }
      }
    }

    return NextResponse.json({ config, resource, resourceError })
  } catch (e) {
    return toClientError(e, { fallback: 'Failed to fetch Copilot Studio App Insights configuration', status: 500 })
  }
}

// PUT /api/power-platform/copilot-studio/agents/[botId]/appinsights?environmentId=xxx
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ botId: string }> }
) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied
  const csrfDenied = requireCsrf(req)
  if (csrfDenied) return csrfDenied

  const { botId } = await params
  if (!botId || !GUID_RE.test(botId)) {
    return NextResponse.json({ error: 'Invalid botId (must be a GUID)' }, { status: 400 })
  }
  const parsedEnvironmentId = PowerPlatformEnvironmentIdSchema.safeParse(req.nextUrl.searchParams.get('environmentId') ?? '')
  if (!parsedEnvironmentId.success) {
    return NextResponse.json({ error: 'Missing or invalid environmentId query param' }, { status: 400 })
  }
  const environmentId = parsedEnvironmentId.data

  const parsedBody = CopilotStudioAppInsightsBodySchema.safeParse(await req.json().catch(() => null))
  if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)
  const body = parsedBody.data

  // Sanitize: only forward the known fields the PVA API cares about
  const payload: AppInsightsConfig = {
    environmentId,
    botId,
    appInsightsConnectionString: body.appInsightsConnectionString ?? '',
    includeSensitiveInformation: !!body.includeSensitiveInformation,
    includeActivities: !!body.includeActivities,
    includeActions: !!body.includeActions,
    networkIsolation: body.networkIsolation ?? '',
  }

  const auditBase = {
    request: req,
    session,
    operation: APPINSIGHTS_OPERATION,
    service: 'PowerPlatform',
    targetType: 'copilotStudioAgent',
    targetId: botId,
  } as const
  // The connection string embeds an instrumentation key, so record only which
  // fields were set plus the sensitive-content switch — never the value.
  const auditDetails = {
    upstreamApi: APPINSIGHTS_UPSTREAM,
    actorRole: getRoleFromSession(session),
    environmentId,
    changedFields: Object.keys(payload).filter((k) => k !== 'appInsightsConnectionString'),
    includeSensitiveInformation: payload.includeSensitiveInformation,
  }

  try {
    const { pvaHost, tenantId } = await getCopilotStudioEnvInfo(environmentId)
    const pvaToken = await getCopilotStudioPvaToken()

    const apiUrl = `https://${pvaHost}/api/botmanagement/2022-01-15/environments/${environmentId}/bots/${botId}/applicationinsightsconfiguration`
    const res = await fetch(apiUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${pvaToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-cci-tenantid': tenantId,
      },
      body: JSON.stringify(payload),
    })

    const text = await res.text()
    // Raw fetch: a PVA rejection returns rather than throwing.
    if (!res.ok) {
      await logSensitiveActionFailure({ ...auditBase, error: { statusCode: res.status }, details: auditDetails })
      // The upstream body can echo the submitted connection string, so it is never forwarded.
      if (res.status === 401 || res.status === 403) {
        return NextResponse.json(
          { error: 'Copilot Studio denied the update. You need maker or admin rights on this agent.' },
          { status: 403 },
        )
      }
      return NextResponse.json(
        { error: `Copilot Studio rejected the Application Insights update (HTTP ${res.status}).` },
        { status: res.status },
      )
    }

    let updated: AppInsightsConfig
    try {
      updated = JSON.parse(text) as AppInsightsConfig
    } catch {
      // PVA sometimes returns empty body on success
      updated = payload
    }
    if (updated.errors) {
      await logSensitiveActionFailure({ ...auditBase, error: { statusCode: 500 }, details: auditDetails })
      return NextResponse.json({ error: 'Copilot Studio reported errors applying the Application Insights configuration.' }, { status: 502 })
    }
    await logSensitiveActionSuccess({ ...auditBase, details: auditDetails })
    return NextResponse.json({ config: updated })
  } catch (e) {
    await logSensitiveActionFailure({ ...auditBase, error: e, details: auditDetails })
    return toClientError(e, { fallback: 'Failed to update Copilot Studio App Insights configuration', status: 500 })
  }
}
