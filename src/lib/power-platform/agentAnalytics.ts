/**
 * Server-side analytics computation for Copilot Studio agents.
 *
 * Derives KPIs, outcome classification, period-over-period deltas,
 * depth distribution, hourly distribution, and a rule-based recommendations
 * engine — all from raw Bot Framework Activity JSON stored in conversationtranscripts.
 *
 * No React or browser dependencies.
 */

import type {
  AgentAnalytics,
  AgentQualitySignals,
  SessionMeta,
  SessionOutcome,
  Recommendation,
  CitationStat,
} from '@/types/agentAnalytics'
import {
  activityRole,
  activityTimeMs,
  activityValueType,
  extractTranscriptActivities,
  toEpochMs,
  transcriptBatchId,
} from '@/lib/copilot-studio/transcripts/activities'
import { parseActivities as parseDebugActivities } from '@/lib/copilot-studio/debugger/parse'
import type { DebugStep, DebugStepKind } from '@/lib/copilot-studio/debugger/types'

// ── Constants ──────────────────────────────────────────────────────────────

const MS_7D = 7 * 24 * 60 * 60 * 1000
const MS_30D = 30 * 24 * 60 * 60 * 1000
const DEFAULT_CHART_DAYS = 30
/** Step kinds that are an agent calling something outside its own topics. */
const TOOL_STEP_KINDS: ReadonlySet<DebugStepKind> = new Set<DebugStepKind>([
  'tool',
  'connector',
  'flow',
  'mcp',
  'code',
  'prompt',
  'connectedAgent',
])
const MAX_TOOL_ROWS = 15
const MAX_ERROR_CODE_ROWS = 10
/** Free text kept for the comments list is bounded so one long message cannot bloat the response. */
const MAX_COMMENT_TEXT = 500

const DEPTH_BUCKETS: Array<{ label: string; min: number; max: number }> = [
  { label: '1-2',  min: 1,  max: 2 },
  { label: '3-5',  min: 3,  max: 5 },
  { label: '6-10', min: 6,  max: 10 },
  { label: '11-20', min: 11, max: 20 },
  { label: '20+',  min: 21, max: Infinity },
]

// ── Types used only here ───────────────────────────────────────────────────

/**
 * Bot Framework Activity record stored inside `conversationtranscript.content`.
 * See https://github.com/Microsoft/botframework-sdk/blob/master/specs/botframework-activity
 * and Copilot Studio's documented activity value types.
 */
interface BotActivity {
  type?: string
  name?: string
  /**
   * The activity kind (`SessionInfo`, `ConversationInfo`, `IntentRecognition`, ...).
   * Verified live: this is the discriminator, not `value.type`.
   */
  valueType?: string
  /** Epoch seconds. */
  timestamp?: string | number
  /** Same instant in epoch milliseconds; present on every activity in live transcripts. */
  timestampMs?: number
  channelId?: string
  from?: { role?: string | number; id?: string; aadObjectId?: string }
  text?: string
  /** Activity payload — for `event` activities `value.type` discriminates the shape. */
  value?: Record<string, unknown> & {
    type?: string
    outcome?: string
    /** Copilot Studio drill-down "Outcome reason" — e.g., "System error", "Resolved implied". */
    outcomeReason?: string
    reason?: string
    turnCount?: number
    /** SessionInfo.startTimeUtc — authoritative session start (per doc). */
    startTimeUtc?: string | number
    /** SessionInfo.endTimeUtc — authoritative session end (per doc). */
    endTimeUtc?: string | number
    /** SessionInfo.type — 'Engaged' | 'Unengaged' (per doc; capitalized in live transcripts). */
    sessionType?: string
    /** SessionInfo.impliedSuccess — boolean in live transcripts. */
    impliedSuccess?: boolean
    isDesignMode?: boolean
    /** ConversationInfo.locale (per doc). */
    locale?: string
    score?: number
    rating?: number
    answered?: string | boolean
    response?: string
    /** Free-text comment paired with a thumbs reaction (drill-down "Comments" list). */
    comment?: string
    feedback?: string
    text?: string
    triggeredIntent?: { topicName?: string; topicId?: string; score?: number; confidence?: number }
    topicName?: string
    topicId?: string
    confidence?: number
    sourceTopicName?: string
    sourceTopicId?: string
    targetTopicName?: string
    targetTopicId?: string
    nodeID?: string
    nodeId?: string
    nodeType?: string
    startTime?: string | number
    endTime?: string | number
    topicDisplayName?: string
    /** VariableAssignment payload — variable name + new value (per doc). */
    name?: string
    variableName?: string
    newValue?: unknown
    oldValue?: unknown
  }
  /** Bot Framework messageReaction activity payload. */
  reactionsAdded?: Array<{ type?: string; user?: { id?: string } }>
  reactionsRemoved?: Array<{ type?: string }>
  /** Activity this reaction targets (so we can pair feedback to the bot message). */
  replyToId?: string
  id?: string
  /** Copilot Studio stores gen-AI citations + runtime diagnostics here. */
  channelData?: {
    citations?: Array<{
      content?: string
      title?: string
      contentTitle?: string
      url?: string
      filepath?: string
    }>
    DialogErrorDetail?: {
      errorMessage?: string
      errorCode?: string
      topicName?: string
      topicId?: string
      nodeID?: string
    }
    DialogTraceDetail?: unknown
    CurrentMessageDetail?: { topicName?: string }
  }
  /** Bot Framework entity array — older citation format. */
  entities?: Array<{
    type?: string
    '@type'?: string
    name?: string
    title?: string
    url?: string
    description?: string
  }>
  /** Adaptive card and other attachments — may embed citation cards. */
  attachments?: Array<{
    contentType?: string
    content?: {
      type?: string
      body?: Array<{
        type?: string
        text?: string
        facts?: Array<{ title?: string; value?: string }>
      }>
      actions?: unknown[]
    }
  }>
}

export interface RawTranscript {
  conversationtranscriptid?: string
  /** Session name — combines with `conversationstarttime` to form the true session key. */
  name?: string
  createdon?: string
  modifiedon?: string
  /** Actual conversation start (vs when the row was flushed to Dataverse). */
  conversationstarttime?: string
  schematype?: string
  schemaversion?: string
  /** JSON string: `{BotId, AADTenantId, BotName, BatchId}`. BatchId>1 = oversize split. */
  metadata?: string | null
  content?: string | null
}

/** Result of grouping rows by (name, conversationstarttime) and sorting BatchId. */
interface MergedSession {
  /** First conversationtranscriptid encountered for the session. */
  transcriptId: string
  /** Earliest createdon across all batches (used for trend bucketing). */
  createdon: string
  /** Latest modifiedon across all batches. */
  modifiedon: string | null
  /** Conversation actual start time (used for write-latency calculation). */
  conversationstarttime: string | null
  /** Conversation start in epoch ms (UTC), falling back to the write time. Drives all day/hour bucketing. */
  startedAtMs: number | null
  schematype: string | null
  schemaversion: string | null
  /** Number of raw rows that contributed to this session (1 = no split). */
  batchCount: number
  /** All activities from all batches, in BatchId order. */
  activities: BotActivity[]
}

export interface DeriveAnalyticsOptions {
  /** Days in the trend window for `byDate`/`outcomesByDate`/`responseTimeByDate`. */
  chartWindowDays?: number
  /** When false, Copilot Studio test-pane sessions (isDesignMode=true) are filtered out. */
  includeTests?: boolean
  /** Env-wide bulk-delete-failure count on conversationtranscripts (probed by the route). */
  bulkDeleteFailureCount?: number | null
}

// ── Helpers ────────────────────────────────────────────────────────────────

function parseActivities(content: string | null | undefined): BotActivity[] {
  return extractTranscriptActivities(content) as BotActivity[]
}

function isUserRole(activity: BotActivity): boolean {
  return activityRole(activity) === 'user'
}

function isBotRole(activity: BotActivity): boolean {
  return activityRole(activity) === 'bot'
}

function depthBucket(count: number): string {
  return DEPTH_BUCKETS.find((b) => count >= b.min && count <= b.max)?.label ?? '20+'
}

function dateKeyFromMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function buildDateKeys(days: number, now: number): string[] {
  const safeDays = Math.max(1, Math.floor(days))
  const today = dateKeyFromMs(now)
  const todayUtc = Date.parse(`${today}T00:00:00.000Z`)
  return Array.from({ length: safeDays }, (_, index) => {
    const offset = safeDays - 1 - index
    return dateKeyFromMs(todayUtc - offset * 24 * 60 * 60 * 1000)
  })
}

function activityTimestampMs(a: BotActivity): number | null {
  return activityTimeMs(a)
}

/** Parse an ISO-or-epoch field returned from a `SessionInfo` activity value. */
function parseFlexTimestamp(raw: string | number | undefined): number | null {
  return toEpochMs(raw)
}

/** Extract `BatchId` from a transcript row's metadata JSON (defaults to 1). */
function parseBatchId(metadata: string | null | undefined): number {
  return transcriptBatchId(metadata)
}

/**
 * Merge the rows of one conversation (same `name` + `conversationstarttime`) into
 * a single session, ordering activities by `Metadata.BatchId`.
 *
 * Why: Copilot Studio splits oversize transcripts (over 1 MB of `content`) across
 * several rows. Treating each row as a session double-counts long conversations
 * and splits their outcome from their messages.
 */
