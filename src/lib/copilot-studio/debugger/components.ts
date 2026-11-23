// Resolves raw step identifiers (task dialog schema names) to friendly names
// and step kinds using the agent's bot components. Pure and framework-free.

import type { DebugStepKind } from './types'

export interface DebugComponentRow {
  schemaname?: string | null
  name?: string | null
  componenttype?: number | null
  data?: string | null
}

export interface DebugComponentInfo {
  name: string
  kind?: DebugStepKind
}

export type DebugComponentMap = Map<string, DebugComponentInfo>

/** Bot component type for a knowledge source, per the `botcomponent` table. */
const KNOWLEDGE_SOURCE_COMPONENT_TYPE = 16

const SYSTEM_TOPIC_NAMES = [
  'conversationstart',
  'greeting',
  'goodbye',
  'thankyou',
  'startover',
  'resetconversation',
  'endofconversation',
  'escalate',
  'fallback',
  'onerror',
  'signin',
  'multipletopicsmatched',
  'conversationalboosting',
]

/** Platform tools that appear as `P:<name>` identifiers in plan events. */
const PLATFORM_TOOLS: Record<string, DebugComponentInfo> = {
  'p:universalsearchtool': { name: 'Knowledge search', kind: 'knowledge' },
}

function actionKindFromYaml(data: string): DebugStepKind | undefined {
  const match = data.match(/kind:\s*Invoke(\w*?)TaskAction/i)
  if (!match) {
    if (/^\s*kind:\s*AdaptiveDialog/im.test(data)) return 'topic'
    return undefined
  }
  const word = match[1].toLowerCase()
  if (word.includes('agent')) return 'connectedAgent'
  if (word.includes('mcp')) return 'mcp'
  if (word.includes('flow')) return 'flow'
  if (word.includes('connector')) return 'connector'
  if (word.includes('prompt') || word.includes('aiplugin')) return 'prompt'
  if (word.includes('code')) return 'code'
  return 'tool'
}

export function buildComponentMap(rows: DebugComponentRow[]): DebugComponentMap {
  const map: DebugComponentMap = new Map()
  for (const row of rows) {
    const schema = row.schemaname?.trim()
    if (!schema) continue
    const name = row.name?.trim() || schema
    let kind: DebugStepKind | undefined
    if (row.componenttype === KNOWLEDGE_SOURCE_COMPONENT_TYPE) kind = 'knowledge'
    else if (typeof row.data === 'string' && row.data) kind = actionKindFromYaml(row.data)
    if (kind === 'topic' && isSystemTopicIdentifier(schema)) kind = 'systemTopic'
    map.set(schema.toLowerCase(), { name, kind })
  }
  return map
}

export function isSystemTopicIdentifier(identifier: string): boolean {
  const lower = identifier.toLowerCase()
  const lastSegment = lower.split('.').pop() ?? lower
  return SYSTEM_TOPIC_NAMES.includes(lastSegment) || SYSTEM_TOPIC_NAMES.includes(lower)
}

export function lookupComponent(
  identifier: string | undefined,
  components: DebugComponentMap,
): DebugComponentInfo | undefined {
  if (!identifier) return undefined
  const lower = identifier.toLowerCase()
  return components.get(lower)
    ?? PLATFORM_TOOLS[lower]
    ?? (lower.startsWith('p:') ? components.get(lower.slice(2)) : undefined)
}

/**
 * Classifies a step from the plan event's type hint and identifier. Payload
 * shapes are undocumented, so this is a best-effort heuristic; anything that
 * matches nothing is reported as `unknown` rather than guessed.
 */
export function classifyStepKind(
  typeHint: string | undefined,
  identifier: string | undefined,
  component: DebugComponentInfo | undefined,
): DebugStepKind {
  if (component?.kind) return component.kind
  const hint = (typeHint ?? '').toLowerCase()
  const id = (identifier ?? '').toLowerCase()
  const both = `${hint} ${id}`

  if (/universalsearch|knowledge|search/.test(both)) return 'knowledge'
  if (/\bmcp|mcpserver/.test(both)) return 'mcp'
  if (/connected.?agent|child.?agent|external.?agent/.test(both) || hint === 'agent') return 'connectedAgent'
  if (/python|codeinterpreter|\bcode\b/.test(both)) return 'code'
  if (/prompt/.test(both)) return 'prompt'
  if (/flow/.test(both)) return 'flow'
  if (/connector/.test(both)) return 'connector'
  if (/reason/.test(both)) return 'reasoner'
  if (/systemtopic/.test(hint) || (id && /\.topic\./.test(id) && isSystemTopicIdentifier(id))) return 'systemTopic'
  if (/topic/.test(both)) return 'topic'
  if (/action|tool/.test(both)) return 'tool'
  return 'unknown'
}

export function friendlyStepName(
  identifier: string | undefined,
  component: DebugComponentInfo | undefined,
  fallback: string,
): string {
  if (component?.name) return component.name
  if (!identifier) return fallback
  const withoutPrefix = identifier.replace(/^P:/i, '')
  const lastSegment = withoutPrefix.split('.').pop()
  return lastSegment || withoutPrefix || fallback
}
