import { z } from 'zod'
import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { GUID_RE, isSameCollectionUrl, isValidDataverseUrl } from '@/lib/validators'
import { logSensitiveActionSuccess } from '@/lib/securityAudit'
import {
  boundTranscriptActivities,
  TranscriptActivitiesTooLargeError,
} from '@/lib/copilot-studio/transcriptActivityGrouping'
import { activityReportsError } from '@/lib/copilot-studio/debugger/parse'
import { describeTranscriptFiles } from '@/lib/copilot-studio/transcriptFiles'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 30

// Conversation content is end-user data: it is read per request with the
// caller's Dataverse token and never stored in a shared response cache, so a
// revoked role takes effect immediately and Refresh returns current data.
const NO_STORE = { 'Cache-Control': 'private, no-store' }

const BodySchema = z.object({
  instanceUrl: z.string().trim().refine(isValidDataverseUrl, 'Invalid Dataverse URL'),
  botId: z.string().regex(GUID_RE, 'Invalid botId'),
  /** Fetch a single transcript's full activity log by ID */
  transcriptId: z.string().regex(GUID_RE, 'Invalid transcriptId').optional(),
  top: z.number().int().min(1).max(100).default(50),
  /**
   * Opaque `@odata.nextLink` returned by a previous page. Dataverse has no
   * `$skip`, so forward paging is cursor-based. Because this value round-trips
   * through the browser it is untrusted, and is checked against this
   * environment's own collection URL before it is followed.
   */
  nextLink: z.string().url().optional(),
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().optional(),
})

export type Activity = {
  [key: string]: unknown
  id?: string
  type?: string
  timestamp?: string | number
  from?: { id?: string; name?: string; role?: string | number }
  text?: string
  name?: string
  channelData?: { topicName?: string; escalated?: boolean }
}

function safeJsonParse(value: string | undefined): unknown {
  if (!value) return null
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

/**
 * The `content` field in conversationtranscript can be structured two ways:
 *   Format A: { activities: [...] }            ← newer schema
 *   Format B: { text: "<json string>" }        ← older schema where activities are double-encoded
 * This helper normalizes both into Activity[].
 */
function extractActivities(content: string | undefined): Activity[] {
  const parsed = safeJsonParse(content)
  if (!parsed || typeof parsed !== 'object') return []

  const obj = parsed as Record<string, unknown>

  // Format A: direct activities array
  if (Array.isArray(obj.activities)) {
    return obj.activities as Activity[]
  }

  // Format B: activities encoded as a JSON string inside obj.text
  if (typeof obj.text === 'string') {
    const inner = safeJsonParse(obj.text)
    if (inner && typeof inner === 'object' && Array.isArray((inner as Record<string, unknown>).activities)) {
      return (inner as { activities: Activity[] }).activities
    }
  }

  return []
}

function summarize(content: string | undefined) {
  const activities: Activity[] = extractActivities(content)

  let userMessages = 0
  let botMessages = 0
  let wasEscalated = false
  let hasErrors = false
  let firstTs: number | null = null
  let lastTs: number | null = null
  const topics = new Set<string>()

  for (const a of activities) {
    const role = a?.from?.role
    if (role === 'user' || role === 1) userMessages += 1
    if (role === 'bot' || role === 0) botMessages += 1
    const topic = a?.channelData?.topicName
    if (typeof topic === 'string' && topic.trim()) topics.add(topic.trim())
    if (a?.type === 'handoff' || a?.channelData?.escalated === true) wasEscalated = true
    if (!hasErrors && activityReportsError(a)) hasErrors = true
    const rawTs = a?.timestamp
    const ts = typeof rawTs === 'number' ? rawTs * 1000 : typeof rawTs === 'string' ? Date.parse(rawTs) : NaN
    if (Number.isFinite(ts)) {
      if (firstTs === null || ts < firstTs) firstTs = ts
      if (lastTs === null || ts > lastTs) lastTs = ts
    }
  }

  const durationSeconds =
    firstTs != null && lastTs != null ? Math.round(Math.max(0, (lastTs - firstTs) / 1000)) : null

  return {
    messageCount: activities.length,
    userMessages,
    botMessages,
    wasEscalated,
    hasErrors,
    durationSeconds,
    topics: [...topics],
  }
}

export function mapActivities(content: string | undefined): Activity[] {
  return boundTranscriptActivities(extractActivities(content))
}

/**
 * Normalize instanceUrl for use as the Web API base.
 * The Web API requires *.api.crm.dynamics.com for v9.2.
 */
function toApiBase(instanceUrl: string): string {
  let url = instanceUrl.replace(/\/$/, '')
  if (!url.includes('.api.') && url.includes('.crm.dynamics.com')) {
    url = url.replace('.crm.dynamics.com', '.api.crm.dynamics.com')
  }
  return `${url}/api/data/v9.2`
}

interface DvGetOptions {
  /**
   * Emits `Prefer: odata.maxpagesize`, which is how Dataverse pages a
   * collection. Dataverse ignores `$top` when this is set, so callers that page
   * must not send both.
   * @see https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/page-results
   */
  maxPageSize?: number
}

/**
 * Builds the `Prefer` header. The record-count annotations are requested only
 * when paging, so the single-transcript path keeps exactly the header it had.
 */
function buildPreferHeader({ maxPageSize }: DvGetOptions): string {
  const annotations = ['OData.Community.Display.V1.FormattedValue']
  const parts: string[] = []
  if (maxPageSize) {
    parts.push(`odata.maxpagesize=${maxPageSize}`)
    annotations.push(
      'Microsoft.Dynamics.CRM.totalrecordcount',
      'Microsoft.Dynamics.CRM.totalrecordcountlimitexceeded',
    )
  }
  parts.push(`odata.include-annotations="${annotations.join(',')}"`)
  return parts.join(',')
}

/**
 * The only collection a pagination cursor is allowed to address. A cursor
 * arrives from the browser, so `isSameCollectionUrl` compares against this
 * before the URL is fetched with the caller's Dataverse token — otherwise a
 * hand-crafted `nextLink` would turn this route into an SSRF primitive.
 */
function transcriptsCollectionUrl(instanceUrl: string): string {
  return `${toApiBase(instanceUrl)}/conversationtranscripts`
}

async function dvGet(instanceUrl: string, pathAndQuery: string, options: DvGetOptions = {}) {
  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) return { ok: false as const, status: 401, json: null }

  const base = toApiBase(instanceUrl)
  // An `@odata.nextLink` is already absolute and must be used verbatim; Dataverse
  // forbids modifying or re-encoding its `$skiptoken`.
  const url = /^https:\/\//i.test(pathAndQuery)
    ? pathAndQuery
    : `${base}${pathAndQuery.startsWith('/') ? '' : '/'}${pathAndQuery}`

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
      Prefer: buildPreferHeader(options),
    },
    cache: 'no-store',
    redirect: 'error',
  })

  // An upstream error body can echo query text and record details, so a failure
  // carries only its status; the caller maps that to a fixed message.
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined)
    return { ok: false as const, status: res.status, json: null }
  }
  const text = await res.text()
  const json = (() => { try { return text ? JSON.parse(text) : null } catch { return null } })()
  return { ok: true as const, status: res.status, json }
}