function mergeRowGroup(bucket: RawTranscript[]): MergedSession {
  const sorted = [...bucket].sort((a, b) => parseBatchId(a.metadata) - parseBatchId(b.metadata))
  const activities: BotActivity[] = []
  for (const r of sorted) activities.push(...parseActivities(r.content))

  // Pick earliest createdon, latest modifiedon
  let earliestCreated = sorted[0].createdon ?? ''
  let latestModified: string | null = null
  for (const r of sorted) {
    if (r.createdon) {
      if (!earliestCreated || Date.parse(r.createdon) < Date.parse(earliestCreated)) {
        earliestCreated = r.createdon
      }
    }
    if (r.modifiedon) {
      if (!latestModified || Date.parse(r.modifiedon) > Date.parse(latestModified)) {
        latestModified = r.modifiedon
      }
    }
  }

  // `conversationstarttime` is when the conversation began (UTC). `createdon` is when the row
  // was written, 30 minutes after the last activity, so it shifts late-evening conversations
  // into the next day. Prefer the start time and fall back to the write time.
  const startMs = sorted[0].conversationstarttime ? Date.parse(sorted[0].conversationstarttime) : Number.NaN
  const createdMs = earliestCreated ? Date.parse(earliestCreated) : Number.NaN
  const startedAtMs = Number.isFinite(startMs) ? startMs : Number.isFinite(createdMs) ? createdMs : null

  return {
    transcriptId: sorted[0].conversationtranscriptid ?? '',
    createdon: earliestCreated,
    modifiedon: latestModified,
    conversationstarttime: sorted[0].conversationstarttime ?? null,
    startedAtMs,
    schematype: sorted[0].schematype ?? null,
    schemaversion: sorted[0].schemaversion ?? null,
    batchCount: sorted.length,
    activities,
  }
}

/** True when any activity in the session carries `value.isDesignMode === true`. */
function isTestSession(activities: BotActivity[]): boolean {
  for (const a of activities) {
    if (a.value?.isDesignMode === true) return true
    // Some runtimes embed it nested under ConversationInfo
    const ci = (a.value as { ConversationInfo?: { isDesignMode?: boolean } } | undefined)?.ConversationInfo
    if (ci?.isDesignMode === true) return true
  }
  return false
}

/**
 * Lowercased activity kind. `valueType` is the discriminator; `value.type` is a
 * last-resort fallback because `SessionInfo.value.type` is the session type
 * (`Engaged`/`Unengaged`), not the activity kind.
 */
function valueType(a: BotActivity): string {
  return (activityValueType(a) ?? '').toLowerCase()
}

/** ISO time of a feedback activity. Empty when the activity carries no usable time, never "now". */
function commentTimestamp(a: BotActivity): string {
  const ms = activityTimeMs(a)
  return ms === null ? '' : new Date(ms).toISOString()
}

/** p95 of a numeric array; returns null when the array is empty. */
function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((x, y) => x - y)
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[rank]
}

// ── Session analysis ───────────────────────────────────────────────────────

interface SessionAnalysis {
  outcome: SessionOutcome
  /** True if outcome came from `SessionInfo.outcome` (authoritative) vs heuristic. */
  outcomeAuthoritative: boolean
  /** SessionInfo.outcomeReason when present (Copilot Studio drill-down filter). */
  outcomeReason: string | null
  /** True when an ImpliedSuccess activity (or `SessionInfo.impliedSuccess`) was observed (Studio CSV `IsResolvedImplied`). */
  impliedSuccess: boolean
  /** SessionInfo.type when present — 'engaged' | 'unengaged' (lowercased). */
  sessionType: string | null
  /** A handoff to a human agent was recorded (`handoff` activity or `handoff.initiate` event). */
  handoffSeen: boolean
  /** A user activity carried an Entra object ID, so the end user signed in. */
  entraUser: boolean
  messageCount: number
  userMessageCount: number
  /** User questions answered by the bot with a non-empty text reply. */
  answeredUserQuestions: number
  /** Authoritative turn count from SessionInfo.turnCount when present. */
  turnCount: number | null
  durationSeconds: number
  /** True when durationSeconds was sourced from SessionInfo start/end (per doc). */
  durationAuthoritative: boolean
  responseTimes: number[]   // seconds from each user msg → next bot reply
  /** Primary channel for this session (lowercased). */
  channel: string
  /** ConversationInfo.locale when present. */
  locale: string | null
  /** Hashed from.id values for distinct end-user count (doc: from.id is hashed). */
  userIdHashes: Set<string>
  /** CSAT score from CSATSurveyResponse, when present. */
  csat: number | null
  /** True when a CSATSurveyRequest activity was observed in the session. */
  csatRequested: boolean
  /** PRR answered? true=yes, false=no, null=no response. */
  prrAnswered: boolean | null
  /** True when a PRRSurveyRequest activity was observed in the session. */
  prrRequested: boolean
  /** IntentRecognition events. */
  intents: Array<{ topic: string; confidence: number | null }>
  /** DialogRedirect events. */
  redirects: Array<{ from: string; to: string }>
  /** DialogErrorDetail events. */
  errors: Array<{ topic: string; nodeId: string | null; message: string | null }>
  /** Per-node execution times in ms (only populated when enhanced transcripts on). */
  nodeTraces: Array<{ topic: string; nodeType: string; durationMs: number }>
  /** Thumbs reactions collected from messageReaction activities. */
  reactionsUp: number
  reactionsDown: number
  /** User comments (free-text feedback) emitted by the runtime. */
  comments: Array<{
    timestamp: string
    reaction: 'up' | 'down' | null
    comment: string
    userQuery: string | null
    botResponse: string | null
  }>
  /** VariableAssignment names captured (doc: primary way to slice data). */
  variableNames: string[]
}

// ─── Citation parsing ─────────────────────────────────────────────────────────

interface CitationData {
  title: string
  url: string | null
}

/**
 * Extract Gen-AI citations from bot message activities.
 *
 * Copilot Studio emits citations in several formats depending on runtime version:
 *   1. `channelData.citations[]`   — primary format for newer generative answers
 *   2. `entities[]`                — older Bot Framework citation entity format
 *   3. Adaptive card bodies        — fallback for legacy citation cards
 */
function parseCitations(activities: BotActivity[]): CitationData[] {
  const result: CitationData[] = []

  for (const activity of activities) {
    if (activity.type !== 'message') continue
    const role = activity.from?.role
    const isBot = role === 'bot' || role === 0 || role === 'channel'
    if (!isBot) continue

    // Format 1: channelData.citations (Copilot Studio generative answers)
    if (activity.channelData?.citations?.length) {
      for (const c of activity.channelData.citations) {
        const title = c.title ?? c.contentTitle ?? c.filepath ?? null
        if (title || c.url) {
          result.push({ title: title ?? c.url ?? 'Unknown source', url: c.url ?? null })
        }
      }
    }

    // Format 2: entities array
    if (activity.entities?.length) {
      for (const e of activity.entities) {
        const etype = e.type ?? e['@type'] ?? ''
        if (!etype.toLowerCase().includes('citation')) continue
        const title = e.name ?? e.title ?? null
        if (title || e.url) {
          result.push({ title: title ?? e.url ?? 'Unknown source', url: e.url ?? null })
        }
      }
    }

    // Format 3: adaptive card fact sets that look like citation cards
    if (activity.attachments?.length) {
      for (const att of activity.attachments) {
        if (att.contentType !== 'application/vnd.microsoft.card.adaptive') continue
        const body = att.content?.body ?? []
        for (const block of body) {
          // FactSet blocks inside citation adaptive cards list sources
          if (block.type === 'FactSet' && Array.isArray(block.facts)) {
            for (const fact of block.facts) {
              const title = fact.title ?? fact.value ?? null
              if (title) result.push({ title, url: null })
            }
          }
        }
      }
    }
  }

  return result
}

/**
 * Aggregate per-transcript citations into a ranked `CitationStat[]`.
 * Deduplicates by URL when available, otherwise by normalized title.
 */
function aggregateCitations(
  perSession: Array<{ transcriptId: string; citations: CitationData[] }>
): CitationStat[] {
  const map = new Map<string, CitationStat>()

  for (const { citations } of perSession) {
    const seenInSession = new Set<string>()

    for (const c of citations) {
      const key = (c.url ?? c.title).trim().toLowerCase()
      if (!key) continue

      if (!map.has(key)) {
        map.set(key, {
          key,
          title: c.title,
          url: c.url,
          count: 0,
          sessionCount: 0,
        })
      }

      const stat = map.get(key)!
      stat.count++
      if (!seenInSession.has(key)) {
        seenInSession.add(key)
        stat.sessionCount++
        // Prefer the first non-null URL and longest title seen for this key
        if (!stat.url && c.url) stat.url = c.url
        if (c.title.length > stat.title.length) stat.title = c.title
      }
    }
  }

  return [...map.values()].sort((a, b) => b.count - a.count)
}

