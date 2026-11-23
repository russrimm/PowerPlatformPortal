import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import {
  queryAppInsightsByAppId,
  toRowObjects,
  AppInsightsAccessError,
  APP_INSIGHTS_ACCESS_MESSAGE,
} from '@/lib/appInsightsQuery'
import { toClientError } from '@/lib/api-errors'
import { createLogger } from '@/lib/logger'
import { GUID_RE } from '@/lib/validators'
import {
  kqlAgentLeaderboard,
  kqlAgentOptions,
  kqlAgentToolMatrix,
  kqlDailyVolume,
  kqlHourlyHeatmap,
  kqlRecentCalls,
  kqlSpanPresence,
  kqlSummary,
  kqlToolLeaderboard,
  kqlToolOptions,
  kqlToolTypeBreakdown,
  TOOL_CALL_RESULT_LIMITS,
  type ToolCallQueryOptions,
  type ToolCallTruncation,
} from '@/lib/copilot-studio/toolCallReport'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const log = createLogger('[Tool Call Report]')

/**
 * POST /api/power-platform/copilot-studio/tool-call-report
 *
 * Aggregated "which agent called which tool/connector, and when" report, built
 * from environment-level Copilot Studio agent telemetry (`ExecuteTool` spans in
 * the Application Insights `dependencies` table).
 *
 * Unlike the older `dashboard-telemetry` route, this endpoint does **not**
 * accept a caller-supplied KQL string. Every query is composed server-side from
 * the validated parameters below, so the browser cannot pivot this into an
 * arbitrary Log Analytics reader.
 */

const BodySchema = z.object({
  /**
   * Application Insights *Application ID* GUID. Validated with the repo's
   * `GUID_RE` rather than zod's `.uuid()`, which enforces RFC 4122 variant bits
   * and rejects some real Microsoft-issued identifiers.
   */
  appId: z.string().trim().regex(GUID_RE, 'appId must be an Application Insights Application ID GUID'),
  days: z.number().int().min(1).max(365).optional().default(30),
  agents: z.array(z.string().trim().min(1).max(400)).max(100).optional().default([]),
  tools: z.array(z.string().trim().min(1).max(400)).max(100).optional().default([]),
  includeTestData: z.boolean().optional().default(false),
  recentLimit: z.number().int().min(1).max(TOOL_CALL_RESULT_LIMITS.recentMax).optional().default(200),
})

type Body = z.infer<typeof BodySchema>

/** Named result sets returned in a single round trip. */
interface ReportPayload {
  summary: Record<string, unknown> | null
  daily: Record<string, unknown>[]
  agentTool: Record<string, unknown>[]
  toolLeaderboard: Record<string, unknown>[]
  agentLeaderboard: Record<string, unknown>[]
  heatmap: Record<string, unknown>[]
  toolTypes: Record<string, unknown>[]
  recent: Record<string, unknown>[]
  presence: Record<string, unknown>[]
  agentOptions: string[]
  toolOptions: string[]
  /** Ranked sets that hit their row limit; rows beyond it were not returned. */
  truncated: ToolCallTruncation
  partialAccess?: { deniedTables: string[] }
}

