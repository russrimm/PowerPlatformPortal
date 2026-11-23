import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { queryAppInsightsByAppId, toRowObjects, AppInsightsAccessError, APP_INSIGHTS_ACCESS_MESSAGE } from '@/lib/appInsightsQuery'
import {
  fetchCopilotStudioAppInsightsConfig,
  parseAppInsightsConnectionString,
  resolveAppInsightsApplicationIdFromInstrumentationKey,
} from '@/lib/copilotStudioAppInsights'
import { GUID_RE } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { CopilotStudioAppInsightsTelemetryBodySchema } from '@/lib/schemas/power-platform-writes'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** Run a KQL query against an App Insights component via Azure Monitor Logs.
 *  appId is the Application ID from the App Insights API Access blade; it is
 *  resolved to an ARM resource ID (cached) inside the helper.
 */
async function runAppInsightsQuery(
  appId: string,
  query: string
): Promise<{
  columns: { name: string; type: string }[]
  rows: Record<string, unknown>[]
  partialAccess?: { deniedTables: string[] }
}> {
  const result = await queryAppInsightsByAppId(appId, query)
  const table = result.tables[0]
  // Rows from denied tables are silently absent, so callers must see which tables were withheld.
  const partialAccess = result.partialAccess ? { partialAccess: result.partialAccess } : {}
  if (!table) return { columns: [], rows: [], ...partialAccess }
  return { columns: table.columns, rows: toRowObjects(result), ...partialAccess }
}

/** The agent (or the server fallback) has no Application Insights connection string, which is a setup state rather than a failure. */
class AppInsightsNotConfiguredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AppInsightsNotConfiguredError'
  }
}

async function resolveAppInsightsAppId(botId: string, environmentId?: string | null): Promise<string> {
  if (environmentId && botId !== '_') {
    const config = await fetchCopilotStudioAppInsightsConfig(environmentId, botId)
    const connectionString = config.appInsightsConnectionString?.trim()
    if (!connectionString) {
      throw new AppInsightsNotConfiguredError('No Application Insights connection string is configured for this Copilot Studio agent.')
    }

    const { instrumentationKey, applicationId } = parseAppInsightsConnectionString(connectionString)
    if (applicationId) return applicationId
    if (instrumentationKey) {
      return resolveAppInsightsApplicationIdFromInstrumentationKey(instrumentationKey)
    }
    if (!applicationId && !instrumentationKey) {
      throw new Error('Could not extract ApplicationId or InstrumentationKey from the agent App Insights connection string.')
    }

    throw new Error('Could not resolve the Application Insights Application ID for this agent.')
  }

  const connectionString = process.env.APPLICATIONINSIGHTS_CONNECTION_STRING?.trim()
  if (!connectionString) {
    throw new AppInsightsNotConfiguredError(
      'No agent environmentId was provided and APPLICATIONINSIGHTS_CONNECTION_STRING is not configured on the server.'
    )
  }

  const { instrumentationKey, applicationId } = parseAppInsightsConnectionString(connectionString)
  if (applicationId) return applicationId
  if (instrumentationKey) {
    return resolveAppInsightsApplicationIdFromInstrumentationKey(instrumentationKey)
  }
  if (!applicationId && !instrumentationKey) {
    throw new Error('Could not extract ApplicationId or InstrumentationKey from APPLICATIONINSIGHTS_CONNECTION_STRING.')
  }

  throw new Error('Could not resolve the Application Insights Application ID from APPLICATIONINSIGHTS_CONNECTION_STRING.')
}

// POST /api/power-platform/copilot-studio/agents/[botId]/appinsights-telemetry
// Queries the Azure Application Insights REST API using the agent's configured
// App Insights connection string. Falls back to APPLICATIONINSIGHTS_CONNECTION_STRING
// only when no agent environmentId is available.
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ botId: string }> }
) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const { botId } = await params
  if (!botId || !GUID_RE.test(botId)) {
    return NextResponse.json({ error: 'Invalid botId (must be a GUID)' }, { status: 400 })
  }

  const parsedBody = CopilotStudioAppInsightsTelemetryBodySchema.safeParse(await req.json().catch(() => null))
  if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)

  const { query, days = 30, environmentId } = parsedBody.data

  let appId: string | undefined
  try {
    appId = await resolveAppInsightsAppId(botId, environmentId)
    const result = await runAppInsightsQuery(appId, query)
    return NextResponse.json({ ...result, days })
  } catch (e) {
    // Azure Monitor returns 200 with rows silently removed when the caller can
    // see the component but not its workspace. The helper turns that into this
    // error so it surfaces as a permission problem rather than "no telemetry".
    if (e instanceof AppInsightsAccessError) {
      return NextResponse.json(
        { error: APP_INSIGHTS_ACCESS_MESSAGE, permissionError: true, appId },
        { status: 403 }
      )
    }

    const msg = e instanceof Error ? e.message : String(e)

    if (e instanceof AppInsightsNotConfiguredError) {
      return NextResponse.json(
        {
          error: environmentId && botId !== '_'
            ? 'No Application Insights connection string is configured for this Copilot Studio agent.'
            : 'No agent environment was provided and no default Application Insights resource is configured on the server.',
          notConfigured: true,
        },
        { status: 409 }
      )
    }

    console.error('[appinsights-telemetry POST]', 'appId=', appId, 'error=', msg)

    // Only treat as an RBAC error when the query API actually returned an
    // InsufficientAccessError. Matching on the substring "access" is too broad
    // (it matches "access token" and unrelated failures).
    const isRbac403 =
      /Application Insights query failed \(403\)/.test(msg) &&
      (msg.includes('InsufficientAccessError') ||
        msg.includes('AuthorizationFailed') ||
        msg.toLowerCase().includes('insufficient'))

    if (isRbac403) {
      return NextResponse.json(
        {
          error:
            'You do not have permission to read this Application Insights resource' +
            (appId ? ` (appId ${appId})` : '') +
            '. Queries run as the signed-in user, so you need Reader (or Monitoring Reader) ' +
            'on the Application Insights resource and on the Log Analytics workspace behind it.',
          permissionError: true,
          appId,
        },
        { status: 403 }
      )
    }

    return toClientError(e, {
      fallback: 'Failed to query Application Insights telemetry',
      logPrefix: 'App Insights Telemetry',
      extra: { appId },
    })
  }
}
