import { NextResponse } from 'next/server'
import { z } from 'zod'
import { toClientError } from '@/lib/api-errors'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { TranscriptReadError } from '@/lib/copilot-studio/transcripts/loader.server'
import {
  assertCanReadTranscripts,
  readAgentAnalyticsShared,
  transcriptReadFailureResponse,
} from '@/lib/copilot-studio/transcripts/readFailure.server'
import { logger } from '@/lib/logger'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { GuidSchema } from '@/lib/schemas/primitives'
import { logUpstreamFailure } from '@/lib/upstreamFailure'
import { isValidDataverseUrl } from '@/lib/validators'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 120

const LOG_PREFIX = 'Dataverse CSAT Analytics'
const NO_STORE = { 'Cache-Control': 'private, no-store' }
const DAY_MS = 24 * 60 * 60 * 1000

const BodySchema = z.object({
    instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
    botId: GuidSchema,
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().optional(),
  })
  .refine(
    ({ startDate, endDate }) => !startDate || !endDate || Date.parse(startDate) <= Date.parse(endDate),
    { message: 'startDate must not be after endDate', path: ['startDate'] },
  )

const round2 = (value: number) => Math.round(value * 100) / 100

export const POST = withRouteTemplate(async ({ request, session }) => {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400, headers: NO_STORE })
  }

  const parsed = BodySchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid request body', details: parsed.error.flatten().fieldErrors },
      { status: 400, headers: NO_STORE },
    )
  }

  const { instanceUrl, botId } = parsed.data
  const nowMs = Date.now()
  const startIso = parsed.data.startDate ?? new Date(nowMs - 30 * DAY_MS).toISOString()
  const endIso = parsed.data.endDate ?? new Date(nowMs).toISOString()
  const chartWindowDays = Math.min(90, Math.max(1, Math.ceil((Date.parse(endIso) - Date.parse(startIso)) / DAY_MS)))

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) {
      return NextResponse.json(
        { error: 'Failed to acquire Dataverse token', requiresAuth: true },
        { status: 401, headers: NO_STORE },
      )
    }
    await assertCanReadTranscripts(instanceUrl, botId, token)

    // Ratings come only from CSATSurveyResponse activities, which the shared engine reads.
    // The bot, topics, and CSAT panels load together and share one read.
    const { analytics, sampling } = await readAgentAnalyticsShared(session, {
      instanceUrl,
      botId,
      token,
      window: { startIso, endIso: parsed.data.endDate },
      chartWindowDays,
      includeTests: false,
    })

    const rated = analytics.csatResponseCount
    const ratings = analytics.csatDistribution.map(({ score, count }) => ({
      rating: String(score),
      count,
      percentage: rated > 0 ? round2((count / rated) * 100) : 0,
    }))

    return NextResponse.json(
      {
        success: true,
        botId,
        startDate: startIso,
        endDate: endIso,
        totalConversations: analytics.totalSessions,
        totalRatedConversations: rated,
        ratingAverage: analytics.csatAverage === null ? null : round2(analytics.csatAverage),
        ratingMin: analytics.csatDistribution.length > 0 ? analytics.csatDistribution[0].score : null,
        ratingMax:
          analytics.csatDistribution.length > 0
            ? analytics.csatDistribution[analytics.csatDistribution.length - 1].score
            : null,
        ratings,
        sampling,
        truncated: sampling.truncated,
        partial: sampling.truncated,
      },
      { headers: NO_STORE },
    )
  } catch (err) {
    if (isDelegatedAuthRequiredError(err)) throw err

    if (err instanceof TranscriptReadError) {
      logUpstreamFailure(LOG_PREFIX, { status: err.status })
    } else {
      logger.error(`[${LOG_PREFIX}] Failed`, { errorName: err instanceof Error ? err.name : typeof err })
    }
    const mapped = transcriptReadFailureResponse(err)
    if (mapped) return mapped
    return toClientError(err, { fallback: 'Failed to compute CSAT analytics', status: 500, logPrefix: LOG_PREFIX })
  }
}, {
  permission: 'portal.read',
  requireCsrf: true,
  errorMessage: 'Failed to compute CSAT analytics',
})