export async function POST(req: NextRequest) {
  // Verify authentication FIRST — before parsing input or calling Azure.
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  let body: Body
  try {
    const parsed = BodySchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', issues: parsed.error.issues },
        { status: 400 },
      )
    }
    body = parsed.data
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const options: ToolCallQueryOptions = {
    days: body.days,
    agents: body.agents,
    tools: body.tools,
    includeTestData: body.includeTestData,
  }

  const appId = body.appId

  try {
    log.debug('Querying ExecuteTool spans for a %d day window', body.days)

    // One Azure Monitor call per section. They are independent, so fan out.
    const [
      summary,
      daily,
      agentTool,
      toolLeaderboard,
      agentLeaderboard,
      heatmap,
      toolTypes,
      recent,
      presence,
      agentOpts,
      toolOpts,
    ] = await Promise.all([
      queryAppInsightsByAppId(appId, kqlSummary(options)),
      queryAppInsightsByAppId(appId, kqlDailyVolume(options)),
      queryAppInsightsByAppId(appId, kqlAgentToolMatrix(options)),
      queryAppInsightsByAppId(appId, kqlToolLeaderboard(options)),
      queryAppInsightsByAppId(appId, kqlAgentLeaderboard(options)),
      queryAppInsightsByAppId(appId, kqlHourlyHeatmap(options)),
      queryAppInsightsByAppId(appId, kqlToolTypeBreakdown(options)),
      queryAppInsightsByAppId(appId, kqlRecentCalls(options, body.recentLimit)),
      queryAppInsightsByAppId(appId, kqlSpanPresence(body.days)),
      queryAppInsightsByAppId(appId, kqlAgentOptions(body.days)),
      queryAppInsightsByAppId(appId, kqlToolOptions(body.days)),
    ])

    const summaryRows = toRowObjects(summary)

    // Each ranked query fetched one row beyond its limit; trim the probe row
    // and record which sets were cut off so the UI cannot present them as complete.
    const limits = TOOL_CALL_RESULT_LIMITS
    const agentToolRows = toRowObjects(agentTool)
    const toolLeaderboardRows = toRowObjects(toolLeaderboard)
    const agentLeaderboardRows = toRowObjects(agentLeaderboard)
    const recentRows = toRowObjects(recent)
    const agentOptionRows = toRowObjects(agentOpts)
    const toolOptionRows = toRowObjects(toolOpts)
    const recentLimit = Math.min(body.recentLimit, limits.recentMax)

    const payload: ReportPayload = {
      summary: summaryRows[0] ?? null,
      daily: toRowObjects(daily),
      agentTool: agentToolRows.slice(0, limits.agentTool),
      toolLeaderboard: toolLeaderboardRows.slice(0, limits.toolLeaderboard),
      agentLeaderboard: agentLeaderboardRows.slice(0, limits.agentLeaderboard),
      heatmap: toRowObjects(heatmap),
      toolTypes: toRowObjects(toolTypes),
      recent: recentRows.slice(0, recentLimit),
      presence: toRowObjects(presence),
      agentOptions: agentOptionRows
        .slice(0, limits.agentOptions)
        .map((row) => String(row.agentName ?? ''))
        .filter(Boolean),
      toolOptions: toolOptionRows
        .slice(0, limits.toolOptions)
        .map((row) => String(row.toolName ?? ''))
        .filter(Boolean),
      truncated: {
        agentTool: agentToolRows.length > limits.agentTool,
        toolLeaderboard: toolLeaderboardRows.length > limits.toolLeaderboard,
        agentLeaderboard: agentLeaderboardRows.length > limits.agentLeaderboard,
        recent: recentRows.length > recentLimit,
        agentOptions: agentOptionRows.length > limits.agentOptions,
        toolOptions: toolOptionRows.length > limits.toolOptions,
      },
    }

    // Surface a partial-permission result rather than letting it read as "no data".
    const deniedTables = [
      summary, daily, agentTool, toolLeaderboard, agentLeaderboard,
      heatmap, toolTypes, recent, presence, agentOpts, toolOpts,
    ].flatMap((result) => result.partialAccess?.deniedTables ?? [])

    if (deniedTables.length) {
      payload.partialAccess = { deniedTables: [...new Set(deniedTables)].sort() }
    }

    return NextResponse.json(payload)
  } catch (e) {
    if (e instanceof AppInsightsAccessError) {
      return toClientError(e, {
        fallback: APP_INSIGHTS_ACCESS_MESSAGE,
        extra: { permissionError: true },
        logPrefix: 'Tool Call Report',
      })
    }

    return toClientError(e, {
      fallback: 'Failed to build the tool and connector call report',
      logPrefix: 'Tool Call Report',
    })
  }
}
