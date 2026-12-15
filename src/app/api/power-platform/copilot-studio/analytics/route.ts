import { NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { cache5min, isRefreshRequest, keyForRefresh, scopeCacheKey } from '@/lib/cache'
import {
  readAgentAnalytics,
  TranscriptReadError,
  transcriptApiBase,
  transcriptHeaders,
} from '@/lib/copilot-studio/transcripts/loader.server'
import { probeTranscriptRetention } from '@/lib/copilot-studio/transcripts/retention.server'
import { getUserDataverseToken } from '@/lib/dataverseDelegated'
import { fetchODataJson } from '@/lib/dataversePagination'
import { dataverseReadFailureResponse } from '@/lib/dataverseReadResponse'
import { logger } from '@/lib/logger'
import { getRecommendations } from '@/lib/power-platform/agentAnalytics'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { CopilotAnalyticsRequestSchema } from '@/lib/schemas/copilotStudio'
import { logSensitiveAction } from '@/lib/securityAudit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 120

const NO_STORE = { 'Cache-Control': 'private, no-store' }
const DAY_MS = 24 * 60 * 60 * 1000

const FORBIDDEN_MESSAGE =
  'You do not have permission to read conversation transcripts in this environment. ' +
  'It needs the Bot Transcript Viewer security role. Ask an environment administrator to assign it to you.'

/**
 * Confirms the caller can read this agent's transcripts. It runs on every request, including
 * ones answered from the response cache, so a revoked Bot Transcript Viewer role takes effect
 * immediately instead of after the cache lifetime.
 */
async function assertCanReadTranscripts(instanceUrl: string, botId: string, token: string): Promise<void> {
  const filter = encodeURIComponent(`_bot_conversationtranscriptid_value eq ${botId}`)
  await fetchODataJson(
    `${transcriptApiBase(instanceUrl)}/conversationtranscripts?$select=conversationtranscriptid&$filter=${filter}&$top=1`,
    {
      headers: transcriptHeaders(token),
      timeoutMs: 15_000,
      errorFactory: (status) => new TranscriptReadError(status),
    },
  )
}

/** Fixed responses for the two failures that are not a role or sign-in problem. The upstream body is never included. */
function specialFailureResponse(error: TranscriptReadError): NextResponse | null {
  if (error.status === 404) {
    return NextResponse.json(
      {
        error:
          'This environment has no conversation transcript table. Transcripts are not written for Dataverse for Teams environments.',
        code: 'transcripts_unavailable',
      },
      { status: 404, headers: NO_STORE },
    )
  }
  if (error.status === 429) {
    return NextResponse.json(
      { error: 'Dataverse is throttling requests. Wait a moment and try again.', code: 'throttled' },
      { status: 429, headers: NO_STORE },
    )
  }
  return null
}

export const POST = withRouteTemplate(async ({ request, session }) => {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400, headers: NO_STORE })
  }

  const parsed = CopilotAnalyticsRequestSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request', details: parsed.error.flatten().fieldErrors },
      { status: 400, headers: NO_STORE },
    )
  }

  const { instanceUrl, botId, windowDays, includeTests } = parsed.data
  const forceRefresh = isRefreshRequest(request)

  try {
    const token = await getUserDataverseToken(instanceUrl)
    await assertCanReadTranscripts(instanceUrl, botId, token)

    // The aggregate carries bounded user feedback text, so it is cached per caller, tenant,
    // environment, and agent only after the access check above passed.
    const result = await cache5min(
      await keyForRefresh(
        scopeCacheKey('copilot-studio:analytics', session, { instanceUrl, botId, windowDays, includeTests }),
        forceRefresh,
      ),
      async () => {
        const windowStartIso = new Date(Date.now() - windowDays * DAY_MS).toISOString()
        const [retention, read] = await Promise.all([
          probeTranscriptRetention(instanceUrl, token),
          readAgentAnalytics({
            instanceUrl,
            botId,
            token,
            window: { startIso: windowStartIso },
            chartWindowDays: windowDays,
            includeTests,
          }),
        ])

        // Failed runs of the retention job are the only retention-health signal that can be read.
        if (retention.status === 'ok') read.analytics.bulkDeleteFailureCount = retention.recentRuns.failed

        return {
          analytics: read.analytics,
          sessions: read.sessions,
          recommendations: getRecommendations(read.analytics),
          transcriptCount: read.sampling.rowsRead,
          // Kept for older clients: true whenever the read stopped before the end of the window.
          cappedAt500: read.sampling.truncated,
          sampling: read.sampling,
          retention,
        }
      },
    )

    await logSensitiveAction({
      request,
      session,
      operation: 'copilot-studio.analytics.read',
      service: 'power-platform',
      resultStatus: 'success',
      targetType: 'copilot-studio-agent',
      targetId: botId,
      details: { action: 'conversation-transcripts.read' },
    })

    return NextResponse.json(result, { headers: NO_STORE })
  } catch (err) {
    if (isDelegatedAuthRequiredError(err)) throw err

    if (!(err instanceof TranscriptReadError)) {
      logger.error('[Copilot Studio Analytics] Failed', { errorName: err instanceof Error ? err.name : typeof err })
    }
    await logSensitiveAction({
      request,
      session,
      operation: 'copilot-studio.analytics.read',
      service: 'power-platform',
      resultStatus: 'failure',
      targetType: 'copilot-studio-agent',
      targetId: botId,
      details: { action: 'conversation-transcripts.read' },
    })

    if (err instanceof TranscriptReadError) {
      const special = specialFailureResponse(err)
      if (special) return special
      return dataverseReadFailureResponse(err, {
        logPrefix: 'Copilot Studio Analytics',
        forbiddenMessage: FORBIDDEN_MESSAGE,
        requiredRole: 'Bot Transcript Viewer',
      })
    }
    return toClientError(err, { fallback: 'Failed to compute analytics', status: 500, logPrefix: 'Copilot Studio Analytics' })
  }
}, {
  permission: 'portal.read',
  requireCsrf: true,
  errorMessage: 'Failed to compute analytics',
})