function analyzeSession(activities: BotActivity[]): SessionAnalysis {
  const messages = activities.filter((a) => a.type === 'message' && !!a.text)
  const userMessages = messages.filter(isUserRole)
  const botMessages = messages.filter(isBotRole)

  // Duration: first → last timestamp across all messages
  let firstTime: number | null = null
  let lastTime: number | null = null
  for (const a of messages) {
    const ts = activityTimestampMs(a)
    if (ts !== null) {
      if (firstTime === null || ts < firstTime) firstTime = ts
      if (lastTime === null || ts > lastTime) lastTime = ts
    }
  }
  const messageDurationSeconds =
    firstTime !== null && lastTime !== null ? Math.max(0, (lastTime - firstTime) / 1000) : 0

  // Bot response latencies
  const responseTimes: number[] = []
  for (let i = 0; i < messages.length - 1; i++) {
    const msg = messages[i]
    const next = messages[i + 1]
    if (isUserRole(msg) && isBotRole(next)) {
      const msgTs = activityTimestampMs(msg)
      const nextTs = activityTimestampMs(next)
      if (msgTs !== null && nextTs !== null) {
        const delta = (nextTs - msgTs) / 1000
        if (delta >= 0 && delta < 600) responseTimes.push(delta)
      }
    }
  }

  // Answered / Unanswered (Copilot Studio drill-down "Status" filter)
  // A user question is "answered" when the very next message is a bot reply with non-empty text.
  let answeredUserQuestions = 0
  for (let i = 0; i < messages.length; i++) {
    if (!isUserRole(messages[i])) continue
    const next = messages[i + 1]
    if (next && isBotRole(next) && typeof next.text === 'string' && next.text.trim().length > 0) {
      answeredUserQuestions++
    }
  }

  // ── SessionInfo (authoritative outcome / turn count) ──────────────────────
  let outcome: SessionOutcome
  let outcomeAuthoritative = false
  let outcomeReason: string | null = null
  let impliedSuccess = false
  let sessionType: string | null = null
  let handoffSeen = false
  let entraUser = false
  let turnCount: number | null = null
  let sessionStartMs: number | null = null
  let sessionEndMs: number | null = null
  let locale: string | null = null
  const userIdHashes = new Set<string>()
  let channel = 'unknown'
  let csat: number | null = null
  let csatRequested = false
  let prrAnswered: boolean | null = null
  let prrRequested = false
  const intents: SessionAnalysis['intents'] = []
  const redirects: SessionAnalysis['redirects'] = []
  const errors: SessionAnalysis['errors'] = []
  const nodeTraces: SessionAnalysis['nodeTraces'] = []
  const variableNames: string[] = []
  let reactionsUp = 0
  let reactionsDown = 0
  const comments: SessionAnalysis['comments'] = []

  let sessionInfoOutcome: string | null = null

  // Helper: stringify what looks like a thumbs reaction.
  const classifyReaction = (raw: string | undefined): 'up' | 'down' | null => {
    if (!raw) return null
    const r = raw.toLowerCase()
    if (r === 'like' || r === 'thumbsup' || r === 'thumbs_up' || r === 'positive' || r === 'up' || r === 'helpful') return 'up'
    if (r === 'dislike' || r === 'thumbsdown' || r === 'thumbs_down' || r === 'negative' || r === 'down' || r === 'unhelpful') return 'down'
    return null
  }

  // Helper: locate the bot message a reaction/comment activity refers to so we can pair it.
  const findBotMessage = (replyToId: string | undefined): BotActivity | null => {
    if (!replyToId) return null
    for (let i = activities.length - 1; i >= 0; i--) {
      const cand = activities[i]
      if (cand.id === replyToId && cand.type === 'message' && isBotRole(cand)) return cand
    }
    return null
  }

  for (const a of activities) {
    if (a.channelId && channel === 'unknown') channel = a.channelId.toLowerCase()

    // Hashed end-user identifier (per doc: from.id is hashed before write)
    const fromId = a.from?.id
    if (fromId && a.type === 'message' && isUserRole(a)) {
      userIdHashes.add(String(fromId))
    }
    if (a.from?.aadObjectId && isUserRole(a)) entraUser = true
    if (a.type === 'handoff' || a.name === 'handoff.initiate') handoffSeen = true

    // messageReaction activity (drill-down "Reactions" list)
    if (a.type === 'messageReaction') {
      for (const r of a.reactionsAdded ?? []) {
        const c = classifyReaction(r.type)
        if (c === 'up') reactionsUp++
        else if (c === 'down') reactionsDown++
      }
      continue
    }

    const vt = valueType(a)

    if (vt === 'sessioninfo') {
      const raw = (a.value?.outcome as string | undefined)?.toLowerCase()
      if (raw) sessionInfoOutcome = raw
      const reasonRaw =
        (a.value?.outcomeReason as string | undefined) ?? (a.value?.reason as string | undefined)
      if (reasonRaw) outcomeReason = String(reasonRaw)
      // Authoritative session metadata per doc
      const typ = (a.value?.sessionType as string | undefined) ?? (a.value?.type as string | undefined)
      if (typ && (typ.toLowerCase() === 'engaged' || typ.toLowerCase() === 'unengaged')) {
        sessionType = typ.toLowerCase()
      }
      const tc = a.value?.turnCount
      if (typeof tc === 'number' && Number.isFinite(tc) && tc >= 0) turnCount = tc
      if (a.value?.impliedSuccess === true) impliedSuccess = true
      const startMs = parseFlexTimestamp(a.value?.startTimeUtc)
      const endMs = parseFlexTimestamp(a.value?.endTimeUtc)
      if (startMs !== null) sessionStartMs = startMs
      if (endMs !== null) sessionEndMs = endMs
    } else if (vt === 'conversationinfo') {
      const loc = a.value?.locale as string | undefined
      if (loc && typeof loc === 'string') locale = loc
    } else if (vt === 'impliedsuccess') {
      impliedSuccess = true
    } else if (vt === 'variableassignment') {
      const vn = (a.value?.variableName as string | undefined) ?? (a.value?.name as string | undefined)
      if (vn && typeof vn === 'string' && vn.trim().length > 0) variableNames.push(vn.trim())
    } else if (vt === 'csatsurveyrequest') {
      csatRequested = true
    } else if (vt === 'prrsurveyrequest') {
      prrRequested = true
    } else if (vt === 'csatsurveyresponse') {
      const raw =
        (typeof a.value?.score === 'number' ? a.value.score : undefined) ??
        (typeof a.value?.rating === 'number' ? a.value.rating : undefined)
      if (typeof raw === 'number' && Number.isFinite(raw)) csat = raw
      // CSAT activity may also carry a comment
      const cmt =
        (a.value?.comment as string | undefined) ?? (a.value?.feedback as string | undefined)
      if (cmt && cmt.trim().length > 0) {
        const bot = findBotMessage(a.replyToId)
        comments.push({
          timestamp: commentTimestamp(a),
          reaction: null,
          comment: cmt.trim().slice(0, MAX_COMMENT_TEXT),
          userQuery: null,
          botResponse: bot?.text?.slice(0, MAX_COMMENT_TEXT) ?? null,
        })
      }
    } else if (vt === 'prrsurveyresponse') {
      const raw = a.value?.answered ?? a.value?.response
      if (raw === true || raw === 'yes' || raw === 'Yes' || raw === 'YES') prrAnswered = true
      else if (raw === false || raw === 'no' || raw === 'No' || raw === 'NO') prrAnswered = false
    } else if (vt === 'reaction' || vt === 'feedback' || vt === 'thumbsup' || vt === 'thumbsdown') {
      // Some runtimes emit feedback as an event with value.type = "Feedback"
      const reactRaw =
        (a.value?.reaction as string | undefined) ??
        (a.value?.type as string | undefined) ??
        (a.value?.feedback as string | undefined)
      const c = classifyReaction(reactRaw)
      if (c === 'up') reactionsUp++
      else if (c === 'down') reactionsDown++
      const cmt =
        (a.value?.comment as string | undefined) ?? (a.value?.text as string | undefined)
      if (cmt && cmt.trim().length > 0) {
        const bot = findBotMessage(a.replyToId)
        comments.push({
          timestamp: commentTimestamp(a),
          reaction: c,
          comment: cmt.trim().slice(0, MAX_COMMENT_TEXT),
          userQuery: null,
          botResponse: bot?.text?.slice(0, MAX_COMMENT_TEXT) ?? null,
        })
      }
    } else if (vt === 'intentrecognition') {
      const ti = a.value?.triggeredIntent
      const topic = ti?.topicName ?? a.value?.topicName ?? 'Unknown'
      const confRaw = ti?.confidence ?? ti?.score ?? a.value?.confidence ?? a.value?.score
      const confidence = typeof confRaw === 'number' && Number.isFinite(confRaw) ? confRaw : null
      intents.push({ topic: String(topic), confidence })
    } else if (vt === 'dialogredirect') {
      const from = a.value?.sourceTopicName ?? 'Unknown'
      const to = a.value?.targetTopicName ?? 'Unknown'
      redirects.push({ from: String(from), to: String(to) })
    } else if (vt === 'nodetracedata') {
      const topic = a.value?.topicDisplayName ?? a.value?.topicName ?? 'Unknown'
      const nodeType = a.value?.nodeType ?? 'Unknown'
      const startRaw = a.value?.startTime
      const endRaw = a.value?.endTime
      const startMs =
        typeof startRaw === 'number' ? startRaw * 1000 : startRaw ? Date.parse(String(startRaw)) : NaN
      const endMs =
        typeof endRaw === 'number' ? endRaw * 1000 : endRaw ? Date.parse(String(endRaw)) : NaN
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
        nodeTraces.push({ topic: String(topic), nodeType: String(nodeType), durationMs: endMs - startMs })
      }
    }

    // DialogErrorDetail lives on channelData (not value.type)
    const dlgErr = a.channelData?.DialogErrorDetail
    if (dlgErr) {
      errors.push({
        topic: dlgErr.topicName ?? a.channelData?.CurrentMessageDetail?.topicName ?? 'Unknown',
        nodeId: dlgErr.nodeID ?? null,
        message: dlgErr.errorMessage ?? dlgErr.errorCode ?? null,
      })
    }
  }

  // Outcome classification — prefer SessionInfo when it names an outcome. Live transcripts report
  // `outcome: "None"` for sessions that never engaged, so "None" falls through to the session type.
  if (sessionInfoOutcome === 'resolved') {
    outcome = 'resolved'
    outcomeAuthoritative = true
  } else if (sessionInfoOutcome === 'escalated') {
    outcome = 'escalated'
    outcomeAuthoritative = true
  } else if (sessionInfoOutcome === 'abandon' || sessionInfoOutcome === 'abandoned') {
    outcome = 'abandoned'
    outcomeAuthoritative = true
  } else if (sessionInfoOutcome === 'unengaged' || sessionType === 'unengaged') {
    outcome = 'unengaged'
    outcomeAuthoritative = true
  } else if (handoffSeen) {
    outcome = 'escalated'
  } else if (userMessages.length <= 1 && botMessages.length === 0) {
    outcome = 'unengaged'
  } else if (botMessages.length === 0) {
    outcome = 'abandoned'
  } else {
    const lastUserIdx = messages.findLastIndex(isUserRole)
    const hasReplyAfterLastUser = lastUserIdx >= 0 && lastUserIdx < messages.length - 1
    outcome = hasReplyAfterLastUser ? 'resolved' : 'abandoned'
  }

  // Back-fill userQuery on comments by locating the user message preceding the
  // bot response that the comment refers to.
  if (comments.length > 0) {
    for (const cmt of comments) {
      if (cmt.userQuery !== null || !cmt.botResponse) continue
      const botIdx = messages.findIndex(
        (m) => isBotRole(m) && typeof m.text === 'string' && m.text === cmt.botResponse
      )
      if (botIdx > 0) {
        for (let j = botIdx - 1; j >= 0; j--) {
          if (isUserRole(messages[j]) && typeof messages[j].text === 'string') {
            cmt.userQuery = messages[j].text?.slice(0, MAX_COMMENT_TEXT) ?? null
            break
          }
        }
      }
    }
  }
