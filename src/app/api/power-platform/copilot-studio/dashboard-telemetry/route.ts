import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { queryAppInsightsByAppId, toRowObjects, AppInsightsAccessError, APP_INSIGHTS_ACCESS_MESSAGE } from '@/lib/appInsightsQuery'
import { toClientError } from '@/lib/api-errors'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { CopilotStudioDashboardTelemetryBodySchema } from '@/lib/schemas/power-platform-writes'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// POST /api/power-platform/copilot-studio/dashboard-telemetry
export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const parsedBody = CopilotStudioDashboardTelemetryBodySchema.safeParse(await req.json().catch(() => null))
  if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)

  const { appId, query } = parsedBody.data

  try {
    // Resource-centric Azure Monitor Logs query; see src/lib/appInsightsQuery.ts.
    const result = await queryAppInsightsByAppId(appId.trim(), query)

    const table = result.tables[0]
    // Rows from denied tables are silently absent, so the response names them.
    const partialAccess = result.partialAccess ? { partialAccess: result.partialAccess } : {}
    if (!table) return NextResponse.json({ columns: [], rows: [], ...partialAccess })

    return NextResponse.json({ columns: table.columns, rows: toRowObjects(result), ...partialAccess })
  } catch (e) {
    if (e instanceof AppInsightsAccessError) {
      return NextResponse.json(
        { error: APP_INSIGHTS_ACCESS_MESSAGE, permissionError: true },
        { status: 403 }
      )
    }
    return toClientError(e, {
      fallback: 'Failed to query dashboard telemetry',
      logPrefix: 'Dashboard Telemetry',
    })
  }
}
