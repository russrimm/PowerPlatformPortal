import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { GUID_RE, isValidDataverseUrl } from '@/lib/validators'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const BodySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  botId: z.string().regex(GUID_RE, 'Invalid botId'),
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().optional(),
})

type Transcript = {
  createdon?: string
  content?: string
  metadata?: string
}

type BotSession = {
  createdon?: string
  msdyn_sessionoutcome?: string | number
  msdyn_starttime?: string
  msdyn_endtime?: string
}

function toDataverseDateTimeLiteral(iso: string): string {
  // Dataverse OData filters accept `yyyy-MM-ddTHH:mm:ssZ` (no milliseconds).
  return iso.replace(/\.\d{3}Z$/, 'Z')
}

function safeJsonParse(value: string | undefined): any | null {
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function enrichTranscript(transcript: Transcript) {
  const parsed = safeJsonParse(transcript.content)
  const activities: any[] = Array.isArray(parsed?.activities) ? parsed.activities : []

  const activityCount = activities.length
  let userMessageCount = 0
  let botMessageCount = 0
  let wasEscalated = false
  const topicsTriggered = new Set<string>()
  let firstTime: number | null = null
  let lastTime: number | null = null

  for (const activity of activities) {
    const role = activity?.from?.role
    if (role === 'user') userMessageCount += 1
    if (role === 'bot') botMessageCount += 1

    const topicName = activity?.channelData?.topicName
    if (typeof topicName === 'string' && topicName.trim()) topicsTriggered.add(topicName)

    const activityType = activity?.type
    if (activityType === 'handoff' || activity?.channelData?.escalated === true) {
      wasEscalated = true
    }

    const ts = typeof activity?.timestamp === 'string' ? Date.parse(activity.timestamp) : NaN
    if (Number.isFinite(ts)) {
      if (firstTime === null || ts < firstTime) firstTime = ts
      if (lastTime === null || ts > lastTime) lastTime = ts
    }
  }

  const durationSeconds = firstTime != null && lastTime != null ? Math.max(0, (lastTime - firstTime) / 1000) : 0

  return {
    activityCount,
    userMessageCount,
    botMessageCount,
    wasEscalated,
    durationSeconds,
    topicsTriggered: [...topicsTriggered],
  }
}

function calcConversationAnalytics(transcripts: Transcript[], botId: string, startDate: string, endDate: string) {
  const totalConversations = transcripts.length
  let totalMessages = 0
  let totalUserMessages = 0
  let escalatedCount = 0
  let totalDuration = 0

  const conversationsByDay = new Map<string, number>()

  for (const transcript of transcripts) {
    const enriched = enrichTranscript(transcript)
    totalMessages += enriched.activityCount
    totalUserMessages += enriched.userMessageCount
    totalDuration += enriched.durationSeconds
    if (enriched.wasEscalated) escalatedCount += 1

    const createdOn = transcript.createdon
    if (typeof createdOn === 'string') {
      const date = new Date(createdOn)
      if (!Number.isNaN(date.getTime())) {
        const key = date.toISOString().slice(0, 10)
        conversationsByDay.set(key, (conversationsByDay.get(key) ?? 0) + 1)
      }
    }
  }

  const conversationsByDayArray = [...conversationsByDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, count]) => ({ date, count }))

  return {
    botId,
    startDate,
    endDate,
    totalConversations,
    averageMessagesPerConversation: totalConversations > 0 ? Math.round((totalMessages / totalConversations) * 100) / 100 : 0,
    averageUserMessagesPerConversation: totalConversations > 0 ? Math.round((totalUserMessages / totalConversations) * 100) / 100 : 0,
    averageDurationSeconds: totalConversations > 0 ? Math.round((totalDuration / totalConversations) * 100) / 100 : 0,
    escalatedCount,
    escalationRate: totalConversations > 0 ? Math.round((escalatedCount / totalConversations) * 10000) / 100 : 0,
    conversationsByDay: conversationsByDayArray,
  }
}