// Authoritative duration override per doc: SessionInfo.startTimeUtc / endTimeUtc.
  let durationSeconds = messageDurationSeconds
  let durationAuthoritative = false
  if (sessionStartMs !== null && sessionEndMs !== null && sessionEndMs >= sessionStartMs) {
    durationSeconds = (sessionEndMs - sessionStartMs) / 1000
    durationAuthoritative = true
  }

  return {
    outcome,
    outcomeAuthoritative,
    outcomeReason,
    impliedSuccess,
    sessionType,
    handoffSeen,
    entraUser,
    messageCount: messages.length,
    userMessageCount: userMessages.length,
    answeredUserQuestions,
    turnCount,
    durationSeconds,
    durationAuthoritative,
    responseTimes,
    channel,
    locale,
    userIdHashes,
    csat,
    csatRequested,
    prrAnswered,
    prrRequested,
    intents,
    redirects,
    errors,
    nodeTraces,
    reactionsUp,
    reactionsDown,
    comments,
    variableNames,
  }
}

// ── Main aggregation ───────────────────────────────────────────────────────

interface OutcomeCounts {
  resolved: number
  escalated: number
  abandoned: number
  unengaged: number
}

function emptyQuality(): AgentQualitySignals {
  return {
    escalatedSessions: 0,
    escalationRate: null,
    fallbackSessions: 0,
    fallbackRate: null,
    unknownIntentTurns: 0,
    userTurns: 0,
    sessionsWithEntraUser: 0,
    sessionsWithoutEntraUser: 0,
    toolCalls: { sessions: 0, total: 0, failed: 0, byTool: [] },
    knowledge: { sessions: 0, searches: 0, searchesWithResultCount: 0, searchesWithNoResults: 0 },
    systemErrors: { sessions: 0, total: 0, byCode: [] },
  }
}

function emptyAnalytics(chartDateKeys: string[], rawTranscriptRows: number, includesTestSessions: boolean): AgentAnalytics {
  return {
    totalSessions: 0,
    sessionsLast7Days: 0,
    sessionsLast30Days: 0,
    byDate: chartDateKeys.map((date) => ({ date, count: 0, successful: 0, failed: 0 })),
    lastActivity: null,
    successRate: 0,
    avgDurationSeconds: 0,
    avgMessagesPerSession: 0,
    sessionsChange: 0,
    successRateChange: 0,
    durationChange: 0,
    engagementRate: 0,
    avgResponseTimeSeconds: 0,
    outcomes: { resolved: 0, escalated: 0, abandoned: 0, unengaged: 0 },
    outcomesByDate: chartDateKeys.map((date) => ({ date, resolved: 0, escalated: 0, abandoned: 0, unengaged: 0 })),
    depthDistribution: DEPTH_BUCKETS.map((b) => ({ range: b.label, count: 0 })),
    hourlyDistribution: Array.from({ length: 24 }, (_, h) => ({ hour: h, count: 0 })),
    responseTimeByDate: chartDateKeys.map((date) => ({ date, avgSeconds: 0 })),
    citations: [],
    totalCitationCount: 0,
    rawTranscriptRows,
    testSessionCount: 0,
    includesTestSessions,
    batchSplitSessionCount: 0,
    batchSplitRate: 0,
    tamperedSessionCount: 0,
    schemaVersionMix: [],
    schemaTypeMix: [],
    writeLatencyP95Seconds: null,
    enhancedTranscriptsDetected: false,
    bulkDeleteFailureCount: null,
    csatAverage: null,
    csatResponseCount: 0,
    csatRequestCount: 0,
    csatResponseRate: null,
    csatDistribution: [],
    csatBuckets: null,
    prrYesRate: null,
    prrResponseCount: 0,
    prrRequestCount: 0,
    prrResponseRate: null,
    outcomeReasons: [],
    impliedSuccessCount: 0,
    impliedSuccessRate: null,
    thumbsUpCount: 0,
    thumbsDownCount: 0,
    reactionPositiveRate: null,
    recentComments: [],
    totalUserQuestions: 0,
    answeredQuestionCount: 0,
    answeredQuestionRate: null,
    topicTriggerStats: [],
    lowConfidenceIntentRate: null,
    dialogRedirects: [],
    dialogErrors: [],
    totalDialogErrors: 0,
    sessionsWithErrors: 0,
    channelMix: [],
    nodeLatencyTopSlow: [],
    uniqueUserCount: 0,
    durationAuthoritativeRate: 0,
    localeMix: [],
    variablesCaptured: [],
    quality: emptyQuality(),
  }
}

// ── Per-session preparation ────────────────────────────────────────────────

/** Signals read with the debugger's activity parser (tool calls, knowledge search, fallback, system errors). */
interface SessionInsights {
  toolCalls: Array<{ name: string; kind: DebugStepKind; failed: boolean }>
  knowledgeSearches: number
  /** Searches whose trace reported how many results came back. */
  knowledgeSearchesWithCount: number
  knowledgeSearchesNoResults: number
  fallbackTurns: number
  userTurns: number
  systemErrorCodes: string[]
}

/** Everything the aggregation needs from one conversation; the raw activities are not kept. */
interface PreparedSession {
  transcriptId: string
  createdon: string
  modifiedon: string | null
  conversationstarttime: string | null
  startedAtMs: number | null
  batchCount: number
  analysis: SessionAnalysis
  citations: CitationData[]
  insights: SessionInsights
}

function flattenSteps(steps: DebugStep[], out: DebugStep[] = []): DebugStep[] {
  for (const step of steps) {
    out.push(step)
    flattenSteps(step.children, out)
  }
  return out
}

function collectInsights(activities: BotActivity[]): SessionInsights {
  const parsed = parseDebugActivities(activities as unknown[], new Map())
  const insights: SessionInsights = {
    toolCalls: [],
    knowledgeSearches: 0,
    knowledgeSearchesWithCount: 0,
    knowledgeSearchesNoResults: 0,
    fallbackTurns: 0,
    userTurns: 0,
    systemErrorCodes: [],
  }
  for (const turn of parsed.turns) {
    if (turn.userMessage) insights.userTurns++
    if (turn.fallbackTriggered) insights.fallbackTurns++
    for (const error of turn.systemErrors) insights.systemErrorCodes.push(error.code ?? 'Unspecified')
    for (const step of flattenSteps(turn.steps)) {
      if (TOOL_STEP_KINDS.has(step.kind)) {
        insights.toolCalls.push({ name: step.name, kind: step.kind, failed: step.status === 'failed' })
      } else if (step.kind === 'knowledge') {
        insights.knowledgeSearches++
        const resultCount = step.knowledge?.resultCount
        if (resultCount !== undefined) {
          insights.knowledgeSearchesWithCount++
          if (resultCount === 0) insights.knowledgeSearchesNoResults++
        }
      }
    }
  }
  return insights
}

