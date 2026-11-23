import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requirePermission, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import {
  APP_INSIGHTS_ACCESS_MESSAGE,
  AppInsightsAccessError,
  queryAppInsightsByAppId,
  toRowObjects,
} from '@/lib/appInsightsQuery'
import { normalizeSpanRows } from '@/lib/copilot-studio/debugger/telemetry'
import { CONVERSATION_SPAN_LIMIT, kqlConversationSpans } from '@/lib/copilot-studio/toolCallReport'
import { GUID_RE } from '@/lib/validators'
import { logSensitiveActionSuccess } from '@/lib/securityAudit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 30

const MAX_WINDOW_MS = 31 * 24 * 60 * 60 * 1000
const UtcSecond = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)

const BodySchema = z
  .object({
    appId: z.string().trim().regex(GUID_RE),
    // Same character set the transcript lookup accepts; it is encoded as a
    // KQL string literal, never interpolated raw.
    conversationId: z.string().trim().regex(/^[A-Za-z0-9._:@|;=+/-]{1,200}$/),
    from: UtcSecond,
    to: UtcSecond,
  })
  .strict()
  .refine((value) => {
    const span = Date.parse(value.to) - Date.parse(value.from)
    return Number.isFinite(span) && span > 0 && span <= MAX_WINDOW_MS
  }, { message: 'The time window must be positive and at most 31 days.' })

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * POST /api/power-platform/copilot-studio/debugger/spans
 *
 * Returns the environment-level agent spans (`InvokeAgent`, `ExecuteTool`,
 * `OutputMessages`) recorded for one conversation, so the Agent Debugger can
 * show measured durations and result codes next to transcript steps. The KQL
 * is composed server-side; the browser supplies only validated parameters.
 * Azure Monitor is queried with the caller's delegated token.
 */
export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  let body: z.infer<typeof BodySchema>
  try {
    const parsed = BodySchema.safeParse(await req.json())
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    body = parsed.data
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  try {
    const result = await queryAppInsightsByAppId(body.appId, kqlConversationSpans(body.conversationId, body.from, body.to))
    const rows = toRowObjects(result)
    const capped = rows.length > CONVERSATION_SPAN_LIMIT
    const spans = normalizeSpanRows(rows.slice(0, CONVERSATION_SPAN_LIMIT))
    await logSensitiveActionSuccess({
      request: req,
      requirePersistence: true,
      session,
      operation: 'copilotStudio.telemetry.conversationSpans',
      service: 'application-insights',
      targetType: 'application-insights',
      targetId: body.appId,
      details: { resourceType: 'conversation-spans', affectedCount: spans.length },
    })
    return NextResponse.json(
      {
        spans,
        capped,
        sampled: spans.some((span) => span.itemCount > 1),
        window: { from: body.from, to: body.to },
        ...(result.partialAccess ? { partialAccess: result.partialAccess } : {}),
      },
      { headers: NO_STORE },
    )
  } catch (error) {
    if (error instanceof AppInsightsAccessError) {
      return toClientError(error, {
        fallback: APP_INSIGHTS_ACCESS_MESSAGE,
        extra: { permissionError: true },
        logPrefix: 'Agent Debugger spans',
      })
    }
    return toClientError(error, {
      fallback: 'Application Insights spans could not be loaded.',
      logPrefix: 'Agent Debugger spans',
    })
  }
}
