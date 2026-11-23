// Converts Copilot Studio Bot Framework activities into a debugger model of
// sessions, turns, and steps. Pure and framework-free.
//
// Microsoft does not publicly document the payloads of generative-orchestration
// trace events (`DynamicPlanReceived`, `DynamicPlanStepTriggered`,
// `DynamicPlanStepBindUpdate`, `DynamicPlanStepFinished`, ...). Every field is
// probed defensively: when a field is absent the model records "unknown"
// rather than inventing a value, and unrecognized event names are reported.

import {
  classifyStepKind,
  friendlyStepName,
  isSystemTopicIdentifier,
  lookupComponent,
  type DebugComponentMap,
} from './components'
import type {
  DebugConversationInfo,
  DebugKnowledge,
  DebugKnowledgeResult,
  DebugMessage,
  DebugSession,
  DebugStep,
  DebugStepError,
  DebugStepStatus,
  DebugSystemError,
  DebugTokenUsage,
  DebugTurn,
} from './types'

type JsonObject = Record<string, unknown>

const MAX_UNRECOGNIZED_EVENTS = 50
const MAX_KNOWLEDGE_RESULTS = 50

/** Event names that carry no debugging signal of their own. */
const IGNORED_EVENTS = new Set([
  'startconversation',
  'variableassignment',
  'impliedsuccess',
  'csatsurveyrequest',
  'csatsurveyresponse',
  'prrsurveyrequest',
  'prrsurveyresponse',
  'nodetrace',
])

const RAI_PATTERN = /content.?filter|responsible.?ai|\brai\b|openai.?content|jailbreak|contentmoderation|blocked.?by.?policy/i

export interface ParsedConversation {
  conversation: DebugConversationInfo
  sessions: DebugSession[]
  turns: DebugTurn[]
  hasPlanEvents: boolean
  unrecognizedEvents: string[]
}

function asObject(value: unknown): JsonObject | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : undefined
}

function str(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? trimmed : undefined
  }
  return undefined
}

function num(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

function firstString(obj: JsonObject | undefined, keys: string[]): string | undefined {
  if (!obj) return undefined
  for (const key of keys) {
    const value = str(obj[key])
    if (value) return value
  }
  return undefined
}

function firstNumber(obj: JsonObject | undefined, keys: string[]): number | undefined {
  if (!obj) return undefined
  for (const key of keys) {
    const value = num(obj[key])
    if (value !== undefined) return value
  }
  return undefined
}

interface Timestamp {
  ms: number
  /** 1000 when the source was an integer epoch-seconds value. */
  precisionMs: number
}

/**
 * Copilot Studio documents transcript timestamps as epoch seconds, but some
 * runtimes emit milliseconds or ISO strings. Values under 1e12 are seconds.
 */
export function parseTimestamp(raw: unknown): Timestamp | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw >= 1e12) return { ms: raw, precisionMs: 1 }
    return { ms: raw * 1000, precisionMs: Number.isInteger(raw) ? 1000 : 1 }
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) return { ms: parsed, precisionMs: 1 }
    const asNumber = Number(raw)
    if (Number.isFinite(asNumber)) return parseTimestamp(asNumber)
  }
  return undefined
}

/**
 * Parses a .NET TimeSpan (`[d.]hh:mm:ss[.fffffff]`) or a numeric millisecond
 * value. Returns undefined for anything else.
 */
export function parseDurationMs(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return raw
  if (typeof raw !== 'string') return undefined
  const match = raw.trim().match(/^(?:(\d+)\.)?(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,7}))?$/)
  if (!match) return undefined
  const [, days, hours, minutes, seconds, fraction] = match
  const fractionMs = fraction ? Number(`0.${fraction}`) * 1000 : 0
  return (
    Number(days ?? 0) * 86_400_000 +
    Number(hours) * 3_600_000 +
    Number(minutes) * 60_000 +
    Number(seconds) * 1000 +
    fractionMs
  )
}

