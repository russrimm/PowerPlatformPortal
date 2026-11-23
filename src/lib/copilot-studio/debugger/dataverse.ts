import 'server-only'

import { dataverseRequest } from '@/lib/upstream/dataverseRequest'
import type { DebugComponentRow } from './components'

const MAX_TRANSCRIPT_BATCHES = 20
const MAX_COMPONENTS = 2000
/** Only a well-formed timestamp is interpolated into the unquoted OData literal. */
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/

/** Carries the upstream status so `toClientError` preserves it without echoing the body. */
export class DataverseDebugRequestError extends Error {
  constructor(readonly status: number, readonly operation: string) {
    super(`Dataverse ${operation} request failed (${status})`)
  }
}

interface RawTranscriptRow {
  conversationtranscriptid?: string
  name?: string
  conversationstarttime?: string
  createdon?: string
  content?: string
  metadata?: string
  _bot_conversationtranscriptid_value?: string
}

export interface LoadedTranscript {
  transcriptId: string
  activities: unknown[]
  batchCount: number
  warnings: string[]
}

const TRANSCRIPT_SELECT = [
  'conversationtranscriptid',
  'name',
  'conversationstarttime',
  'createdon',
  'content',
  'metadata',
  '_bot_conversationtranscriptid_value',
].join(',')

function apiBase(instanceUrl: string): string {
  return `${instanceUrl.replace(/\/+$/, '')}/api/data/v9.2`
}

/**
 * Uses the shared Dataverse transport so 429 and transient 5xx responses are
 * retried with `Retry-After`. Upstream error bodies are discarded; only the
 * status reaches the caller.
 */
async function dataverseGet<T>(url: string, token: string, operation: string): Promise<T> {
  const result = await dataverseRequest<T>(url, { token, retries: 2 })
  if (!result.ok) throw new DataverseDebugRequestError(result.status || 502, operation)
  return result.data as T
}

/** OData string literal: single quotes are escaped by doubling them. */
function odataString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/**
 * Normalizes both documented `content` encodings into an activity array:
 * `{ activities: [...] }` and the older `{ text: "<json>" }` double encoding.
 */
export function extractTranscriptActivities(content: string | undefined): unknown[] {
  if (!content) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const obj = parsed as Record<string, unknown>
  if (Array.isArray(obj.activities)) return obj.activities
  if (typeof obj.text === 'string') {
    try {
      const inner = JSON.parse(obj.text) as unknown
      if (inner && typeof inner === 'object' && Array.isArray((inner as Record<string, unknown>).activities)) {
        return (inner as { activities: unknown[] }).activities
      }
    } catch {
      return []
    }
  }
  return []
}

function batchId(metadata: string | undefined): number {
  if (!metadata) return 1
  try {
    const raw = (JSON.parse(metadata) as { BatchId?: unknown }).BatchId
    const value = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseInt(raw, 10) : Number.NaN
    return Number.isFinite(value) && value > 0 ? value : 1
  } catch {
    return 1
  }
}

/**
 * Loads one conversation transcript and verifies it belongs to `botId`.
 *
 * Copilot Studio splits oversize conversations across several rows that share
 * `name` and `conversationstarttime`, ordered by `metadata.BatchId`. Those
 * sibling rows are merged so the report covers the whole conversation.
 * Returns `null` when the row does not exist or belongs to a different agent.
 */
export async function loadTranscriptForDebug(
  instanceUrl: string,
  botId: string,
  transcriptId: string,
  token: string,
): Promise<LoadedTranscript | null> {
  const base = apiBase(instanceUrl)
  let row: RawTranscriptRow
  try {
    row = await dataverseGet<RawTranscriptRow>(
      `${base}/conversationtranscripts(${transcriptId})?$select=${TRANSCRIPT_SELECT}`,
      token,
      'transcript',
    )
  } catch (error) {
    if (error instanceof DataverseDebugRequestError && error.status === 404) return null
    throw error
  }

  if (row._bot_conversationtranscriptid_value?.toLowerCase() !== botId.toLowerCase()) return null

  const warnings: string[] = []
  let rows: RawTranscriptRow[] = [row]

  if (row.name && row.conversationstarttime && ISO_DATETIME_RE.test(row.conversationstarttime)) {
    const filter = [
      `name eq ${odataString(row.name)}`,
      `_bot_conversationtranscriptid_value eq ${botId}`,
      `conversationstarttime eq ${row.conversationstarttime}`,
    ].join(' and ')
    try {
      const siblings = await dataverseGet<{ value?: RawTranscriptRow[] }>(
        `${base}/conversationtranscripts?$select=${TRANSCRIPT_SELECT}&$filter=${encodeURIComponent(filter)}&$top=${MAX_TRANSCRIPT_BATCHES + 1}`,
        token,
        'transcript batches',
      )
      const value = Array.isArray(siblings.value) ? siblings.value : []
      if (value.length > MAX_TRANSCRIPT_BATCHES) {
        warnings.push(
          `This conversation is split across more than ${MAX_TRANSCRIPT_BATCHES} transcript rows. Only the first ${MAX_TRANSCRIPT_BATCHES} are included.`,
        )
      }
      const bounded = value.slice(0, MAX_TRANSCRIPT_BATCHES)
      if (bounded.some((sibling) => sibling.conversationtranscriptid === row.conversationtranscriptid)) {
        rows = bounded
      } else if (bounded.length > 0) {
        rows = [row, ...bounded.slice(0, MAX_TRANSCRIPT_BATCHES - 1)]
      }
    } catch (error) {
      if (error instanceof DataverseDebugRequestError && (error.status === 401 || error.status === 403)) throw error
      warnings.push('Other parts of this conversation could not be loaded, so the report may be incomplete.')
    }
  }

  rows.sort((a, b) => batchId(a.metadata) - batchId(b.metadata))
  const activities = rows.flatMap((item) => extractTranscriptActivities(item.content))

  return {
    transcriptId: row.conversationtranscriptid ?? transcriptId,
    activities,
    batchCount: rows.length,
    warnings,
  }
}