function prepareSession(merged: MergedSession): PreparedSession {
  return {
    transcriptId: merged.transcriptId,
    createdon: merged.createdon,
    modifiedon: merged.modifiedon,
    conversationstarttime: merged.conversationstarttime,
    startedAtMs: merged.startedAtMs,
    batchCount: merged.batchCount,
    analysis: analyzeSession(merged.activities),
    citations: parseCitations(merged.activities),
    insights: collectInsights(merged.activities),
  }
}

export interface AnalyticsAccumulatorOptions extends DeriveAnalyticsOptions {
  /**
   * Set when rows arrive sorted by `conversationstarttime`. A conversation's rows share that
   * value, so a session is complete once a row with a different start time arrives and its
   * activities can be released. Leave unset for rows in arbitrary order.
   */
  rowsOrderedByStart?: boolean
}

/**
 * Folds transcript rows into analytics one conversation at a time.
 *
 * Rows of a conversation are grouped by `name` + `conversationstarttime`, merged in
 * `BatchId` order, reduced to a compact `PreparedSession`, and then discarded. With
 * `rowsOrderedByStart` the working set is a single conversation, so memory stays bounded
 * however many pages are read.
 */
export class AnalyticsAccumulator {
  private readonly options: AnalyticsAccumulatorOptions
  private readonly prepared: PreparedSession[] = []
  private readonly pending = new Map<string, RawTranscript[]>()
  private pendingStart: string | null = null
  private rawRows = 0
  private testSessionCount = 0
  private readonly schemaVersions = new Map<string, number>()
  private readonly schemaTypes = new Map<string, number>()

  constructor(options: AnalyticsAccumulatorOptions = {}) {
    this.options = options
  }

  addRows(rows: RawTranscript[]): void {
    for (const row of rows) {
      const startKey = row.conversationstarttime ?? row.createdon ?? ''
      if (this.options.rowsOrderedByStart && this.pendingStart !== null && startKey !== this.pendingStart) {
        this.flush()
      }
      this.pendingStart = startKey
      this.rawRows++
      const version = row.schemaversion ?? '(unknown)'
      const type = row.schematype ?? '(unknown)'
      this.schemaVersions.set(version, (this.schemaVersions.get(version) ?? 0) + 1)
      this.schemaTypes.set(type, (this.schemaTypes.get(type) ?? 0) + 1)
      const key = `${row.name ?? row.conversationtranscriptid ?? ''}::${startKey}`
      const bucket = this.pending.get(key)
      if (bucket) bucket.push(row)
      else this.pending.set(key, [row])
    }
  }

  private flush(): void {
    const includeTests = this.options.includeTests ?? false
    for (const group of this.pending.values()) {
      const merged = mergeRowGroup(group)
      const isTest = isTestSession(merged.activities)
      if (isTest) this.testSessionCount++
      if (isTest && !includeTests) continue
      this.prepared.push(prepareSession(merged))
    }
    this.pending.clear()
    this.pendingStart = null
  }

  finish(): { analytics: AgentAnalytics; sessions: SessionMeta[] } {
    this.flush()
    return aggregatePrepared(
      this.prepared,
      {
        rawRows: this.rawRows,
        testSessionCount: this.testSessionCount,
        schemaVersionMix: mixFromMap(this.schemaVersions),
        schemaTypeMix: mixFromMap(this.schemaTypes),
      },
      this.options,
    )
  }
}

function mixFromMap(counts: Map<string, number>): Array<{ value: string; count: number }> {
  return [...counts.entries()].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count)
}

export function deriveAnalytics(
  transcripts: RawTranscript[],
  optionsOrChartDays: number | DeriveAnalyticsOptions = {}
): { analytics: AgentAnalytics; sessions: SessionMeta[] } {
  const options: DeriveAnalyticsOptions =
    typeof optionsOrChartDays === 'number' ? { chartWindowDays: optionsOrChartDays } : optionsOrChartDays
  const accumulator = new AnalyticsAccumulator(options)
  accumulator.addRows(transcripts)
  return accumulator.finish()
}

interface AggregateContext {
  rawRows: number
  testSessionCount: number
  schemaVersionMix: Array<{ value: string; count: number }>
  schemaTypeMix: Array<{ value: string; count: number }>
}

