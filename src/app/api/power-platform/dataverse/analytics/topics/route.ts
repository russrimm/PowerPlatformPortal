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
}

function toDataverseDateTimeLiteral(iso: string): string {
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

function getActivities(transcript: Transcript): any[] {
  const parsed = safeJsonParse(transcript.content)
  return Array.isArray(parsed?.activities) ? parsed.activities : []
}

function extractTopicsFromActivities(activities: any[]): { mentions: Map<string, number>; uniqueTopics: Set<string> } {
  const mentions = new Map<string, number>()
  const uniqueTopics = new Set<string>()

  for (const activity of activities) {
    const topicName = activity?.channelData?.topicName
    if (typeof topicName !== 'string') continue
    const normalized = topicName.trim()
    if (!normalized) continue
    uniqueTopics.add(normalized)
    mentions.set(normalized, (mentions.get(normalized) ?? 0) + 1)
  }

  return { mentions, uniqueTopics }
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

  const transcriptFilter = `(_bot_conversationtranscriptid_value eq '${parsedBody.botId}' and createdon ge ${startLiteral} and createdon le ${endLiteral})`
  const transcriptQuery = `/conversationtranscripts?$filter=${encodeURIComponent(transcriptFilter)}&$select=conversationtranscriptid,createdon,content&$orderby=createdon desc&$top=5000`
  const transcriptRes = await dataverseGetJson(parsedBody.instanceUrl, transcriptQuery)

  if (!transcriptRes.ok) {
    return Response.json(
      { error: 'Failed to query conversation transcripts', status: transcriptRes.status, details: transcriptRes.json },
      { status: transcriptRes.status },
    )
  }

  const transcripts: Transcript[] = Array.isArray(transcriptRes.json?.value) ? transcriptRes.json.value : []
  const totalConversations = transcripts.length

  const topicMentions = new Map<string, number>()
  const topicConversations = new Map<string, number>()

  for (const transcript of transcripts) {
    const activities = getActivities(transcript)
    const { mentions, uniqueTopics } = extractTopicsFromActivities(activities)

    for (const [topic, count] of mentions.entries()) {
      topicMentions.set(topic, (topicMentions.get(topic) ?? 0) + count)
    }
    for (const topic of uniqueTopics.values()) {
      topicConversations.set(topic, (topicConversations.get(topic) ?? 0) + 1)
    }
  }

  const topics = [...new Set([...topicMentions.keys(), ...topicConversations.keys()])]
    .map((topicName) => {
      const conversations = topicConversations.get(topicName) ?? 0
      const mentions = topicMentions.get(topicName) ?? 0
      return {
        topicName,
        conversations,
        mentions,
        percentageOfConversations: totalConversations > 0 ? Math.round((conversations / totalConversations) * 10000) / 100 : 0,
      }
    })
    .sort((a, b) => b.conversations - a.conversations || b.mentions - a.mentions || a.topicName.localeCompare(b.topicName))

  return Response.json({
    success: true,
    botId: parsedBody.botId,
    startDate: startIso,
    endDate: endIso,
    totalConversations,
    topics,
  })
}