/** Fixed, caller-safe responses for an upstream Dataverse failure. */
function upstreamFailureResponse(status: number, fallback: string): NextResponse {
  if (status === 401) {
    return NextResponse.json(
      { error: 'Dataverse did not accept the sign-in for this environment. Sign in again and retry.', requiresAuth: true },
      { status: 401, headers: NO_STORE },
    )
  }
  if (status === 403) {
    return NextResponse.json(
      {
        error:
          'You do not have permission to read conversation transcripts in this environment. ' +
          'The Bot Transcript Viewer security role is required.',
        permissionError: true,
      },
      { status: 403, headers: NO_STORE },
    )
  }
  if (status === 404) {
    return NextResponse.json({ error: 'Transcript not found for this agent.' }, { status: 404, headers: NO_STORE })
  }
  if (status === 429) {
    return NextResponse.json(
      { error: 'Dataverse is throttling requests. Wait a moment and try again.' },
      { status: 429, headers: NO_STORE },
    )
  }
  return NextResponse.json(
    { error: fallback },
    { status: status >= 400 && status < 600 ? status : 502, headers: NO_STORE },
  )
}

function toDataverseLiteral(iso: string) {
  return iso.replace(/\.\d{3}Z$/, 'Z')
}

export async function POST(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  let body: z.infer<typeof BodySchema>
  try {
    const raw = await req.json()
    const result = BodySchema.safeParse(raw)
    if (!result.success) return NextResponse.json({ error: 'Invalid request body', details: result.error.flatten() }, { status: 400 })
    body = result.data
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const { instanceUrl, botId, transcriptId, top, nextLink } = body

  try {
    // ── Single transcript fetch (full activities) ─────────────────────────────
    if (transcriptId) {
      const res = await dvGet(
        instanceUrl,
        `/conversationtranscripts(${transcriptId})?$select=conversationtranscriptid,createdon,conversationstarttime,content,schematype,schemaversion,metadata,_bot_conversationtranscriptid_value`
      )
      if (!res.ok) return upstreamFailureResponse(res.status, 'Failed to fetch transcript')

      const t = res.json as {
        conversationtranscriptid?: string
        createdon?: string
        conversationstarttime?: string
        content?: string
        schematype?: string
        schemaversion?: string
        metadata?: string
        _bot_conversationtranscriptid_value?: string
      }
      // The transcript must belong to the agent the caller named.
      if (t._bot_conversationtranscriptid_value?.toLowerCase() !== botId.toLowerCase()) {
        return NextResponse.json({ error: 'Transcript not found for this agent.' }, { status: 404, headers: NO_STORE })
      }

      const rawActivities = extractActivities(t.content)
      let activities: Activity[]
      try {
        activities = boundTranscriptActivities(rawActivities)
      } catch (error) {
        if (error instanceof TranscriptActivitiesTooLargeError) {
          return NextResponse.json(
            { error: 'This conversation is too large to display.' },
            { status: 413, headers: NO_STORE },
          )
        }
        throw error
      }

      // The activities contain end-user content, so no transcript is returned
      // unless the record of who viewed it is persisted, matching the debugger.
      await logSensitiveActionSuccess({
        request: req,
        requirePersistence: true,
        session,
        operation: 'copilotStudio.transcript.view',
        service: 'dataverse',
        targetType: 'conversationtranscript',
        targetId: t.conversationtranscriptid ?? transcriptId,
        details: { resourceType: 'bot', resourceId: botId },
      })

      return NextResponse.json({
        transcriptId: t.conversationtranscriptid,
        createdOn: t.createdon,
        conversationStartTime: t.conversationstarttime ?? t.createdon,
        schemaType: t.schematype,
        schemaVersion: t.schemaversion,
        metadata: t.metadata ?? null,
        activities,
        // Classified from the untruncated activities, because display bounding
        // can cut an embedded file's data. Positions index `activities`.
        fileAttachments: describeTranscriptFiles(rawActivities),
        // Activities already expose the complete, bounded content. Avoid sending
        // the same potentially-large transcript a second time as rawContent.
        rawContent: null,
      }, { headers: NO_STORE })
    }

    // ── List transcripts for bot ──────────────────────────────────────────────
    const nowIso = new Date().toISOString()
    const startIso = body.startDate ?? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
    const endIso = body.endDate ?? nowIso

    const startLiteral = toDataverseLiteral(startIso)
    const endLiteral = toDataverseLiteral(endIso)

    const filter = `_bot_conversationtranscriptid_value eq '${botId}' and createdon ge ${startLiteral} and createdon le ${endLiteral}`
    // Paging requires a deterministic order or rows can repeat or disappear between
    // pages, so the unique primary key is appended as a tiebreaker to `createdon`.
    // `$top` is deliberately absent: it is ignored once `odata.maxpagesize` is set.
    const firstPageQuery =
      `/conversationtranscripts` +
      `?$filter=${encodeURIComponent(filter)}` +
      `&$select=conversationtranscriptid,createdon,conversationstarttime,content,schematype,schemaversion` +
      `&$orderby=${encodeURIComponent('createdon desc,conversationtranscriptid desc')}` +
      `&$count=true`

    if (nextLink && !isSameCollectionUrl(transcriptsCollectionUrl(instanceUrl), nextLink)) {
      return NextResponse.json({ error: 'Invalid pagination cursor' }, { status: 400 })
    }

    const target = nextLink ?? firstPageQuery

    const res = await dvGet(instanceUrl, target, { maxPageSize: top })
    if (!res.ok) return upstreamFailureResponse(res.status, 'Failed to query conversation transcripts')

    type RawTranscript = { conversationtranscriptid?: string; createdon?: string; conversationstarttime?: string; content?: string; schematype?: string; schemaversion?: string }
    const rows: RawTranscript[] = Array.isArray(res.json?.value) ? res.json.value : []
    const reportedCount = res.json?.['@odata.count']
    const followUp = res.json?.['@odata.nextLink']
    const transcripts = rows.map((t) => ({
      id: t.conversationtranscriptid,
      createdOn: t.createdon,
      conversationStartTime: t.conversationstarttime ?? t.createdon,
      schemaType: t.schematype,
      schemaVersion: t.schemaversion,
      ...summarize(t.content),
    }))
    return NextResponse.json({
      transcripts,
      // Only the first page carries `@odata.count` — Dataverse does not repeat
      // it on the `@odata.nextLink` URL. `null` means "unchanged", so the
      // client keeps the total it already has rather than showing a page size.
      totalCount: typeof reportedCount === 'number' ? reportedCount : null,
      // Dataverse caps `@odata.count` at 5,000; this says the real total is higher.
      totalCountLimitExceeded:
        res.json?.['@Microsoft.Dynamics.CRM.totalrecordcountlimitexceeded'] === true,
      nextLink: typeof followUp === 'string' ? followUp : null,
      pageSize: top,
    }, { headers: NO_STORE })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to read conversation transcripts',
      logPrefix: 'Dataverse Transcripts',
    })
  }
}