function roleOf(activity: JsonObject): 'user' | 'bot' | 'other' {
  const from = asObject(activity.from)
  const role = from?.role
  if (role === 'user' || role === 1) return 'user'
  if (role === 'bot' || role === 0) return 'bot'
  return 'other'
}

/**
 * The event key. Activity `name` wins; `valueType` next. `value.type` is used
 * only as a last resort because some plan events use it for the step type.
 */
function eventKey(activity: JsonObject): string | undefined {
  return str(activity.name) ?? str(activity.valueType) ?? str(asObject(activity.value)?.type)
}

function extractError(source: JsonObject | undefined): DebugStepError | undefined {
  if (!source) return undefined
  const nested = asObject(source.error) ?? asObject(source.exception)
  const code =
    firstString(nested, ['code', 'errorCode', 'Code']) ??
    firstString(source, ['errorCode', 'ErrorCode'])
  const message =
    firstString(nested, ['message', 'errorMessage', 'Message']) ??
    firstString(source, ['errorMessage', 'ErrorMessage']) ??
    str(source.error) ??
    str(source.exception)
  const category = firstString(nested, ['raiCategory', 'category']) ?? firstString(source, ['raiCategory'])
  if (!code && !message && !category) return undefined
  const responsibleAiBlock =
    !!category ||
    RAI_PATTERN.test(code ?? '') ||
    RAI_PATTERN.test(message ?? '') ||
    source.contentFilterResults !== undefined
  return {
    ...(code ? { code } : {}),
    ...(message ? { message } : {}),
    ...(responsibleAiBlock ? { responsibleAiBlock: true } : {}),
  }
}

function extractTokens(value: JsonObject | undefined): DebugTokenUsage | undefined {
  if (!value) return undefined
  const usage = asObject(value.tokenUsage) ?? asObject(value.usage) ?? asObject(value.modelUsage) ?? value
  const prompt = firstNumber(usage, ['promptTokens', 'prompt_tokens', 'inputTokens', 'input_tokens'])
  const completion = firstNumber(usage, ['completionTokens', 'completion_tokens', 'outputTokens', 'output_tokens'])
  const total = firstNumber(usage, ['totalTokens', 'total_tokens'])
  const model = firstString(usage, ['modelName', 'model']) ?? firstString(value, ['modelName', 'model'])
  if (prompt === undefined && completion === undefined && total === undefined) return undefined
  return {
    ...(prompt !== undefined ? { prompt } : {}),
    ...(completion !== undefined ? { completion } : {}),
    total: total ?? (prompt ?? 0) + (completion ?? 0),
    ...(model ? { model } : {}),
  }
}

function classifyStatus(value: JsonObject, error: DebugStepError | undefined): DebugStepStatus {
  if (error) return 'failed'
  const state = firstString(value, ['state', 'status', 'outcome', 'result'])?.toLowerCase()
  if (!state) return 'finished'
  if (['failed', 'failure', 'error', 'errored', 'faulted', 'exception'].includes(state)) return 'failed'
  if (['cancelled', 'canceled', 'aborted'].includes(state)) return 'cancelled'
  if (['completed', 'complete', 'succeeded', 'success', 'successful', 'done', 'finished', 'ok'].includes(state)) {
    return 'succeeded'
  }
  return 'finished'
}

function knowledgeNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const names: string[] = []
  for (const item of raw) {
    const name = str(item) ?? firstString(asObject(item), ['displayName', 'name', 'identifier', 'title', 'url'])
    if (name && !names.includes(name)) names.push(name)
  }
  return names
}

function knowledgeResults(raw: unknown): DebugKnowledgeResult[] {
  if (!Array.isArray(raw)) return []
  const results: DebugKnowledgeResult[] = []
  for (const item of raw.slice(0, MAX_KNOWLEDGE_RESULTS)) {
    const obj = asObject(item)
    if (!obj) {
      const name = str(item)
      if (name) results.push({ name })
      continue
    }
    const name = firstString(obj, ['name', 'title', 'displayName', 'fileName'])
    const url = firstString(obj, ['url', 'uri', 'link', 'source'])
    const type = firstString(obj, ['type', 'sourceType', 'kind'])
    if (name || url) results.push({ ...(name ? { name } : {}), ...(url ? { url } : {}), ...(type ? { type } : {}) })
  }
  return results
}