/**
 * Loads the agent's components so step identifiers resolve to friendly names.
 * Failure is not fatal: the report falls back to raw identifiers.
 */
export async function loadComponentsForDebug(
  instanceUrl: string,
  botId: string,
  token: string,
): Promise<{ components: DebugComponentRow[]; warning?: string }> {
  const select = ['schemaname', 'name', 'componenttype', 'data'].join(',')
  const filter = encodeURIComponent(`_parentbotid_value eq ${botId}`)
  try {
    const json = await dataverseGet<{ value?: DebugComponentRow[] }>(
      `${apiBase(instanceUrl)}/botcomponents?$select=${select}&$filter=${filter}&$top=${MAX_COMPONENTS + 1}`,
      token,
      'components',
    )
    const rows = Array.isArray(json.value) ? json.value : []
    if (rows.length > MAX_COMPONENTS) {
      return {
        components: rows.slice(0, MAX_COMPONENTS),
        warning: `This agent has more than ${MAX_COMPONENTS} components. Only the first ${MAX_COMPONENTS} were loaded, so some step names may show raw identifiers.`,
      }
    }
    return { components: rows }
  } catch (error) {
    if (error instanceof DataverseDebugRequestError && (error.status === 401 || error.status === 403)) {
      return {
        components: [],
        warning: 'You do not have access to read this agent\'s components, so step names show raw identifiers.',
      }
    }
    return {
      components: [],
      warning: 'The agent\'s components could not be loaded, so step names show raw identifiers.',
    }
  }
}

/**
 * Loads exactly one transcript row's activities, without merging sibling
 * batches, so activity positions match the transcript viewer's. Returns null
 * when the row does not exist or belongs to a different agent.
 */
export async function loadTranscriptRowForAgent(
  instanceUrl: string,
  botId: string,
  transcriptId: string,
  token: string,
): Promise<{ transcriptId: string; activities: unknown[] } | null> {
  try {
    const row = await dataverseGet<RawTranscriptRow>(
      `${apiBase(instanceUrl)}/conversationtranscripts(${transcriptId})?$select=conversationtranscriptid,content,_bot_conversationtranscriptid_value`,
      token,
      'transcript',
    )
    if (row._bot_conversationtranscriptid_value?.toLowerCase() !== botId.toLowerCase()) return null
    return {
      transcriptId: row.conversationtranscriptid ?? transcriptId,
      activities: extractTranscriptActivities(row.content),
    }
  } catch (error) {
    if (error instanceof DataverseDebugRequestError && error.status === 404) return null
    throw error
  }
}

export interface TranscriptMatch {
  transcriptId: string
  createdOn?: string
}

export interface TranscriptLookupResult {
  matches: TranscriptMatch[]
  /** True when the search hit its row cap, so older matches may exist. */
  capped: boolean
}

const MAX_LOOKUP_ROWS = 10

/** Looks up one transcript row by ID, scoped to the agent. */
export async function findTranscriptById(
  instanceUrl: string,
  botId: string,
  transcriptId: string,
  token: string,
): Promise<TranscriptMatch | null> {
  try {
    const row = await dataverseGet<RawTranscriptRow>(
      `${apiBase(instanceUrl)}/conversationtranscripts(${transcriptId})?$select=conversationtranscriptid,createdon,_bot_conversationtranscriptid_value`,
      token,
      'transcript',
    )
    if (row._bot_conversationtranscriptid_value?.toLowerCase() !== botId.toLowerCase()) return null
    return { transcriptId: row.conversationtranscriptid ?? transcriptId, createdOn: row.createdon }
  } catch (error) {
    if (error instanceof DataverseDebugRequestError && error.status === 404) return null
    throw error
  }
}

/**
 * Finds transcripts whose activities carry `conversation.id === conversationId`.
 *
 * Conversation ID is not a `conversationtranscript` column; it lives inside
 * `content`. The search therefore runs a bounded `contains(content, ...)` query
 * over the agent's rows in the time window, then confirms each candidate by
 * parsing its activities, because `contains` can over-match.
 */
export async function findTranscriptsByConversationId(
  instanceUrl: string,
  botId: string,
  conversationId: string,
  sinceIso: string,
  token: string,
): Promise<TranscriptLookupResult> {
  const filter = [
    `_bot_conversationtranscriptid_value eq ${botId}`,
    `createdon ge ${sinceIso}`,
    `contains(content,${odataString(conversationId)})`,
  ].join(' and ')
  const json = await dataverseGet<{ value?: RawTranscriptRow[] }>(
    `${apiBase(instanceUrl)}/conversationtranscripts?$select=conversationtranscriptid,createdon,content` +
      `&$filter=${encodeURIComponent(filter)}&$orderby=${encodeURIComponent('createdon desc')}&$top=${MAX_LOOKUP_ROWS}`,
    token,
    'transcript search',
  )
  const rows = Array.isArray(json.value) ? json.value : []
  const matches: TranscriptMatch[] = []
  for (const row of rows) {
    if (!row.conversationtranscriptid) continue
    const confirmed = extractTranscriptActivities(row.content).some((activity) => {
      const conversation = (activity as { conversation?: { id?: unknown } } | null)?.conversation
      return conversation?.id === conversationId
    })
    if (confirmed) matches.push({ transcriptId: row.conversationtranscriptid, createdOn: row.createdon })
  }
  return { matches, capped: rows.length >= MAX_LOOKUP_ROWS }
}
