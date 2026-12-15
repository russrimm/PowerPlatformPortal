import { NextResponse } from 'next/server'
import { z } from 'zod'
import { toClientError } from '@/lib/api-errors'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { fetchODataJson } from '@/lib/dataversePagination'
import {
  toDataverseDateTime,
  TranscriptReadError,
  transcriptApiBase,
  transcriptHeaders,
} from '@/lib/copilot-studio/transcripts/loader.server'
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
import type { SessionMeta } from '@/types/agentAnalytics'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 120

const LOG_PREFIX = 'Dataverse Bot Analytics'
const NO_STORE = { 'Cache-Control': 'private, no-store' }
const DAY_MS = 24 * 60 * 60 * 1000
const SESSION_ROW_CAP = 1000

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

interface BotSessionRow {
  createdon?: string
  msdyn_sessionoutcome?: string | number
  msdyn_starttime?: string
  msdyn_endtime?: string
}

const round2 = (value: number) => Math.round(value * 100) / 100

function conversationsByDay(sessions: SessionMeta[]) {
  const counts = new Map<string, number>()
  for (const session of sessions) counts.set(session.dateKey, (counts.get(session.dateKey) ?? 0) + 1)
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, count]) => ({ date, count }))
}

function calcSessionAnalytics(
  rows: BotSessionRow[],
  botId: string,
  startDate: string,
  endDate: string,
  truncated: boolean,
) {
  const totalSessions = rows.length
  const outcomes = new Map<string, number>()
  const sessionsByDay = new Map<string, number>()
  let totalDuration = 0
  let sessionsWithDuration = 0

  for (const row of rows) {
    const raw = row.msdyn_sessionoutcome
    const outcome = typeof raw === 'string' && raw.trim() ? raw : raw != null ? String(raw) : 'unknown'
    outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1)

    const startTs = typeof row.msdyn_starttime === 'string' ? Date.parse(row.msdyn_starttime) : Number.NaN
    const endTs = typeof row.msdyn_endtime === 'string' ? Date.parse(row.msdyn_endtime) : Number.NaN
    if (Number.isFinite(startTs) && Number.isFinite(endTs) && endTs >= startTs) {
      totalDuration += (endTs - startTs) / 1000
      sessionsWithDuration += 1
    }

    const created = typeof row.createdon === 'string' ? Date.parse(row.createdon) : Number.NaN
    if (Number.isFinite(created)) {
      const key = new Date(created).toISOString().slice(0, 10)
      sessionsByDay.set(key, (sessionsByDay.get(key) ?? 0) + 1)
    }
  }

  return {
    botId,
    startDate,
    endDate,
    totalSessions,
    averageSessionDurationSeconds: sessionsWithDuration > 0 ? round2(totalDuration / sessionsWithDuration) : 0,
    outcomeBreakdown: [...outcomes.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([outcome, count]) => ({
        outcome,
        count,
        percentage: totalSessions > 0 ? round2((count / totalSessions) * 100) : 0,
      })),
    sessionsByDay: [...sessionsByDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, count]) => ({ date, count })),
    truncated,
  }
}

/** Reads the optional bot-session table. Any failure yields `null`; it never fails the request. */
async function readBotSessions(
  instanceUrl: string,
  botId: string,
  token: string,
  startIso: string,
  endIso: string,
): Promise<{ rows: BotSessionRow[]; truncated: boolean } | null> {
  const filter =
    `_msdyn_botid_value eq ${botId} and createdon ge ${toDataverseDateTime(startIso)}` +
    ` and createdon le ${toDataverseDateTime(endIso)}`
  const url =
    `${transcriptApiBase(instanceUrl)}/msdyn_botsessions` +
    '?$select=msdyn_botsessionid,msdyn_sessionoutcome,createdon,msdyn_starttime,msdyn_endtime' +
    `&$filter=${encodeURIComponent(filter)}&$top=${SESSION_ROW_CAP}&$count=true`
  try {
    const page = await fetchODataJson<{ value?: BotSessionRow[]; '@odata.count'?: number }>(url, {
      headers: transcriptHeaders(token),
      timeoutMs: 15_000,
      errorFactory: (status) => new TranscriptReadError(status),
    })
    const rows = Array.isArray(page.value) ? page.value : []
    const count = page['@odata.count']
    const truncated = typeof count === 'number' ? count > rows.length : rows.length >= SESSION_ROW_CAP
    return { rows, truncated }
  } catch (err) {
    if (err instanceof TranscriptReadError) logUpstreamFailure(LOG_PREFIX, { status: err.status })
    else logger.warn(`[${LOG_PREFIX}] Bot session read failed`, { errorName: err instanceof Error ? err.name : typeof err })
    return null
  }
}

export const POST = withRouteTemplate(async ({ request, session: caller }) => {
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

    const [read, sessionRead] = await Promise.all([
      readAgentAnalyticsShared(caller, {
        instanceUrl,
        botId,
        token,
        window: { startIso, endIso: parsed.data.endDate },
        chartWindowDays,
        includeTests: false,
      }),
      readBotSessions(instanceUrl, botId, token, startIso, endIso),
    ])

    const { analytics, sampling } = read
    const total = analytics.totalSessions
    const escalatedCount = analytics.quality.escalatedSessions
    const conversation = {
      botId,
      startDate: startIso,
      endDate: endIso,
      totalConversations: total,
      averageMessagesPerConversation: round2(analytics.avgMessagesPerSession),
      averageUserMessagesPerConversation: total > 0 ? round2(analytics.totalUserQuestions / total) : 0,
      averageDurationSeconds: round2(analytics.avgDurationSeconds),
      escalatedCount,
      escalationRate: total > 0 ? round2((escalatedCount / total) * 100) : 0,
      conversationsByDay: conversationsByDay(read.sessions),
      sampling,
      truncated: sampling.truncated,
    }

    const session = sessionRead
      ? calcSessionAnalytics(sessionRead.rows, botId, startIso, endIso, sessionRead.truncated)
      : {
          botId,
          startDate: startIso,
          endDate: endIso,
          totalSessions: 0,
          note: 'Session data not available. Use conversation analytics (transcripts) for coverage.',
        }

    return NextResponse.json(
      {
        success: true,
        botId,
        conversation,
        session,
        sampling,
        truncated: sampling.truncated,
        partial: sampling.truncated || sessionRead?.truncated === true,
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
    return toClientError(err, { fallback: 'Failed to compute bot analytics', status: 500, logPrefix: LOG_PREFIX })
  }
}, {
  permission: 'portal.read',
  requireCsrf: true,
  errorMessage: 'Failed to compute bot analytics',
})