function aggregatePrepared(
  mergedSessions: PreparedSession[],
  context: AggregateContext,
  options: DeriveAnalyticsOptions,
): { analytics: AgentAnalytics; sessions: SessionMeta[] } {
  const chartWindowDays = options.chartWindowDays ?? DEFAULT_CHART_DAYS
  const includeTests = options.includeTests ?? false
  const bulkDeleteFailureCount = options.bulkDeleteFailureCount ?? null
  const { testSessionCount } = context

  const now = Date.now()
  const chartDays = Math.max(1, Math.floor(chartWindowDays))
  const chartDateKeys = buildDateKeys(chartDays, now)

  if (mergedSessions.length === 0) {
    const empty = emptyAnalytics(chartDateKeys, context.rawRows, includeTests)
    empty.testSessionCount = testSessionCount
    empty.bulkDeleteFailureCount = bulkDeleteFailureCount
    // Schema mix from raw rows is still useful even when 0 real sessions remain
    empty.schemaVersionMix = context.schemaVersionMix
    empty.schemaTypeMix = context.schemaTypeMix
    return { analytics: empty, sessions: [] }
  }

  // ── Accumulators ──────────────────────────────────────────────────────────
  const allResponseTimes: number[] = []
  let successCount = 0
  let totalMessages = 0
  let totalDuration = 0
  let durationCount = 0
  let engagedCount = 0

  let sessionsLast7Days = 0
  let sessionsPrev7Days = 0
  let sessionsLast30Days = 0
  let successLast7 = 0
  let successPrev7 = 0
  let durationLast7 = 0
  let durationCountLast7 = 0
  let durationPrev7 = 0
  let durationCountPrev7 = 0
  const dateMap = new Map<string, { count: number; successful: number; failed: number }>()
  const outcomeMap = new Map<string, OutcomeCounts>()
  const hourCounts = new Array<number>(24).fill(0)
  const depthCounts = DEPTH_BUCKETS.map(() => 0)
  const responseTimeMap = new Map<string, { total: number; count: number }>()
  const outcomes: OutcomeCounts = { resolved: 0, escalated: 0, abandoned: 0, unengaged: 0 }
  const sessions: SessionMeta[] = []
  const citationsBySession: Array<{ transcriptId: string; citations: CitationData[] }> = []

  // Signals from the debugger activity parser
  let sessionsWithEntraUser = 0
  let sessionsWithFallback = 0
  let fallbackTurns = 0
  let userTurns = 0
  let sessionsWithToolCalls = 0
  let totalToolCalls = 0
  let failedToolCalls = 0
  const toolMap = new Map<string, { name: string; kind: DebugStepKind; calls: number; failures: number }>()
  let sessionsWithKnowledge = 0
  let knowledgeSearches = 0
  let knowledgeSearchesWithCount = 0
  let knowledgeSearchesNoResults = 0
  let sessionsWithSystemErrors = 0
  let totalSystemErrors = 0
  const errorCodeMap = new Map<string, number>()

  // New aggregators
  let batchSplitSessions = 0
  let tamperedSessions = 0
  const writeLatencies: number[] = []
  let enhancedDetected = false

  let csatTotal = 0
  let csatCount = 0
  let csatRequestCount = 0
  const csatHist = new Map<number, number>()
  let prrYes = 0
  let prrTotal = 0
  let prrRequestCount = 0


  // Doc-parity additions (Power Apps transcript schema)
  const userIdHashAll = new Set<string>()
  let durationAuthCount = 0
  let impliedSuccessSessions = 0
  const localeMap = new Map<string, number>()
  const variableMap = new Map<string, { count: number; sessionCount: number }>()
  const intentTopicMap = new Map<string, { count: number; sessionCount: number; confSum: number; confCount: number }>()
  let lowConfidenceIntents = 0
  let intentEventsWithConf = 0

  const redirectMap = new Map<string, { from: string; to: string; count: number }>()
  const errorTopicMap = new Map<string, { count: number; sampleMessage: string | null }>()
  let totalDialogErrors = 0
  let sessionsWithErrors = 0

  const channelMap = new Map<string, { count: number; success: number }>()
  const nodeMap = new Map<string, { topic: string; nodeType: string; totalMs: number; count: number }>()

  // Drill-down list additions
  const outcomeReasonMap = new Map<string, number>()
  let thumbsUp = 0
  let thumbsDown = 0
  const collectedComments: AgentAnalytics['recentComments'] = []
  let totalUserQuestions = 0
  let answeredUserQuestions = 0

  // ── Per-session loop ──────────────────────────────────────────────────────
  for (const m of mergedSessions) {
    const ts = m.startedAtMs ?? Number.NaN
    if (!Number.isFinite(ts)) continue

    const delta = now - ts
    const analysis = m.analysis
    citationsBySession.push({
      transcriptId: m.transcriptId,
      citations: m.citations,
    })

    const insights = m.insights
    if (analysis.entraUser) sessionsWithEntraUser++
    if (insights.fallbackTurns > 0) sessionsWithFallback++
    fallbackTurns += insights.fallbackTurns
    userTurns += insights.userTurns
    if (insights.toolCalls.length > 0) sessionsWithToolCalls++
    for (const call of insights.toolCalls) {
      totalToolCalls++
      if (call.failed) failedToolCalls++
      const key = `${call.kind}::${call.name}`
      const entry = toolMap.get(key) ?? { name: call.name, kind: call.kind, calls: 0, failures: 0 }
      entry.calls++
      if (call.failed) entry.failures++
      toolMap.set(key, entry)
    }
    if (insights.knowledgeSearches > 0) sessionsWithKnowledge++
    knowledgeSearches += insights.knowledgeSearches
    knowledgeSearchesWithCount += insights.knowledgeSearchesWithCount
    knowledgeSearchesNoResults += insights.knowledgeSearchesNoResults
    if (insights.systemErrorCodes.length > 0) sessionsWithSystemErrors++
    for (const code of insights.systemErrorCodes) {
      totalSystemErrors++
      errorCodeMap.set(code, (errorCodeMap.get(code) ?? 0) + 1)
    }

    const isResolved = analysis.outcome === 'resolved'
    if (isResolved) successCount++
    totalMessages += analysis.messageCount
    if (analysis.durationSeconds > 0) {
      totalDuration += analysis.durationSeconds
      durationCount++
    }
    if (analysis.userMessageCount >= 2) engagedCount++
    allResponseTimes.push(...analysis.responseTimes)
    if (analysis.csatRequested) csatRequestCount++

    // PRR
    if (analysis.prrAnswered !== null) {
      prrTotal++
      if (analysis.prrAnswered) prrYes++
    }
    if (analysis.prrRequested) prrRequestCount++

    // Health stats
    if (m.batchCount > 1) batchSplitSessions++
    if (m.modifiedon && m.createdon) {
      const createdMs = Date.parse(m.createdon)
      const modifiedMs = Date.parse(m.modifiedon)
      if (Number.isFinite(createdMs) && Number.isFinite(modifiedMs) && modifiedMs - createdMs > 60_000) {
        tamperedSessions++
      }
    }
    if (m.conversationstarttime && m.createdon) {
      const startMs = Date.parse(m.conversationstarttime)
      const createdMs = Date.parse(m.createdon)
      if (Number.isFinite(startMs) && Number.isFinite(createdMs) && createdMs >= startMs) {
        writeLatencies.push((createdMs - startMs) / 1000)
      }
    }
    if (analysis.nodeTraces.length > 0) enhancedDetected = true

    // CSAT
    if (analysis.csat !== null) {
      csatTotal += analysis.csat
      csatCount++
      csatHist.set(analysis.csat, (csatHist.get(analysis.csat) ?? 0) + 1)
    }

    // Intents
    const topicsInSession = new Set<string>()
    for (const intent of analysis.intents) {
      const entry = intentTopicMap.get(intent.topic) ?? { count: 0, sessionCount: 0, confSum: 0, confCount: 0 }
      entry.count++
      if (!topicsInSession.has(intent.topic)) {
        topicsInSession.add(intent.topic)
        entry.sessionCount++
      }
      if (intent.confidence !== null) {
        entry.confSum += intent.confidence
        entry.confCount++
        intentEventsWithConf++
        if (intent.confidence < 0.5) lowConfidenceIntents++
      }
      intentTopicMap.set(intent.topic, entry)
    }

    // Redirects
    for (const r of analysis.redirects) {
      const key = `${r.from} → ${r.to}`
      const entry = redirectMap.get(key) ?? { from: r.from, to: r.to, count: 0 }
      entry.count++
      redirectMap.set(key, entry)
    }

    // Errors
    if (analysis.errors.length > 0) sessionsWithErrors++
    for (const e of analysis.errors) {
      totalDialogErrors++
      const entry = errorTopicMap.get(e.topic) ?? { count: 0, sampleMessage: null }
      entry.count++
      if (!entry.sampleMessage && e.message) entry.sampleMessage = e.message
      errorTopicMap.set(e.topic, entry)
    }

    // Channel mix
    const channelEntry = channelMap.get(analysis.channel) ?? { count: 0, success: 0 }
    channelEntry.count++
    if (isResolved) channelEntry.success++
    channelMap.set(analysis.channel, channelEntry)

    // Doc-parity aggregations
    for (const h of analysis.userIdHashes) userIdHashAll.add(h)
    if (analysis.durationAuthoritative) durationAuthCount++
    if (analysis.outcome === 'resolved' && analysis.impliedSuccess) impliedSuccessSessions++
    if (analysis.locale) localeMap.set(analysis.locale, (localeMap.get(analysis.locale) ?? 0) + 1)
    if (analysis.variableNames.length > 0) {
      const uniqInSession = new Set(analysis.variableNames)
      for (const vn of analysis.variableNames) {
        const entry = variableMap.get(vn) ?? { count: 0, sessionCount: 0 }
        entry.count++
        variableMap.set(vn, entry)
      }
      for (const vn of uniqInSession) {
        const entry = variableMap.get(vn)
        if (entry) entry.sessionCount++
      }
    }

    // Node-level latency
    for (const trace of analysis.nodeTraces) {
      const key = `${trace.topic}::${trace.nodeType}`
      const entry = nodeMap.get(key) ?? { topic: trace.topic, nodeType: trace.nodeType, totalMs: 0, count: 0 }
      entry.totalMs += trace.durationMs
      entry.count++
      nodeMap.set(key, entry)
    }

    // Outcome reason (drill-down filter)
    if (analysis.outcomeReason) {
      outcomeReasonMap.set(analysis.outcomeReason, (outcomeReasonMap.get(analysis.outcomeReason) ?? 0) + 1)
    }

    // Reactions + comments (drill-down lists)
    thumbsUp += analysis.reactionsUp
    thumbsDown += analysis.reactionsDown
    if (analysis.comments.length > 0) {
      for (const c of analysis.comments) collectedComments.push(c)
    }

    // Answered / Unanswered (drill-down Status filter)
    totalUserQuestions += analysis.userMessageCount
    answeredUserQuestions += analysis.answeredUserQuestions

    // Period-over-period
    if (delta <= MS_7D) {
      sessionsLast7Days++
      if (isResolved) successLast7++
      durationLast7 += analysis.durationSeconds
      durationCountLast7++
    }
    if (delta > MS_7D && delta <= 2 * MS_7D) {
      sessionsPrev7Days++
      if (isResolved) successPrev7++
      durationPrev7 += analysis.durationSeconds
      durationCountPrev7++
    }
    if (delta <= MS_30D) sessionsLast30Days++

    const date = new Date(ts)
    const dateKey = date.toISOString().slice(0, 10)
    const hour = date.getUTCHours()
    const bucket = depthBucket(analysis.userMessageCount)

    const entry = dateMap.get(dateKey) ?? { count: 0, successful: 0, failed: 0 }
    entry.count++
    if (isResolved) entry.successful++
    else entry.failed++
    dateMap.set(dateKey, entry)

    const oEntry = outcomeMap.get(dateKey) ?? { resolved: 0, escalated: 0, abandoned: 0, unengaged: 0 }
    oEntry[analysis.outcome]++
    outcomes[analysis.outcome]++
    outcomeMap.set(dateKey, oEntry)

    hourCounts[hour]++
    const bIdx = DEPTH_BUCKETS.findIndex((b) => b.label === bucket)
    if (bIdx >= 0) depthCounts[bIdx]++

    if (analysis.responseTimes.length > 0) {
      const rtEntry = responseTimeMap.get(dateKey) ?? { total: 0, count: 0 }
      for (const rt of analysis.responseTimes) {
        rtEntry.total += rt
        rtEntry.count++
      }
      responseTimeMap.set(dateKey, rtEntry)
    }

    sessions.push({
      dateKey,
      hour,
      outcome: analysis.outcome,
      depthBucket: bucket,
      responseTimes: analysis.responseTimes,
    })
  }

  // ── Derived series ────────────────────────────────────────────────────────
  const sessionsChange =
    sessionsPrev7Days > 0 ? ((sessionsLast7Days - sessionsPrev7Days) / sessionsPrev7Days) * 100 : 0
  const rateLast7 = sessionsLast7Days > 0 ? (successLast7 / sessionsLast7Days) * 100 : 0
  const ratePrev7 = sessionsPrev7Days > 0 ? (successPrev7 / sessionsPrev7Days) * 100 : 0
  const successRateChange = rateLast7 - ratePrev7
  const avgDurLast7 = durationCountLast7 > 0 ? durationLast7 / durationCountLast7 : 0
  const avgDurPrev7 = durationCountPrev7 > 0 ? durationPrev7 / durationCountPrev7 : 0
  const durationChange = avgDurPrev7 > 0 ? ((avgDurLast7 - avgDurPrev7) / avgDurPrev7) * 100 : 0

  const byDate = chartDateKeys.map((date) => {
    const value = dateMap.get(date)
    return { date, count: value?.count ?? 0, successful: value?.successful ?? 0, failed: value?.failed ?? 0 }
  })
  const outcomesByDate = chartDateKeys.map((date) => {
    const value = outcomeMap.get(date)
    return {
      date,
      resolved: value?.resolved ?? 0,
      escalated: value?.escalated ?? 0,
      abandoned: value?.abandoned ?? 0,
      unengaged: value?.unengaged ?? 0,
    }
  })
  const responseTimeByDate = chartDateKeys.map((date) => {
    const value = responseTimeMap.get(date)
    return { date, avgSeconds: value && value.count > 0 ? value.total / value.count : 0 }
  })

  const lastActivity = mergedSessions.reduce<string | null>((latest, s) => {
    if (!s.createdon) return latest
    if (!latest || Date.parse(s.createdon) > Date.parse(latest)) return s.createdon
    return latest
  }, null)

  const n = mergedSessions.length
  const citations = aggregateCitations(citationsBySession)
  const totalCitationCount = citations.reduce((s, c) => s + c.count, 0)

  // ── New aggregates ────────────────────────────────────────────────────────
  const topicTriggerStats = [...intentTopicMap.entries()]
    .map(([topic, v]) => ({
      topic,
      count: v.count,
      sessionCount: v.sessionCount,
      avgConfidence: v.confCount > 0 ? v.confSum / v.confCount : null,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 15)

  const lowConfidenceIntentRate =
    intentEventsWithConf > 0 ? (lowConfidenceIntents / intentEventsWithConf) * 100 : null

  const dialogRedirects = [...redirectMap.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 15)

  const dialogErrors = [...errorTopicMap.entries()]
    .map(([topic, v]) => ({ topic, count: v.count, sampleMessage: v.sampleMessage }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 15)

  const channelMix = [...channelMap.entries()]
    .map(([channel, v]) => ({
      channel,
      count: v.count,
      successRate: v.count > 0 ? (v.success / v.count) * 100 : 0,
    }))
    .sort((a, b) => b.count - a.count)

  const nodeLatencyTopSlow = [...nodeMap.values()]
    .map((v) => ({
      topic: v.topic,
      nodeType: v.nodeType,
      avgMs: v.count > 0 ? v.totalMs / v.count : 0,
      count: v.count,
    }))
    .sort((a, b) => b.avgMs - a.avgMs)
    .slice(0, 10)

  const csatDistribution = [...csatHist.entries()]
    .map(([score, count]) => ({ score, count }))
    .sort((a, b) => a.score - b.score)

  return {
    analytics: {
      totalSessions: n,
      sessionsLast7Days,
      sessionsLast30Days,
      byDate,
      lastActivity,
      successRate: n > 0 ? (successCount / n) * 100 : 0,
      avgDurationSeconds: durationCount > 0 ? totalDuration / durationCount : 0,
      avgMessagesPerSession: n > 0 ? totalMessages / n : 0,
      sessionsChange,
      successRateChange,
      durationChange,
      engagementRate: n > 0 ? (engagedCount / n) * 100 : 0,
      avgResponseTimeSeconds:
        allResponseTimes.length > 0
          ? allResponseTimes.reduce((s, v) => s + v, 0) / allResponseTimes.length
          : 0,
      outcomes,
      outcomesByDate,
      depthDistribution: DEPTH_BUCKETS.map((b, i) => ({ range: b.label, count: depthCounts[i] })),
      hourlyDistribution: hourCounts.map((count, hour) => ({ hour, count })),
      responseTimeByDate,
      citations,
      totalCitationCount,
      rawTranscriptRows: context.rawRows,
      testSessionCount,
      includesTestSessions: includeTests,
      batchSplitSessionCount: batchSplitSessions,
      batchSplitRate: n > 0 ? (batchSplitSessions / n) * 100 : 0,
      tamperedSessionCount: tamperedSessions,
      schemaVersionMix: context.schemaVersionMix,
      schemaTypeMix: context.schemaTypeMix,
      writeLatencyP95Seconds: percentile(writeLatencies, 95),
      enhancedTranscriptsDetected: enhancedDetected,
      bulkDeleteFailureCount,
      csatAverage: csatCount > 0 ? csatTotal / csatCount : null,
      csatResponseCount: csatCount,
      csatRequestCount,
      csatResponseRate: csatRequestCount > 0 ? (csatCount / csatRequestCount) * 100 : null,
      csatDistribution,
      csatBuckets:
        csatCount > 0
          ? {
              satisfied: [...csatHist.entries()].reduce(
                (acc, [score, c]) => acc + (score >= 4 ? c : 0),
                0
              ),
              neutral: [...csatHist.entries()].reduce(
                (acc, [score, c]) => acc + (score === 3 ? c : 0),
                0
              ),
              dissatisfied: [...csatHist.entries()].reduce(
                (acc, [score, c]) => acc + (score <= 2 ? c : 0),
                0
              ),
            }
          : null,
      prrYesRate: prrTotal > 0 ? (prrYes / prrTotal) * 100 : null,
      prrResponseCount: prrTotal,
      prrRequestCount,
      prrResponseRate: prrRequestCount > 0 ? (prrTotal / prrRequestCount) * 100 : null,
      outcomeReasons: [...outcomeReasonMap.entries()]
        .map(([reason, count]) => ({ reason, count }))
        .sort((a, b) => b.count - a.count),
      impliedSuccessCount: impliedSuccessSessions,
      impliedSuccessRate: outcomes.resolved > 0 ? (impliedSuccessSessions / outcomes.resolved) * 100 : null,
      thumbsUpCount: thumbsUp,
      thumbsDownCount: thumbsDown,
      reactionPositiveRate:
        thumbsUp + thumbsDown > 0 ? (thumbsUp / (thumbsUp + thumbsDown)) * 100 : null,
      recentComments: collectedComments
        .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
        .slice(0, 25),
      totalUserQuestions,
      answeredQuestionCount: answeredUserQuestions,
      answeredQuestionRate:
        totalUserQuestions > 0 ? (answeredUserQuestions / totalUserQuestions) * 100 : null,
      topicTriggerStats,
      lowConfidenceIntentRate,
      dialogRedirects,
      dialogErrors,
      totalDialogErrors,
      sessionsWithErrors,
      channelMix,
      nodeLatencyTopSlow,
      uniqueUserCount: userIdHashAll.size,
      durationAuthoritativeRate: n > 0 ? (durationAuthCount / n) * 100 : 0,
      localeMix: [...localeMap.entries()]
        .map(([locale, count]) => ({ locale, count }))
        .sort((a, b) => b.count - a.count),
      variablesCaptured: [...variableMap.entries()]
        .map(([name, { count, sessionCount }]) => ({ name, count, sessionCount }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 25),
      quality: {
        escalatedSessions: outcomes.escalated,
        escalationRate: n > 0 ? (outcomes.escalated / n) * 100 : null,
        fallbackSessions: sessionsWithFallback,
        fallbackRate: n > 0 ? (sessionsWithFallback / n) * 100 : null,
        unknownIntentTurns: fallbackTurns,
        userTurns,
        sessionsWithEntraUser,
        sessionsWithoutEntraUser: n - sessionsWithEntraUser,
        toolCalls: {
          sessions: sessionsWithToolCalls,
          total: totalToolCalls,
          failed: failedToolCalls,
          byTool: [...toolMap.values()]
            .sort((a, b) => b.calls - a.calls || b.failures - a.failures || a.name.localeCompare(b.name))
            .slice(0, MAX_TOOL_ROWS),
        },
        knowledge: {
          sessions: sessionsWithKnowledge,
          searches: knowledgeSearches,
          searchesWithResultCount: knowledgeSearchesWithCount,
          searchesWithNoResults: knowledgeSearchesNoResults,
        },
        systemErrors: {
          sessions: sessionsWithSystemErrors,
          total: totalSystemErrors,
          byCode: [...errorCodeMap.entries()]
            .map(([code, count]) => ({ code, count }))
            .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
            .slice(0, MAX_ERROR_CODE_ROWS),
        },
      },
    },
    sessions,
  }
}

// ── Recommendations engine ─────────────────────────────────────────────────

export function getRecommendations(a: AgentAnalytics): Recommendation[] {
  if (a.totalSessions === 0) return []
  const recs: Recommendation[] = []
  const total = a.outcomes.resolved + a.outcomes.escalated + a.outcomes.abandoned + a.outcomes.unengaged
  const abandonRate = total > 0 ? (a.outcomes.abandoned / total) * 100 : 0
  const unengagedRate = total > 0 ? (a.outcomes.unengaged / total) * 100 : 0

  if (a.successRate < 50) {
    recs.push({ severity: 'critical', icon: '🚨', title: 'Low resolution rate', description: `Only ${a.successRate.toFixed(0)}% of sessions are resolved. Review topic coverage and knowledge sources.` })
  } else if (a.successRate < 75) {
    recs.push({ severity: 'warning', icon: '⚠️', title: 'Resolution rate could improve', description: `${a.successRate.toFixed(0)}% resolution. Analyze abandoned sessions to identify topic gaps.` })
  } else if (a.successRate >= 90) {
    recs.push({ severity: 'success', icon: '✅', title: 'Excellent resolution rate', description: `${a.successRate.toFixed(0)}% of conversations resolved successfully.` })
  }

  if (abandonRate > 30) {
    recs.push({ severity: 'critical', icon: '🚪', title: 'High abandonment rate', description: `${abandonRate.toFixed(0)}% of sessions are abandoned. Consider adding fallback responses or escalation paths.` })
  } else if (abandonRate > 15) {
    recs.push({ severity: 'warning', icon: '🚪', title: 'Moderate abandonment', description: `${abandonRate.toFixed(0)}% of sessions are abandoned. Review conversation flows.` })
  }

  if (unengagedRate > 40) {
    recs.push({ severity: 'warning', icon: '👻', title: 'Many unengaged sessions', description: `${unengagedRate.toFixed(0)}% of sessions have no meaningful interaction. Improve the welcome experience.` })
  }

  if (a.engagementRate < 40) {
    recs.push({ severity: 'warning', icon: '💬', title: 'Low engagement rate', description: `Only ${a.engagementRate.toFixed(0)}% of users sent more than one message. Improve initial prompts.` })
  } else if (a.engagementRate >= 80) {
    recs.push({ severity: 'success', icon: '🤝', title: 'Strong engagement', description: `${a.engagementRate.toFixed(0)}% of users engage in multi-turn conversations.` })
  }

  if (a.avgResponseTimeSeconds > 30) {
    recs.push({ severity: 'critical', icon: '🐢', title: 'Slow response time', description: `Average bot response takes ${a.avgResponseTimeSeconds.toFixed(0)}s. Check knowledge source lookups or API call bottlenecks.` })
  } else if (a.avgResponseTimeSeconds > 10) {
    recs.push({ severity: 'warning', icon: '⏱️', title: 'Response time above ideal', description: `Avg response is ${a.avgResponseTimeSeconds.toFixed(0)}s. Aim for under 5s.` })
  } else if (a.avgResponseTimeSeconds > 0 && a.avgResponseTimeSeconds <= 3) {
    recs.push({ severity: 'success', icon: '⚡', title: 'Fast response time', description: `${a.avgResponseTimeSeconds.toFixed(1)}s average response time.` })
  }

  const shortSessions = a.depthDistribution.find((d) => d.range === '1-2')?.count ?? 0
  const shortRate = a.totalSessions > 0 ? (shortSessions / a.totalSessions) * 100 : 0
  if (shortRate > 60) {
    recs.push({ severity: 'warning', icon: '📉', title: 'Most sessions are very short', description: `${shortRate.toFixed(0)}% of sessions have only 1-2 messages. Users may not be finding what they need.` })
  }

  if (a.sessionsChange < -30) {
    recs.push({ severity: 'warning', icon: '📊', title: 'Declining usage', description: `Session volume dropped ${Math.abs(a.sessionsChange).toFixed(0)}% vs previous week.` })
  } else if (a.sessionsChange > 50) {
    recs.push({ severity: 'info', icon: '📈', title: 'Strong growth', description: `Session volume grew ${a.sessionsChange.toFixed(0)}% week-over-week. Monitor error rates as load increases.` })
  }

  const peakHour = a.hourlyDistribution.reduce((max, h) => (h.count > max.count ? h : max), { hour: 0, count: 0 })
  if (peakHour.count > 0) {
    const h = peakHour.hour % 12 || 12
    const ampm = peakHour.hour < 12 ? 'AM' : 'PM'
    recs.push({ severity: 'info', icon: '🕐', title: `Peak usage at ${h} ${ampm}`, description: `Most conversations happen around ${h}:00 ${ampm}. Schedule maintenance outside this window.` })
  }

  // ── New signals from richer transcript parsing ───────────────────────────

  if (a.totalDialogErrors > 0) {
    const errorRate = a.totalSessions > 0 ? (a.sessionsWithErrors / a.totalSessions) * 100 : 0
    const topErr = a.dialogErrors[0]
    if (errorRate > 10) {
      recs.push({
        severity: 'critical',
        icon: '💥',
        title: 'Dialog errors detected',
        description: `${a.totalDialogErrors} error${a.totalDialogErrors !== 1 ? 's' : ''} across ${a.sessionsWithErrors} session${a.sessionsWithErrors !== 1 ? 's' : ''} (${errorRate.toFixed(0)}%)${topErr ? `. Worst topic: ${topErr.topic} (${topErr.count}×)` : ''}.`,
      })
    } else {
      recs.push({
        severity: 'warning',
        icon: '⚠️',
        title: 'Some dialog errors',
        description: `${a.totalDialogErrors} DialogErrorDetail event${a.totalDialogErrors !== 1 ? 's' : ''} recorded${topErr ? ` (top: ${topErr.topic})` : ''}.`,
      })
    }
  }

  if (a.batchSplitRate > 5) {
    recs.push({
      severity: 'warning',
      icon: '📦',
      title: 'Oversize sessions',
      description: `${a.batchSplitRate.toFixed(0)}% of sessions exceeded the 1 MB transcript cap and were split. Look for runaway loops or unbounded user inputs.`,
    })
  }

  if (a.tamperedSessionCount > 0) {
    recs.push({
      severity: 'info',
      icon: '✏️',
      title: 'Post-write edits',
      description: `${a.tamperedSessionCount} transcript${a.tamperedSessionCount !== 1 ? 's were' : ' was'} modified more than 60s after creation — confirm this is expected (DLP / PII scrub).`,
    })
  }

  if (a.lowConfidenceIntentRate !== null && a.lowConfidenceIntentRate > 30) {
    recs.push({
      severity: 'warning',
      icon: '🎯',
      title: 'Low-confidence intent routing',
      description: `${a.lowConfidenceIntentRate.toFixed(0)}% of intent recognitions have confidence under 0.5. Review trigger phrases for the affected topics.`,
    })
  }

  if (a.csatAverage !== null && a.csatResponseCount >= 5) {
    if (a.csatAverage >= 4) {
      recs.push({
        severity: 'success',
        icon: '⭐',
        title: 'High CSAT',
        description: `Avg CSAT ${a.csatAverage.toFixed(1)} across ${a.csatResponseCount} response${a.csatResponseCount !== 1 ? 's' : ''}.`,
      })
    } else if (a.csatAverage < 3) {
      recs.push({
        severity: 'critical',
        icon: '😞',
        title: 'Low CSAT',
        description: `Avg CSAT ${a.csatAverage.toFixed(1)} across ${a.csatResponseCount} response${a.csatResponseCount !== 1 ? 's' : ''}. Audit failing topics.`,
      })
    }
  }

  if (a.prrYesRate !== null && a.prrResponseCount >= 5 && a.prrYesRate < 50) {
    recs.push({
      severity: 'warning',
      icon: '🤔',
      title: 'Users say bot did not answer',
      description: `Only ${a.prrYesRate.toFixed(0)}% of post-resolution responses answered "yes" (${a.prrResponseCount} responses).`,
    })
  }

  if (a.schemaVersionMix.length > 1) {
    recs.push({
      severity: 'info',
      icon: '🔀',
      title: 'Mixed transcript schema versions',
      description: `Saw ${a.schemaVersionMix.length} content schema versions in this window — recent runtime upgrade. Verify parsing still produces expected counts.`,
    })
  }

  if (a.writeLatencyP95Seconds !== null && a.writeLatencyP95Seconds > 35 * 60) {
    recs.push({
      severity: 'info',
      icon: '⏳',
      title: 'Slow transcript flushes',
      description: `p95 write latency is ${(a.writeLatencyP95Seconds / 60).toFixed(0)} min — higher than the 30-min idle baseline. May indicate ingestion backpressure.`,
    })
  }

  if (a.bulkDeleteFailureCount !== null && a.bulkDeleteFailureCount > 0) {
    recs.push({
      severity: 'warning',
      icon: '🗑️',
      title: 'Retention bulk-delete failures',
      description: `${a.bulkDeleteFailureCount} bulk-delete failure${a.bulkDeleteFailureCount !== 1 ? 's' : ''} on conversation transcripts in this environment. Old transcripts may be accumulating beyond retention.`,
    })
  }

  const quality = a.quality
  if (quality.escalationRate !== null && quality.escalatedSessions >= 3 && quality.escalationRate > 20) {
    recs.push({
      severity: 'warning',
      icon: '🧑‍💼',
      title: 'High escalation rate',
      description: `${quality.escalationRate.toFixed(0)}% of sessions (${quality.escalatedSessions}) were escalated to a person. Review the topics that trigger the handoff.`,
    })
  }

  if (quality.fallbackRate !== null && quality.fallbackSessions >= 3 && quality.fallbackRate > 20) {
    recs.push({
      severity: 'warning',
      icon: '❓',
      title: 'Agent often does not understand',
      description: `${quality.fallbackRate.toFixed(0)}% of sessions (${quality.fallbackSessions}) hit an unknown-intent or fallback response. Add topics or knowledge sources for the missed questions.`,
    })
  }

  if (quality.toolCalls.total >= 5 && quality.toolCalls.failed / quality.toolCalls.total > 0.1) {
    const failedPct = (quality.toolCalls.failed / quality.toolCalls.total) * 100
    recs.push({
      severity: 'warning',
      icon: '🔧',
      title: 'Tool and connector calls are failing',
      description: `${quality.toolCalls.failed} of ${quality.toolCalls.total} tool, connector, or agent calls (${failedPct.toFixed(0)}%) reported a failure. Check connection health and permissions.`,
    })
  }

  const knowledge = quality.knowledge
  if (knowledge.searchesWithResultCount >= 5 && knowledge.searchesWithNoResults / knowledge.searchesWithResultCount > 0.3) {
    const noResultPct = (knowledge.searchesWithNoResults / knowledge.searchesWithResultCount) * 100
    recs.push({
      severity: 'info',
      icon: '📚',
      title: 'Knowledge searches return nothing',
      description: `${noResultPct.toFixed(0)}% of knowledge searches that reported a result count returned none. Check that the sources cover what users ask.`,
    })
  }

  return recs
}
