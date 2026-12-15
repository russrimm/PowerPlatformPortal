import { NextResponse } from 'next/server'
import { z } from 'zod'
import { toClientError } from '@/lib/api-errors'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { fetchODataJson } from '@/lib/dataversePagination'
import {
  activityRole,
  activityTimeMs,
  activityValueType,
  asObject,
  extractTranscriptActivities,
} from '@/lib/copilot-studio/transcripts/activities'
import { TranscriptReadError, transcriptApiBase, transcriptHeaders } from '@/lib/copilot-studio/transcripts/loader.server'
import { transcriptReadFailureResponse } from '@/lib/copilot-studio/transcripts/readFailure.server'
import { logger } from '@/lib/logger'
import { withRouteTemplate } from '@/lib/routeTemplate'
import { GuidSchema } from '@/lib/schemas/primitives'
import { logUpstreamFailure } from '@/lib/upstreamFailure'
import { GUID_RE, isValidDataverseUrl } from '@/lib/validators'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const LOG_PREFIX = 'Dataverse Parse Transcript'
const NO_STORE = { 'Cache-Control': 'private, no-store' }

/** Copilot Studio stores at most 1 MB per row; this only bounds work on a malformed or edited row. */
const MAX_CONTENT_CHARS = 2 * 1024 * 1024
const MAX_MESSAGES = 500
const MAX_TEXT_CHARS = 2000
const MAX_NAME_CHARS = 200
const MAX_TOPICS = 50

const BodySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  transcriptId: GuidSchema,
})

interface TranscriptRow {
  conversationtranscriptid?: string
  createdon?: string
  conversationstarttime?: string
  statecode?: number | null
  content?: string | null
  _bot_conversationtranscriptid_value?: string | null
}

const SELECT = [
  'conversationtranscriptid',
  'createdon',
  'conversationstarttime',
  'statecode',
  'content',
  'metadata',
  '_bot_conversationtranscriptid_value',
].join(',')

function isoOrNull(ms: number | null): string | null {
  if (ms === null) return null
  const date = new Date(ms)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function clip(value: string, max: number): { text: string; clipped: boolean } {
  return value.length > max ? { text: value.slice(0, max), clipped: true } : { text: value, clipped: false }
}

const notFound = () =>
  NextResponse.json({ error: 'Transcript not found', code: 'transcript_not_found' }, { status: 404, headers: NO_STORE })

export const POST = withRouteTemplate(async ({ request }) => {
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

  const { instanceUrl, transcriptId } = parsed.data

  try {
    const token = await getDataverseTokenForUser(instanceUrl)
    if (!token) {
      return NextResponse.json(
        { error: 'Failed to acquire Dataverse token', requiresAuth: true },
        { status: 401, headers: NO_STORE },
      )
    }

    const row = await fetchODataJson<TranscriptRow>(
      `${transcriptApiBase(instanceUrl)}/conversationtranscripts(${transcriptId})?$select=${SELECT}`,
      {
        headers: transcriptHeaders(token),
        timeoutMs: 15_000,
        errorFactory: (status) => new TranscriptReadError(status),
      },
    )

    // Only agent transcripts are served, and rows deactivated by the retention job are treated as gone.
    const botId = row._bot_conversationtranscriptid_value
    const inactive = typeof row.statecode === 'number' && row.statecode !== 0
    if (typeof botId !== 'string' || !GUID_RE.test(botId) || inactive) return notFound()

    const content = typeof row.content === 'string' ? row.content : null
    if (content !== null && content.length > MAX_CONTENT_CHARS) {
      return NextResponse.json(
        { error: 'This transcript is too large to display.', code: 'transcript_too_large' },
        { status: 413, headers: NO_STORE },
      )
    }

    const topics = new Set<string>()
    let wasEscalated = false
    let csatRating: number | null = null
    let totalMessages = 0
    let truncated = false
    const messages: Array<{
      role: 'user' | 'bot' | null
      fromName: string | null
      text: string | null
      timestamp: string | null
      type: string | null
      attachmentCount: number
    }> = []

    for (const raw of extractTranscriptActivities(content)) {
      const activity = asObject(raw)
      if (!activity) continue

      const kind = (activityValueType(activity) ?? '').toLowerCase()
      const value = asObject(activity.value)
      const type = typeof activity.type === 'string' ? activity.type : null
      const isHandoff = type === 'handoff' || activity.name === 'handoff.initiate'
      if (isHandoff) wasEscalated = true

      if (kind === 'sessioninfo') {
        const outcome = value?.outcome
        if (typeof outcome === 'string' && outcome.toLowerCase() === 'escalated') wasEscalated = true
      } else if (kind === 'intentrecognition') {
        const name = asObject(value?.triggeredIntent)?.topicName ?? value?.topicName
        if (typeof name === 'string' && name.trim() && topics.size < MAX_TOPICS) {
          topics.add(clip(name.trim(), MAX_NAME_CHARS).text)
        }
      } else if (kind === 'csatsurveyresponse') {
        const score = typeof value?.score === 'number' ? value.score : value?.rating
        if (typeof score === 'number' && Number.isFinite(score)) csatRating = score
      }

      const rawText = typeof activity.text === 'string' && activity.text ? activity.text : null
      const attachmentCount = Array.isArray(activity.attachments) ? activity.attachments.length : 0
      if (!rawText && attachmentCount === 0 && !isHandoff) continue

      totalMessages++
      if (messages.length >= MAX_MESSAGES) {
        truncated = true
        continue
      }
      const text = rawText === null ? null : clip(rawText, MAX_TEXT_CHARS)
      if (text?.clipped) truncated = true
      const role = activityRole(activity)
      const fromName = asObject(activity.from)?.name
      messages.push({
        role: role === 'other' ? null : role,
        fromName: typeof fromName === 'string' ? clip(fromName, MAX_NAME_CHARS).text : null,
        text: text?.text ?? null,
        timestamp: isoOrNull(activityTimeMs(activity)),
        type,
        attachmentCount,
      })
    }

    return NextResponse.json(
      {
        success: true,
        transcriptId: row.conversationtranscriptid ?? transcriptId,
        createdOn: row.createdon ?? null,
        conversationStartTime: row.conversationstarttime ?? null,
        messageCount: totalMessages,
        topics: [...topics],
        wasEscalated,
        csatRating,
        messages,
        truncated,
      },
      { headers: NO_STORE },
    )
  } catch (err) {
    if (isDelegatedAuthRequiredError(err)) throw err

    if (err instanceof TranscriptReadError) {
      logUpstreamFailure(LOG_PREFIX, { status: err.status })
      // A missing record and a missing table both answer 404; neither can be told apart without the body.
      if (err.status === 404) return notFound()
    } else {
      logger.error(`[${LOG_PREFIX}] Failed`, { errorName: err instanceof Error ? err.name : typeof err })
    }
    const mapped = transcriptReadFailureResponse(err)
    if (mapped) return mapped
    return toClientError(err, { fallback: 'Failed to fetch conversation transcript', status: 500, logPrefix: LOG_PREFIX })
  }
}, {
  permission: 'portal.read',
  requireCsrf: true,
  errorMessage: 'Failed to fetch conversation transcript',
})
