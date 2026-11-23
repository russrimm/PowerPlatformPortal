import 'server-only'
import type { Conversation, Message, RetrievedDoc, Thought, ToolCall, Turn } from './types'

const RESULT_COUNT_RE = /\[\s*(\d+)\s+results?\s*\]/i
const ZERO_RESULT_RE = /\b(no results|0 results|nothing found|no relevant)\b/i

export function parseKnowledgeResult(text: string | null | undefined): {
  docs: RetrievedDoc[]
  resultCount?: number
  zeroResult: boolean
} {
  if (!text) return { docs: [], zeroResult: false }
  const m = text.match(RESULT_COUNT_RE)
  const resultCount = m ? Number(m[1]) : undefined

  const docs: RetrievedDoc[] = []
  let current: Partial<RetrievedDoc> | null = null
  let snippetLines: string[] = []

  const flush = () => {
    if (current && (current.title || current.url || current.referenceId)) {
      const snippet = snippetLines.join(' ').trim() || undefined
      docs.push({ ...current, snippet })
    }
    snippetLines = []
    current = null
  }

  for (const line of text.split(/\r?\n/)) {
    const s = line.trim()
    if (s.startsWith('Title:')) {
      flush()
      current = { title: s.slice(6).trim() || undefined }
    } else if (s.startsWith('URL:')) {
      current = current ?? {}
      current.url = s.slice(4).trim() || undefined
    } else if (s.startsWith('ReferenceId:')) {
      current = current ?? {}
      current.referenceId = s.slice(12).trim() || undefined
    } else if (current && s && s !== '---') {
      snippetLines.push(s)
    }
  }
  flush()

  const zeroResult =
    resultCount === 0 || (docs.length === 0 && !!text && ZERO_RESULT_RE.test(text))

  return { docs, resultCount, zeroResult }
}

function parseToolCall(raw: Record<string, unknown>): ToolCall {
  const params = raw.params
  const result = typeof raw.result === 'string' ? raw.result : undefined
  const parsed = parseKnowledgeResult(result)
  return {
    id: typeof raw.id === 'string' ? raw.id : undefined,
    name: typeof raw.name === 'string' ? raw.name : undefined,
    status: typeof raw.status === 'string' ? raw.status : undefined,
    displayName: typeof raw.displayName === 'string' ? raw.displayName : undefined,
    params: (params && typeof params === 'object' && !Array.isArray(params))
      ? (params as Record<string, unknown>)
      : {},
    result,
    retrievedDocs: parsed.docs,
    resultCount: parsed.resultCount,
    zeroResult: parsed.zeroResult,
  }
}

function parseThought(raw: Record<string, unknown>): Thought {
  return {
    id: typeof raw.id === 'string' ? raw.id : undefined,
    status: typeof raw.status === 'string' ? raw.status : undefined,
    title: typeof raw.title === 'string' ? raw.title : undefined,
    description: typeof raw.description === 'string' ? raw.description : undefined,
  }
}

function parseMessage(raw: Record<string, unknown>): Message {
  const role = raw.role === 'user' ? 'user' : 'bot'
  const toolCalls = Array.isArray(raw.toolCalls)
    ? raw.toolCalls
        .filter((tc): tc is Record<string, unknown> => !!tc && typeof tc === 'object')
        .map(parseToolCall)
    : []
  const thoughts = Array.isArray(raw.thoughts)
    ? raw.thoughts
        .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
        .map(parseThought)
    : []
  return {
    role,
    id: typeof raw.id === 'string' ? raw.id : undefined,
    text: typeof raw.text === 'string' ? raw.text : '',
    toolCalls,
    thoughts,
  }
}

function extractMessageList(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) {
    return raw.filter((m): m is Record<string, unknown> => !!m && typeof m === 'object')
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    for (const key of ['messages', 'activities', 'conversation', 'items']) {
      const v = obj[key]
      if (Array.isArray(v)) {
        return v.filter((m): m is Record<string, unknown> => !!m && typeof m === 'object')
      }
    }
  }
  throw new Error('Unrecognised transcript shape (expected an array of messages)')
}

function groupTurns(messages: Message[]): Turn[] {
  const turns: Turn[] = []
  let current: Turn | null = null
  let idx = 0
  for (const msg of messages) {
    if (msg.role === 'user') {
      if (current) turns.push(current)
      current = { index: idx++, userMessage: msg, botMessages: [] }
    } else {
      if (!current) current = { index: idx++, userMessage: null, botMessages: [] }
      current.botMessages.push(msg)
    }
  }
  if (current) turns.push(current)
  return turns
}

export function parseModernTranscript(raw: unknown): Conversation {
  const messages = extractMessageList(raw).map(parseMessage)
  return { messages, turns: groupTurns(messages), source: 'modern-upload' }
}

// Best-effort adaptation of a classic Bot Framework activity list (the shape
// returned by /api/power-platform/dataverse/transcripts) into the Message
// model. Modern signals (toolCalls, thoughts, retrieval blocks) are absent
// from classic activities, so the resulting Conversation supports overview,
// citation-marker counting, and basic groundedness — not tool/knowledge deep
// analysis. Analyzer routes should emit a warning noting this.
export function parseDataverseActivities(activities: unknown[]): Conversation {
  const messages: Message[] = []
  for (const a of activities) {
    if (!a || typeof a !== 'object') continue
    const act = a as Record<string, unknown>
    const type = typeof act.type === 'string' ? act.type : ''
    if (type && type !== 'message') continue
    const from = (act.from && typeof act.from === 'object') ? act.from as Record<string, unknown> : {}
    const rawRole = from.role
    let role: 'user' | 'bot'
    if (rawRole === 'user' || rawRole === 1) role = 'user'
    else if (rawRole === 'bot' || rawRole === 0) role = 'bot'
    else role = 'bot'
    const text = typeof act.text === 'string' ? act.text : ''
    if (!text.trim()) continue
    messages.push({
      role,
      id: typeof act.id === 'string' ? act.id : undefined,
      text,
      toolCalls: [],
      thoughts: [],
    })
  }
  return { messages, turns: groupTurns(messages), source: 'dataverse-activities' }
}
