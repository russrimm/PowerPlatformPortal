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

function extractRatingFromTranscript(transcript: Transcript): number | null {
  const metadata = safeJsonParse(transcript.metadata)
  const content = safeJsonParse(transcript.content)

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

  // 1) Metadata is often the most direct signal.
  const metaRating = findFirstNumberDeep(metadata, ratingKeys)
  if (metaRating !== null) return metaRating

  // 2) Scan activities for embedded rating signals.
  const activities: any[] = Array.isArray(content?.activities) ? content.activities : []
  for (const activity of activities) {
    const channelRating = findFirstNumberDeep(activity?.channelData, ratingKeys, 3)
    if (channelRating !== null) return channelRating
    const valueRating = findFirstNumberDeep(activity?.value, ratingKeys, 3)
    if (valueRating !== null) return valueRating
    const entitiesRating = Array.isArray(activity?.entities)
      ? activity.entities.map((e: any) => findFirstNumberDeep(e, ratingKeys, 2)).find((n: any) => n !== null)
      : null
    if (typeof entitiesRating === 'number') return entitiesRating
  }

  return null
}

function normalizeRating(rating: number): number | null {
  // Accept common CSAT ranges: 1-5, 0-10, 1-10.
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

  const nowIso = new Date().toISOString()
  const startIso = parsedBody.startDate ?? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
  const endIso = parsedBody.endDate ?? nowIso
  const startLiteral = toDataverseDateTimeLiteral(startIso)
  const endLiteral = toDataverseDateTimeLiteral(endIso)

  const transcriptFilter = `(_bot_conversationtranscriptid_value eq '${parsedBody.botId}' and createdon ge ${startLiteral} and createdon le ${endLiteral})`
  const transcriptQuery = `/conversationtranscripts?$filter=${encodeURIComponent(transcriptFilter)}&$select=conversationtranscriptid,createdon,content,metadata&$orderby=createdon desc&$top=5000`
  const transcriptRes = await dataverseGetJson(parsedBody.instanceUrl, transcriptQuery)

  if (!transcriptRes.ok) {
    return Response.json(
      { error: 'Failed to query conversation transcripts', status: transcriptRes.status, details: transcriptRes.json },
      { status: transcriptRes.status },
    )
  }

  const transcripts: Transcript[] = Array.isArray(transcriptRes.json?.value) ? transcriptRes.json.value : []
  const totalConversations = transcripts.length

  const distribution = new Map<string, number>()
  let ratingsCount = 0
  let ratingsSum = 0
  let minRating: number | null = null
  let maxRating: number | null = null

  for (const transcript of transcripts) {
    const raw = extractRatingFromTranscript(transcript)
    if (raw === null) continue
    const rating = normalizeRating(raw)
    if (rating === null) continue

    const key = String(rating)
    distribution.set(key, (distribution.get(key) ?? 0) + 1)
    ratingsCount += 1
    ratingsSum += rating
    minRating = minRating === null ? rating : Math.min(minRating, rating)
    maxRating = maxRating === null ? rating : Math.max(maxRating, rating)
  }

  const ratings = [...distribution.entries()]
    .map(([rating, count]) => ({
      rating,
      count,
      percentage: ratingsCount > 0 ? Math.round((count / ratingsCount) * 10000) / 100 : 0,
    }))
    .sort((a, b) => Number(a.rating) - Number(b.rating))

  return Response.json({
    success: true,
    botId: parsedBody.botId,
    startDate: startIso,
    endDate: endIso,
    totalConversations,
    totalRatedConversations: ratingsCount,
    ratingAverage: ratingsCount > 0 ? Math.round((ratingsSum / ratingsCount) * 100) / 100 : null,
    ratingMin: minRating,
    ratingMax: maxRating,
    ratings,
  })
}
