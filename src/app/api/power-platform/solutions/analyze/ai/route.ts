import { NextRequest, NextResponse } from 'next/server'
import { UNAUTHORIZED_RESPONSE, requireCsrf, requirePermission, verifyAuth } from '@/lib/api-auth'
import { AiEndpointError } from '@/lib/aiEndpoint'
import { readBoundedJson } from '@/lib/http/boundedJson'
import { AiAnalysisError, requestAnalysis } from '@/lib/power-platform/solution-analysis/ai'
import { AiRequestSchema, buildAiPrompt } from '@/lib/power-platform/solution-analysis/ai-disclosure'
import { NO_STORE, acquireInflight } from '@/lib/power-platform/solution-analysis/route-support.server'
import { logger } from '@/lib/logger'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

const MAX_BODY_BYTES = 256 * 1024
const AI_DEADLINE_MS = 240_000

/** Fixed, safe messages. Upstream error text never reaches the browser. */
const FAILURE_MESSAGES: Record<number, string> = {
  403: 'Your account is not authorized to call the configured Azure AI endpoint.',
  429: 'The AI service is throttling requests. Try again shortly.',
  504: 'The AI summary reached its time limit. The deterministic report is unaffected.',
}

/**
 * `POST /api/power-platform/solutions/analyze/ai`
 *
 * Optional, explicit AI summary. The body is a validated, size-limited summary
 * built from the report (counts and rule summaries; names and evidence only if
 * the user opted in). The server builds the prompt from its own rule catalog,
 * redacts it, and sends it only to the Azure AI endpoint validated by
 * `aiEndpoint.ts`. With no endpoint configured it fails closed with
 * "AI is not configured" and nothing is sent.
 */
export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const csrf = requireCsrf(request)
  if (csrf) return csrf

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  let body: unknown
  try {
    body = await readBoundedJson(request, MAX_BODY_BYTES, {
      status: 400,
      createError: (_reason, status) => Object.assign(new Error('Invalid AI summary request.'), { status }),
    })
  } catch {
    return NextResponse.json({ error: 'Invalid AI summary request.' }, { status: 400, headers: NO_STORE })
  }
  const parsed = AiRequestSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid AI summary request.' }, { status: 400, headers: NO_STORE })
  }

  const release = acquireInflight(`ai|${session.user?.email?.toLowerCase() ?? 'user'}`, 5 * 60_000)
  if (!release) {
    return NextResponse.json({ error: 'An AI summary is already running. Wait for it to finish.' }, { status: 429, headers: { ...NO_STORE, 'Retry-After': '15' } })
  }

  try {
    const prompt = buildAiPrompt(parsed.data)
    const result = await requestAnalysis(prompt, Math.ceil(prompt.length / 4), Date.now() + AI_DEADLINE_MS)
    return NextResponse.json({ success: true, analysis: result.analysis, model: result.model, tokensUsed: result.tokensUsed }, { headers: NO_STORE })
  } catch (error) {
    // The endpoint helper's message is fixed text ("AI is not configured. ...").
    if ((error instanceof AiAnalysisError && error.status === 503) || error instanceof AiEndpointError) {
      return NextResponse.json({ error: error.message, code: 'not_configured', notConfigured: true }, { status: 503, headers: NO_STORE })
    }
    const status = error instanceof AiAnalysisError ? error.status : 502
    logger.warn('[Solution Analysis AI] request failed (status %d)', status)
    return NextResponse.json(
      { error: FAILURE_MESSAGES[status] ?? 'The AI summary could not be generated. The deterministic report is unaffected.' },
      { status: status === 403 || status === 429 || status === 504 ? status : 502, headers: NO_STORE },
    )
  } finally {
    release()
  }
}