function extractCitations(activity: JsonObject): DebugKnowledgeResult[] {
  const entities = Array.isArray(activity.entities) ? activity.entities : []
  const citations: DebugKnowledgeResult[] = []
  for (const entity of entities) {
    const list = asObject(entity)?.citation
    if (!Array.isArray(list)) continue
    for (const citation of list) {
      const appearance = asObject(asObject(citation)?.appearance) ?? asObject(citation)
      const name = firstString(appearance, ['name', 'title'])
      const url = firstString(appearance, ['url'])
      if (name || url) citations.push({ ...(name ? { name } : {}), ...(url ? { url } : {}) })
    }
  }
  return citations
}

function toMessage(activity: JsonObject, ts: Timestamp | undefined): DebugMessage {
  const attachments = Array.isArray(activity.attachments) ? activity.attachments : []
  return {
    ...(str(activity.id) ? { id: str(activity.id) } : {}),
    text: typeof activity.text === 'string' ? activity.text : '',
    ...(ts ? { timestamp: ts.ms } : {}),
    attachmentTypes: attachments
      .map((attachment) => str(asObject(attachment)?.contentType))
      .filter((type): type is string => !!type),
    citations: extractCitations(activity),
  }
}

function emptyTurn(index: number, sessionIndex: number, userMessage: DebugMessage | null): DebugTurn {
  return {
    index,
    sessionIndex,
    userMessage,
    botMessages: [],
    steps: [],
    systemErrors: [],
    topics: [],
    planCancelled: false,
    fallbackTriggered: false,
    escalated: false,
    stats: { stepCount: 0, failedCount: 0, incompleteCount: 0, slowStepCount: 0 },
  }
}

interface DialogTrace {
  topicId: string
  failed: boolean
  message?: string
  timestamp?: number
}

