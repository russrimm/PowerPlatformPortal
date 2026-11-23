import { z } from 'zod'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { isValidDataverseUrl } from '@/lib/validators'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const BodySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  transcriptId: z.string().min(1),
})

type Transcript = {
  conversationtranscriptid?: string
  createdon?: string
  content?: string
  metadata?: string
}

function safeJsonParse(value: string | undefined): any | null {
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function coerceNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function findFirstNumberDeep(obj: any, keys: string[], maxDepth = 4): number | null {
  if (!obj || typeof obj !== 'object') return null
  if (maxDepth <= 0) return null

  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      const n = coerceNumber(obj[key])
      if (n !== null) return n
    }
  }

  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object') {
      const found = findFirstNumberDeep(value, keys, maxDepth - 1)
      if (found !== null) return found
    }
  }

  return null
}

function extractRating(transcript: Transcript, activities: any[]): number | null {
  const ratingKeys = [
    'csat',
    'csatScore',
    'csatscore',
    'rating',
    'score',
    'value',
    'customerSatisfaction',
    'satisfaction',
    'satisfactionScore',
  ]

  const metadata = safeJsonParse(transcript.metadata)
  const metaRating = findFirstNumberDeep(metadata, ratingKeys)
  if (metaRating !== null) return metaRating

  for (const activity of activities) {
    const channelRating = findFirstNumberDeep(activity?.channelData, ratingKeys, 3)
    if (channelRating !== null) return channelRating
    const valueRating = findFirstNumberDeep(activity?.value, ratingKeys, 3)
    if (valueRating !== null) return valueRating
  }

  return null
}

function normalizeRating(rating: number): number | null {
  if (!Number.isFinite(rating)) return null
  if (rating < 0) return null
  if (rating > 10) return null
  return rating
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

  const path = `/conversationtranscripts(${encodeURIComponent(parsedBody.transcriptId)})?$select=conversationtranscriptid,createdon,content,metadata`
  const transcriptRes = await dataverseGetJson(parsedBody.instanceUrl, path)

  if (!transcriptRes.ok) {
    return Response.json(
      { error: 'Failed to fetch conversation transcript', status: transcriptRes.status, details: transcriptRes.json },
      { status: transcriptRes.status },
    )
  }

  const transcript: Transcript = transcriptRes.json
  const parsedContent = safeJsonParse(transcript.content)
  const activities: any[] = Array.isArray(parsedContent?.activities) ? parsedContent.activities : []

  const topics = new Set<string>()
  let wasEscalated = false

  const messages = activities
    .map((activity) => {
      const topicName = activity?.channelData?.topicName
      if (typeof topicName === 'string' && topicName.trim()) topics.add(topicName.trim())

      const activityType = activity?.type
      if (activityType === 'handoff' || activity?.channelData?.escalated === true) {
        wasEscalated = true
      }

      const role = activity?.from?.role
      const fromName = activity?.from?.name
      const text = typeof activity?.text === 'string' ? activity.text : null
      const timestamp = typeof activity?.timestamp === 'string' ? activity.timestamp : null
      const type = typeof activity?.type === 'string' ? activity.type : null
      const attachmentCount = Array.isArray(activity?.attachments) ? activity.attachments.length : 0

      return {
        role: typeof role === 'string' ? role : null,
        fromName: typeof fromName === 'string' ? fromName : null,
        text,
        timestamp,
        type,
        attachmentCount,
      }
    })
    .filter((m) => m.text || m.type || m.attachmentCount > 0)

  const rawRating = extractRating(transcript, activities)
  const rating = rawRating !== null ? normalizeRating(rawRating) : null

  return Response.json({
    success: true,
    transcriptId: transcript.conversationtranscriptid ?? parsedBody.transcriptId,
    createdOn: transcript.createdon ?? null,
    messageCount: messages.length,
    topics: [...topics],
    wasEscalated,
    csatRating: rating,
    messages,
  })
}
