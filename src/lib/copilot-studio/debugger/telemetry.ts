// Correlates environment-level Application Insights agent spans with the
// steps parsed from a transcript. Pure and client-safe.
//
// Span fields follow the documented GenAI span conventions used by Copilot
// Studio environment-level telemetry (see src/lib/copilot-studio/toolCallReport.ts).
// Transcript step identifiers and span tool names come from different systems,
// so a step match is a best-effort name comparison and is labeled as such.

import { flattenSteps } from './timeline'
import type { DebugStep, DebugTurn } from './types'

export type AgentSpanName = 'InvokeAgent' | 'ExecuteTool' | 'OutputMessages'

export interface ConversationSpan {
  timestamp: number
  spanName: AgentSpanName
  toolName?: string
  toolType?: string
  toolCallId?: string
  agentName?: string
  requestModel?: string
  channel?: string
  errorType?: string
  resultCode?: string
  durationMs?: number
  /** null when the exported `success` value could not be read as a boolean. */
  succeeded: boolean | null
  operationId?: string
  spanId?: string
  parentSpanId?: string
  /** Greater than 1 when sampling kept this span to represent others. */
  itemCount: number
}

export interface CorrelatedToolSpan extends ConversationSpan {
  matchedStepId?: string
  matchedStepName?: string
}

export interface TelemetryTrace {
  operationId: string
  startedAt: number
  /** Turn whose start time precedes the trace; undefined when none fits. */
  turnIndex?: number
  invokeAgent?: ConversationSpan
  tools: CorrelatedToolSpan[]
  outputs: ConversationSpan[]
}

/** Transcript timestamps often have one-second resolution, so allow that much skew. */
const TURN_MATCH_TOLERANCE_MS = 2000
const SPAN_NAMES = new Set<AgentSpanName>(['InvokeAgent', 'ExecuteTool', 'OutputMessages'])

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function num(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

export function normalizeSpanRows(rows: Record<string, unknown>[]): ConversationSpan[] {
  const spans: ConversationSpan[] = []
  for (const row of rows) {
    const spanName = row.spanName
    if (typeof spanName !== 'string' || !SPAN_NAMES.has(spanName as AgentSpanName)) continue
    const timestamp = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : Number.NaN
    if (!Number.isFinite(timestamp)) continue
    const succeeded = typeof row.callSucceeded === 'boolean' ? row.callSucceeded : null
    const itemCount = num(row.itemCount)
    const durationMs = num(row.durationMs)
    const resultCode = str(row.resultCode) ?? (typeof row.resultCode === 'number' ? String(row.resultCode) : undefined)
    const fields: Array<[keyof ConversationSpan, string | undefined]> = [
      ['toolName', str(row.toolName)],
      ['toolType', str(row.toolType)],
      ['toolCallId', str(row.toolCallId)],
      ['agentName', str(row.agentName)],
      ['requestModel', str(row.requestModel)],
      ['channel', str(row.channel)],
      ['errorType', str(row.errorType)],
      ['resultCode', resultCode],
      ['operationId', str(row.operationId)],
      ['spanId', str(row.spanId)],
      ['parentSpanId', str(row.parentSpanId)],
    ]
    const span: ConversationSpan = {
      timestamp,
      spanName: spanName as AgentSpanName,
      succeeded,
      itemCount: itemCount !== undefined && itemCount >= 1 ? itemCount : 1,
      ...(durationMs !== undefined ? { durationMs } : {}),
    }
    for (const [key, value] of fields) if (value) Object.assign(span, { [key]: value })
    spans.push(span)
  }
  return spans.sort((a, b) => a.timestamp - b.timestamp)
}

function normalizeName(value: string | undefined): string {
  return (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

function stepKeys(step: DebugStep): string[] {
  const keys = [normalizeName(step.name)]
  if (step.identifier) {
    keys.push(normalizeName(step.identifier))
    keys.push(normalizeName(step.identifier.replace(/^P:/i, '').split('.').pop()))
  }
  return [...new Set(keys.filter((key) => key.length >= 3))]
}

function findStep(span: ConversationSpan, candidates: DebugStep[], used: Set<string>): DebugStep | undefined {
  const tool = normalizeName(span.toolName)
  if (tool.length < 3) return undefined
  const tail = normalizeName(span.toolName?.split(/[:/]/).pop())
  // An empty or one-letter tail (a name ending in ':' or '/') would match any step.
  const useTail = tail.length >= 3
  return candidates.find((step) => {
    if (used.has(step.id)) return false
    return stepKeys(step).some(
      (key) => key === tool || tool.includes(key) || (useTail && (key === tail || key.includes(tail))),
    )
  })
}

export function correlateTelemetry(spans: ConversationSpan[], turns: DebugTurn[]): TelemetryTrace[] {
  const byOperation = new Map<string, ConversationSpan[]>()
  for (const span of spans) {
    const key = span.operationId ?? `span-${span.timestamp}`
    const list = byOperation.get(key)
    if (list) list.push(span)
    else byOperation.set(key, [span])
  }

  const turnStarts = turns
    .filter((turn) => turn.startedAt !== undefined)
    .map((turn) => ({ index: turn.index, startedAt: turn.startedAt as number }))
    .sort((a, b) => a.startedAt - b.startedAt)
  const usedSteps = new Set<string>()

  const traces: TelemetryTrace[] = []
  for (const [operationId, list] of byOperation) {
    const startedAt = Math.min(...list.map((span) => span.timestamp))
    const turn = [...turnStarts].reverse().find((candidate) => candidate.startedAt <= startedAt + TURN_MATCH_TOLERANCE_MS)
    const steps = turn ? flattenSteps(turns.find((item) => item.index === turn.index)?.steps ?? []) : []
    const tools: CorrelatedToolSpan[] = list
      .filter((span) => span.spanName === 'ExecuteTool')
      .map((span) => {
        const step = findStep(span, steps, usedSteps)
        if (!step) return { ...span }
        usedSteps.add(step.id)
        return { ...span, matchedStepId: step.id, matchedStepName: step.name }
      })
    traces.push({
      operationId,
      startedAt,
      ...(turn ? { turnIndex: turn.index } : {}),
      invokeAgent: list.find((span) => span.spanName === 'InvokeAgent'),
      tools,
      outputs: list.filter((span) => span.spanName === 'OutputMessages'),
    })
  }
  return traces.sort((a, b) => a.startedAt - b.startedAt)
}

/** Query window for a conversation: its recorded span, padded and capped. */
export function conversationSpanWindow(
  startedAt: number | undefined,
  endedAt: number | undefined,
  now = Date.now(),
): { from: string; to: string } | null {
  if (startedAt === undefined) return null
  const pad = 60 * 60 * 1000
  const maxSpan = 31 * 24 * 60 * 60 * 1000
  const from = startedAt - pad
  const to = Math.min(now, Math.max(endedAt ?? startedAt, startedAt) + pad, from + maxSpan)
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
  return { from: iso(from), to: iso(Math.max(to, from + 1000)) }
}