function calcSessionAnalytics(sessions: BotSession[], botId: string, startDate: string, endDate: string) {
  const totalSessions = sessions.length
  const outcomes = new Map<string, number>()
  const sessionsByDay = new Map<string, number>()
  let totalDuration = 0
  let sessionsWithDuration = 0

  for (const session of sessions) {
    const outcomeRaw = session.msdyn_sessionoutcome
    const outcome = typeof outcomeRaw === 'string' && outcomeRaw.trim() ? outcomeRaw : (outcomeRaw != null ? String(outcomeRaw) : 'unknown')
    outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1)

    const startTs = typeof session.msdyn_starttime === 'string' ? Date.parse(session.msdyn_starttime) : NaN
    const endTs = typeof session.msdyn_endtime === 'string' ? Date.parse(session.msdyn_endtime) : NaN
    if (Number.isFinite(startTs) && Number.isFinite(endTs) && endTs >= startTs) {
      totalDuration += (endTs - startTs) / 1000
      sessionsWithDuration += 1
    }

    const createdOn = session.createdon
    if (typeof createdOn === 'string') {
      const date = new Date(createdOn)
      if (!Number.isNaN(date.getTime())) {
        const key = date.toISOString().slice(0, 10)
        sessionsByDay.set(key, (sessionsByDay.get(key) ?? 0) + 1)
      }
    }
  }

  const outcomeBreakdown = [...outcomes.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([outcome, count]) => ({
      outcome,
      count,
      percentage: totalSessions > 0 ? Math.round((count / totalSessions) * 10000) / 100 : 0,
    }))

  const sessionsByDayArray = [...sessionsByDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, count]) => ({ date, count }))

  return {
    botId,
    startDate,
    endDate,
    totalSessions,
    averageSessionDurationSeconds: sessionsWithDuration > 0 ? Math.round((totalDuration / sessionsWithDuration) * 100) / 100 : 0,
    outcomeBreakdown,
    sessionsByDay: sessionsByDayArray,
  }
}

async function dataverseGetJson(instanceUrl: string, pathAndQuery: string) {
  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) {
    return { ok: false as const, status: 401, json: { error: 'Failed to acquire Dataverse token' } }
  }

  const baseUrl = `${instanceUrl.replace(/\/$/, '')}/api/data/v9.2`
  const url = `${baseUrl}${pathAndQuery.startsWith('/') ? '' : '/'}${pathAndQuery}`

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-Version': '4.0',
      'OData-MaxVersion': '4.0',
      Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"'
    },
  })

  const text = await response.text()
  const json = (() => {
    try {
      return text ? JSON.parse(text) : null
    } catch {
      return { raw: text }
    }
  })()

  return { ok: response.ok, status: response.status, json }
}

export async function POST(req: Request) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  let parsedBody: z.infer<typeof BodySchema>
  try {
    const body = await req.json()
    const result = BodySchema.safeParse(body)
    if (!result.success) {
      return Response.json({ error: 'Invalid request body', details: result.error.flatten() }, { status: 400 })
    }
    parsedBody = result.data
  } catch {
    return Response.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const nowIso = new Date().toISOString()
  const startIso = parsedBody.startDate ?? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
  const endIso = parsedBody.endDate ?? nowIso

  const startLiteral = toDataverseDateTimeLiteral(startIso)
  const endLiteral = toDataverseDateTimeLiteral(endIso)

  // Conversation transcripts
  const transcriptFilter = `(_bot_conversationtranscriptid_value eq '${parsedBody.botId}' and createdon ge ${startLiteral} and createdon le ${endLiteral})`
  const transcriptQuery = `/conversationtranscripts?$filter=${encodeURIComponent(transcriptFilter)}&$select=conversationtranscriptid,createdon,content,metadata&$orderby=createdon desc&$top=5000`
  const transcriptRes = await dataverseGetJson(parsedBody.instanceUrl, transcriptQuery)
  if (!transcriptRes.ok) {
    return Response.json({ error: 'Failed to query conversation transcripts', status: transcriptRes.status, details: transcriptRes.json }, { status: transcriptRes.status })
  }

  const transcripts: Transcript[] = Array.isArray(transcriptRes.json?.value) ? transcriptRes.json.value : []
  const conversation = calcConversationAnalytics(transcripts, parsedBody.botId, startIso, endIso)

  // Session analytics from msdyn_botsessions (if available)
  const sessionFilter = `(_msdyn_botid_value eq '${parsedBody.botId}' and createdon ge ${startLiteral} and createdon le ${endLiteral})`
  const sessionQuery = `/msdyn_botsessions?$filter=${encodeURIComponent(sessionFilter)}&$select=msdyn_botsessionid,msdyn_sessionoutcome,createdon,msdyn_starttime,msdyn_endtime&$top=5000`
  const sessionRes = await dataverseGetJson(parsedBody.instanceUrl, sessionQuery)
  let sessionAnalytics: any
  if (!sessionRes.ok) {
    sessionAnalytics = {
      botId: parsedBody.botId,
      startDate: startIso,
      endDate: endIso,
      totalSessions: 0,
      note: 'Session data not available. Use conversation analytics (transcripts) for coverage.'
    }
  } else {
    const sessions: BotSession[] = Array.isArray(sessionRes.json?.value) ? sessionRes.json.value : []
    sessionAnalytics = calcSessionAnalytics(sessions, parsedBody.botId, startIso, endIso)
  }

  return Response.json({
    success: true,
    botId: parsedBody.botId,
    conversation,
    session: sessionAnalytics,
  })
}