export function parseActivities(rawActivities: unknown[], components: DebugComponentMap): ParsedConversation {
  const conversation: DebugConversationInfo = { isDesignMode: false, escalated: false }
  const sessions: DebugSession[] = [{ index: 0, turnIndexes: [] }]
  const turns: DebugTurn[] = []
  // Raw step IDs are only unique within a turn: a later turn can reuse one.
  const stepsByTurnId = new Map<string, DebugStep>()
  const usedStepIds = new Set<string>()
  const turnKey = (turnIndex: number, rawId: string) => `${turnIndex}|${rawId}`
  const stepTimestampPrecision = new Map<string, number>()
  const openConnectedAgents: DebugStep[] = []
  const toolNames = new Map<string, string>()
  const unrecognized = new Set<string>()
  const dialogTraces = new Map<number, DialogTrace[]>()
  let hasPlanEvents = false
  let sessionBreakPending = false
  let current: DebugTurn | null = null
  let syntheticStepCounter = 0

  const currentSession = () => sessions[sessions.length - 1]

  const ensureTurn = (): DebugTurn => {
    if (!current) {
      current = emptyTurn(turns.length, currentSession().index, null)
      turns.push(current)
      currentSession().turnIndexes.push(current.index)
    }
    return current
  }

  const observeTime = (turn: DebugTurn, ts: Timestamp | undefined) => {
    if (!ts) return
    turn.startedAt = turn.startedAt === undefined ? ts.ms : Math.min(turn.startedAt, ts.ms)
    turn.finishedAt = turn.finishedAt === undefined ? ts.ms : Math.max(turn.finishedAt, ts.ms)
    const session = sessions[turn.sessionIndex]
    session.startedAt = session.startedAt === undefined ? ts.ms : Math.min(session.startedAt, ts.ms)
    session.endedAt = session.endedAt === undefined ? ts.ms : Math.max(session.endedAt, ts.ms)
    conversation.startedAt = conversation.startedAt === undefined ? ts.ms : Math.min(conversation.startedAt, ts.ms)
    conversation.endedAt = conversation.endedAt === undefined ? ts.ms : Math.max(conversation.endedAt, ts.ms)
  }

  const allOpenSteps = (turn: DebugTurn): DebugStep[] => {
    const open: DebugStep[] = []
    const visit = (steps: DebugStep[]) => {
      for (const step of steps) {
        if (step.status === 'incomplete') open.push(step)
        visit(step.children)
      }
    }
    visit(turn.steps)
    return open
  }

  const lastStep = (turn: DebugTurn, predicate: (step: DebugStep) => boolean): DebugStep | undefined => {
    let found: DebugStep | undefined
    const visit = (steps: DebugStep[]) => {
      for (const step of steps) {
        if (predicate(step)) found = step
        visit(step.children)
      }
    }
    visit(turn.steps)
    return found
  }

  const createStep = (
    turn: DebugTurn,
    value: JsonObject,
    ts: Timestamp | undefined,
  ): DebugStep => {
    const rawId = firstString(value, ['stepId', 'id'])
    let id = rawId ?? `step-${++syntheticStepCounter}`
    if (usedStepIds.has(id)) id = `${id}#${++syntheticStepCounter}`
    const identifier = firstString(value, ['taskDialogId', 'toolId', 'identifier', 'dialogId', 'actionId'])
    const typeHint = firstString(value, ['type', 'stepType', 'kind'])
    const component = lookupComponent(identifier, components)
    const planId = firstString(value, ['planIdentifier', 'planId'])
    const thought = firstString(value, ['thought', 'reasoning', 'rationale'])
    const knownName = identifier ? toolNames.get(identifier.toLowerCase()) : undefined
    const step: DebugStep = {
      id,
      turnIndex: turn.index,
      kind: classifyStepKind(typeHint, identifier, component),
      name: knownName ?? friendlyStepName(identifier, component, typeHint ?? 'Step'),
      ...(identifier ? { identifier } : {}),
      ...(planId ? { planId } : {}),
      status: 'incomplete',
      ...(ts ? { startedAt: ts.ms } : {}),
      durationSource: 'none',
      ...(thought ? { thought } : {}),
      children: [],
      recognized: !!(identifier || typeHint || rawId),
    }
    if (ts) stepTimestampPrecision.set(id, ts.precisionMs)

    const parent = [...openConnectedAgents].reverse().find(
      (candidate) =>
        candidate.status === 'incomplete' &&
        candidate.turnIndex === turn.index &&
        (!planId || !candidate.planId || candidate.planId !== planId),
    )
    if (parent) {
      step.parentId = parent.id
      parent.children.push(step)
    } else {
      turn.steps.push(step)
    }
    usedStepIds.add(id)
    if (rawId) stepsByTurnId.set(turnKey(turn.index, rawId), step)
    if (step.kind === 'connectedAgent') openConnectedAgents.push(step)
    return step
  }

  const findStepFor = (turn: DebugTurn, value: JsonObject): DebugStep | undefined => {
    const id = firstString(value, ['stepId', 'id'])
    const byId = id ? stepsByTurnId.get(turnKey(turn.index, id)) : undefined
    if (byId) return byId
    const identifier = firstString(value, ['taskDialogId', 'toolId', 'identifier', 'dialogId', 'actionId'])
    const open = allOpenSteps(turn)
    if (identifier) {
      const match = [...open].reverse().find((step) => step.identifier === identifier)
      if (match) return match
    }
    return open.at(-1)
  }

  const finishStep = (turn: DebugTurn, value: JsonObject, ts: Timestamp | undefined) => {
    const step = findStepFor(turn, value) ?? createStep(turn, value, undefined)
    const observation = value.observation ?? value.output ?? value.result
    if (observation !== undefined) step.observation = observation
    const error = extractError(value) ?? extractError(asObject(observation))
    if (error) step.error = error
    step.status = classifyStatus(value, error)
    if (ts) step.finishedAt = ts.ms
    const tokens = extractTokens(value)
    if (tokens) step.tokens = tokens
    const thought = firstString(value, ['thought', 'reasoning'])
    if (thought && !step.thought) step.thought = thought

    const reported = parseDurationMs(
      value.executionTime ?? value.duration ?? value.elapsed ?? value.durationMs ?? value.elapsedMs,
    )
    if (reported !== undefined) {
      step.durationMs = Math.round(reported)
      step.durationSource = 'reported'
    } else if (step.startedAt !== undefined && step.finishedAt !== undefined && step.finishedAt >= step.startedAt) {
      step.durationMs = step.finishedAt - step.startedAt
      step.durationSource = 'timestamps'
      const precision = Math.max(stepTimestampPrecision.get(step.id) ?? 1, ts?.precisionMs ?? 1)
      if (precision > 1) step.durationPrecisionMs = precision
    }

    if (step.kind === 'connectedAgent') {
      const index = openConnectedAgents.lastIndexOf(step)
      if (index >= 0) openConnectedAgents.splice(index, 1)
    }
  }

  const attachKnowledge = (turn: DebugTurn, value: JsonObject) => {
    const searched = knowledgeNames(value.knowledgeSources ?? value.searchedKnowledgeSources)
    const output = knowledgeResults(
      value.outputKnowledgeSources ?? value.filteredResults ?? value.fullResults ?? value.results,
    )
    const reportedCount = firstNumber(value, ['resultCount', 'resultsCount'])
    const resultsArray = value.filteredResults ?? value.fullResults ?? value.results
    const resultCount = reportedCount ?? (Array.isArray(resultsArray) ? resultsArray.length : undefined)
    const toolId = firstString(value, ['stepId', 'toolId'])
    const target =
      (toolId ? stepsByTurnId.get(turnKey(turn.index, toolId)) : undefined) ??
      lastStep(turn, (step) => step.kind === 'knowledge') ??
      lastStep(turn, () => true)
    if (!target) return
    const knowledge: DebugKnowledge = target.knowledge ?? { searched: [], output: [] }
    for (const name of searched) if (!knowledge.searched.includes(name)) knowledge.searched.push(name)
    knowledge.output.push(...output.slice(0, MAX_KNOWLEDGE_RESULTS - knowledge.output.length))
    if (resultCount !== undefined) knowledge.resultCount = resultCount
    target.knowledge = knowledge
  }

  const addSystemError = (turn: DebugTurn, value: JsonObject, ts: Timestamp | undefined) => {
    const error = extractError(value)
    const isUserError = typeof value.isUserError === 'boolean' ? value.isUserError : undefined
    const systemError: DebugSystemError = {
      ...(error?.code ? { code: error.code } : {}),
      ...(error?.message ? { message: error.message } : {}),
      ...(ts ? { timestamp: ts.ms } : {}),
      ...(isUserError !== undefined ? { isUserError } : {}),
      ...(error?.responsibleAiBlock ? { responsibleAiBlock: true } : {}),
    }
    turn.systemErrors.push(systemError)
    const open = allOpenSteps(turn).at(-1)
    if (open && !open.error && error) {
      open.error = error
    }
  }

  for (const raw of rawActivities) {
    const activity = asObject(raw)
    if (!activity) continue
    const type = str(activity.type)?.toLowerCase() ?? ''
    const ts = parseTimestamp(activity.timestamp)
    const role = roleOf(activity)
    const value = asObject(activity.value)

    const conversationRef = asObject(activity.conversation)
    conversation.conversationId ??= str(conversationRef?.id)
    conversation.channelId ??= str(activity.channelId)
    conversation.locale ??= str(activity.locale)
    if (value?.isDesignMode === true || asObject(value?.ConversationInfo)?.isDesignMode === true) {
      conversation.isDesignMode = true
    }

    if (type === 'message' && role === 'user') {
      if (sessionBreakPending) {
        sessions.push({ index: sessions.length, turnIndexes: [] })
        sessionBreakPending = false
      }
      const turn = emptyTurn(turns.length, currentSession().index, toMessage(activity, ts))
      turns.push(turn)
      currentSession().turnIndexes.push(turn.index)
      current = turn
      observeTime(turn, ts)
      conversation.endUserObjectId ??= str(asObject(activity.from)?.aadObjectId)
      continue
    }

    if (type === 'typing') continue

    const turn = ensureTurn()
    observeTime(turn, ts)

    const channelData = asObject(activity.channelData)
    if (type === 'handoff' || channelData?.escalated === true || str(activity.name) === 'handoff.initiate') {
      turn.escalated = true
      conversation.escalated = true
      continue
    }

    if (type === 'message' && role !== 'user') {
      turn.botMessages.push(toMessage(activity, ts))
      continue
    }

    const key = eventKey(activity)?.toLowerCase()
    if (!key) continue
    const payload = value ?? {}

    switch (key) {
      case 'dynamicplanreceived': {
        hasPlanEvents = true
        const definitions = Array.isArray(payload.toolDefinitions) ? payload.toolDefinitions : []
        for (const definition of definitions) {
          const def = asObject(definition)
          const identifier = firstString(def, ['identifier', 'schemaName', 'id'])
          const name = firstString(def, ['displayName', 'name'])
          if (identifier && name) toolNames.set(identifier.toLowerCase(), name)
        }
        conversation.model ??= firstString(payload, ['modelName', 'model'])
        break
      }
      case 'dynamicplanreceiveddebug': {
        hasPlanEvents = true
        turn.planSummary ??= firstString(payload, ['summary', 'ask'])
        break
      }
      case 'dynamicplansteptriggered': {
        hasPlanEvents = true
        createStep(turn, payload, ts)
        break
      }
      case 'dynamicplanstepbindupdate': {
        hasPlanEvents = true
        const step = findStepFor(turn, payload) ?? createStep(turn, payload, ts)
        const args = payload.arguments ?? payload.inputs ?? payload.parameters
        if (args !== undefined) step.arguments = args
        break
      }
      case 'dynamicplanstepfinished': {
        hasPlanEvents = true
        finishStep(turn, payload, ts)
        break
      }
      case 'dynamicplanfinished': {
        hasPlanEvents = true
        if (payload.wasCancelled === true) {
          turn.planCancelled = true
          for (const step of allOpenSteps(turn)) step.status = 'cancelled'
        }
        break
      }
      case 'sessioninfo': {
        const session = currentSession()
        session.outcome = firstString(payload, ['outcome']) ?? session.outcome
        session.outcomeReason = firstString(payload, ['outcomeReason', 'reason']) ?? session.outcomeReason
        const turnCount = num(payload.turnCount)
        if (turnCount !== undefined) session.reportedTurnCount = turnCount
        const start = parseTimestamp(payload.startTimeUtc)
        const end = parseTimestamp(payload.endTimeUtc)
        if (start) session.startedAt = start.ms
        if (end) session.endedAt = end.ms
        if (session.outcome) conversation.outcome = session.outcome
        sessionBreakPending = true
        break
      }
      case 'conversationinfo': {
        conversation.locale ??= firstString(payload, ['locale'])
        if (payload.isDesignMode === true) conversation.isDesignMode = true
        break
      }
      case 'intentrecognition': {
        const topic = firstString(payload, ['topicName', 'intentName', 'intentId', 'dialogSchemaName'])
        if (topic && !turn.topics.includes(topic)) turn.topics.push(topic)
        if (topic && /fallback|onunknownintent/i.test(topic)) turn.fallbackTriggered = true
        break
      }
      case 'unknownintent': {
        turn.fallbackTriggered = true
        break
      }
      case 'dialogtracing': {
        const actions = Array.isArray(payload.actions) ? payload.actions : []
        const traces = dialogTraces.get(turn.index) ?? []
        for (const action of actions) {
          const act = asObject(action)
          const topicId = firstString(act, ['topicId', 'dialogId'])
          if (!topicId) continue
          const exception = str(act?.exception) ?? firstString(asObject(act?.exception), ['message'])
          traces.push({ topicId, failed: !!exception, message: exception, timestamp: ts?.ms })
          const name = friendlyStepName(topicId, lookupComponent(topicId, components), topicId)
          if (!turn.topics.includes(name)) turn.topics.push(name)
          if (/fallback|onunknownintent/i.test(topicId)) turn.fallbackTriggered = true
        }
        dialogTraces.set(turn.index, traces)
        break
      }
      case 'errorcode':
      case 'errortracedata':
      case 'error': {
        addSystemError(turn, payload, ts)
        break
      }
      default: {
        if (key.endsWith('searchtooltracedata') || key.includes('knowledgetracedata')) {
          attachKnowledge(turn, payload)
        } else if (IGNORED_EVENTS.has(key) || key === 'generativeanswerssupportdata') {
          // Known, intentionally not modeled.
        } else if ((type === 'event' || type === 'trace') && unrecognized.size < MAX_UNRECOGNIZED_EVENTS) {
          unrecognized.add(eventKey(activity) ?? key)
        }
      }
    }
  }

  // Classic agents have no plan events. Synthesize topic steps from dialog
  // tracing so the execution path still shows which topics ran.
  if (!hasPlanEvents) {
    for (const [turnIndex, traces] of dialogTraces) {
      const turn = turns[turnIndex]
      const byTopic = new Map<string, DebugStep>()
      for (const trace of traces) {
        let step = byTopic.get(trace.topicId)
        if (!step) {
          const component = lookupComponent(trace.topicId, components)
          step = {
            id: `topic-${turnIndex}-${byTopic.size}`,
            turnIndex,
            kind: isSystemTopicIdentifier(trace.topicId) ? 'systemTopic' : component?.kind ?? 'topic',
            name: friendlyStepName(trace.topicId, component, trace.topicId),
            identifier: trace.topicId,
            status: 'finished',
            ...(trace.timestamp !== undefined ? { startedAt: trace.timestamp } : {}),
            durationSource: 'none',
            children: [],
            recognized: true,
          }
          byTopic.set(trace.topicId, step)
          turn.steps.push(step)
        }
        if (trace.failed) {
          step.status = 'failed'
          step.error = { message: trace.message }
        }
      }
    }
  }

  for (const turn of turns) {
    if (turn.startedAt !== undefined && turn.finishedAt !== undefined) {
      turn.durationMs = turn.finishedAt - turn.startedAt
    }
  }
  if (conversation.startedAt !== undefined && conversation.endedAt !== undefined) {
    conversation.durationMs = conversation.endedAt - conversation.startedAt
  }
  if (!conversation.model) {
    const stack = turns.flatMap((turn) => turn.steps)
    for (let i = 0; i < stack.length && !conversation.model; i++) {
      const step = stack[i]
      if (step.tokens?.model) conversation.model = step.tokens.model
      stack.push(...step.children)
    }
  }

  return {
    conversation,
    sessions: sessions.filter((session) => session.turnIndexes.length > 0 || session.outcome !== undefined),
    turns,
    hasPlanEvents,
    unrecognizedEvents: [...unrecognized].sort(),
  }
}

/**
 * Cheap per-activity check used to flag conversations with errors in a list
 * without building a full report: a failed plan step, an error trace, or a
 * classic dialog action that raised an exception.
 */
export function activityReportsError(raw: unknown): boolean {
  const activity = asObject(raw)
  if (!activity) return false
  const key = eventKey(activity)?.toLowerCase()
  const value = asObject(activity.value)
  if (!key || !value) return false
  if (key === 'dynamicplanstepfinished') {
    // Same observation aliases as the full parser's finishStep.
    const observation = value.observation ?? value.output ?? value.result
    const error = extractError(value) ?? extractError(asObject(observation))
    return classifyStatus(value, error) === 'failed'
  }
  if (key === 'errorcode' || key === 'errortracedata' || key === 'error') return true
  if (key === 'dialogtracing' && Array.isArray(value.actions)) {
    return value.actions.some((action) => {
      const exception = asObject(action)?.exception
      return exception !== undefined && exception !== null && exception !== ''
    })
  }
  return false
}
