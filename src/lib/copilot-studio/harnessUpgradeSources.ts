/**
 * Reduce an agent's Dataverse components to the counts the upgrade readiness estimate needs.
 *
 * Read-only and framework-free. The result holds counts and component names only: instructions, topic
 * bodies, and knowledge URLs are inspected here and never returned. Detection is heuristic: it recognizes
 * the documented definition shapes and reports what it cannot parse rather than guessing.
 */
import { parse as parseYaml } from 'yaml'

import type { UpgradeSourceSummary } from './harnessUpgradeReadiness'

export interface UpgradeSourceComponent {
  componenttype?: number | null
  name?: string | null
  schemaname?: string | null
  data?: string | null
  content?: string | null
}

// botcomponent.componenttype values (see botParsers.ts for the full set).
const TYPE_SKILL = 1
const TYPE_TOPIC = 0
const TYPE_TOPIC_V2 = 9
const TYPE_SKILL_V2 = 13
const TYPE_FILE_ATTACHMENT = 14
const TYPE_CUSTOM_GPT = 15
const TYPE_KNOWLEDGE_SOURCE = 16

const MAX_PARSE_CHARS = 1_000_000

const SYSTEM_TOPIC_NAMES = new Set(
  [
    'Conversation Start',
    'Conversational boosting',
    'End of Conversation',
    'Fallback',
    'Multiple Topics Matched',
    'On Error',
    'Reset Conversation',
    'Escalate',
    'Sign in',
    'Sign out',
    'Goodbye',
    'Greeting',
    'Start Over',
    'Thank you',
  ].map((name) => name.toLowerCase()),
)

// Trigger kinds that only system topics use.
const SYSTEM_TRIGGER_KINDS = new Set([
  'OnConversationStart',
  'OnError',
  'OnEscalate',
  'OnSignIn',
  'OnSelectIntent',
  'OnSystemRedirect',
  'OnUnknownIntent',
])

const AZURE_AI_SEARCH = /azure[\s_-]*ai[\s_-]*search|azureaisearch|azurecognitivesearch/i
// A value that starts with "=" is a Power Fx expression in Copilot Studio YAML.
const POWER_FX_VALUE = /^[ \t]*(?:-[ \t]+)*(?:[\w.@'"-]+:[ \t]+)?=[ \t]*[^\s=]/m

function definitionOf(component: UpgradeSourceComponent): string | null {
  const raw = component.data ?? component.content
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : null
}

function parseDefinition(source: string): Record<string, unknown> | null {
  if (source.length > MAX_PARSE_CHARS) return null
  try {
    const parsed: unknown = parseYaml(source, { merge: true })
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function topLevelKind(source: string): string | null {
  return /^\s*kind\s*:\s*(\w+)/m.exec(source)?.[1] ?? null
}

function triggerKind(source: string): string | null {
  return /^beginDialog\s*:[ \t]*\r?\n[ \t]+kind\s*:\s*(\w+)/m.exec(source)?.[1] ?? null
}

function displayName(component: UpgradeSourceComponent): string {
  return component.name?.trim() || component.schemaname?.trim() || 'Unnamed component'
}

function isSystemTopic(component: UpgradeSourceComponent, source: string): boolean {
  if (SYSTEM_TOPIC_NAMES.has(displayName(component).toLowerCase())) return true
  const segment = component.schemaname?.split('.').pop()?.trim().toLowerCase()
  if (segment && SYSTEM_TOPIC_NAMES.has(segment)) return true
  const trigger = triggerKind(source)
  return trigger !== null && SYSTEM_TRIGGER_KINDS.has(trigger)
}

function countStarters(parsed: Record<string, unknown> | null, source: string): number {
  const starters = parsed?.conversationStarters
  if (Array.isArray(starters)) {
    return starters.filter((starter) => {
      if (typeof starter === 'string') return starter.trim().length > 0
      if (starter && typeof starter === 'object') {
        const { title, text } = starter as { title?: unknown; text?: unknown }
        return [title, text].some((value) => typeof value === 'string' && value.trim().length > 0)
      }
      return false
    }).length
  }
  if (parsed) return 0
  const block = /^conversationStarters\s*:[ \t]*\r?\n((?:[ \t]+.*\r?\n?)*)/m.exec(source)?.[1] ?? ''
  return (block.match(/^[ \t]+-[ \t]+/gm) ?? []).length
}

function hasInstructions(parsed: Record<string, unknown> | null, source: string): boolean {
  const value = parsed?.instructions
  if (typeof value === 'string') return value.trim().length > 0
  if (parsed) return false
  return /^instructions\s*:[ \t]*(?:[|>][-+]?\d*[ \t]*)?\S/m.test(source)
}

function toolCategory(source: string): 'connector' | 'flow' | 'mcp' | 'prompt' | 'connectedAgent' | 'other' {
  const word = /Invoke(\w*?)TaskAction/i.exec(source)?.[1]?.toLowerCase() ?? ''
  if (word.includes('connectedagent')) return 'connectedAgent'
  if (word.includes('connector')) return 'connector'
  if (word.includes('flow')) return 'flow'
  if (word.includes('externalagent') || word.includes('mcp')) return 'mcp'
  if (word.includes('aibuilder') || word.includes('aiplugin') || word.includes('prompt')) return 'prompt'
  return 'other'
}

export function summarizeUpgradeSources(
  components: readonly UpgradeSourceComponent[],
  options: { truncated?: boolean } = {},
): UpgradeSourceSummary {
  const summary: UpgradeSourceSummary = {
    componentsRead: components.length,
    truncated: options.truncated === true,
    unparsedComponents: 0,
    instructions: { present: false },
    suggestedPrompts: 0,
    tools: { total: 0, connector: 0, flow: 0, mcp: 0, prompt: 0, other: 0 },
    customTopics: { count: 0, names: [] },
    knowledge: { total: 0, azureAiSearch: 0, fileAttachments: 0, names: [] },
    powerFx: { topics: 0, names: [] },
    childAgents: { count: 0, names: [] },
    adaptiveCards: { topics: 0, names: [] },
  }

  for (const component of components) {
    const type = component.componenttype
    const source = definitionOf(component)

    if (type === TYPE_FILE_ATTACHMENT) {
      summary.knowledge.fileAttachments += 1
      continue
    }
    if (!source) continue

    if (type === TYPE_CUSTOM_GPT) {
      const parsed = parseDefinition(source)
      if (!parsed) summary.unparsedComponents += 1
      if (hasInstructions(parsed, source)) summary.instructions.present = true
      summary.suggestedPrompts += countStarters(parsed, source)
      continue
    }

    if (type === TYPE_KNOWLEDGE_SOURCE) {
      summary.knowledge.total += 1
      summary.knowledge.names.push(displayName(component))
      if (AZURE_AI_SEARCH.test(source)) summary.knowledge.azureAiSearch += 1
      continue
    }

    const isTopicType = type === TYPE_TOPIC || type === TYPE_TOPIC_V2
    const isSkillType = type === TYPE_SKILL || type === TYPE_SKILL_V2
    if (!isTopicType && !isSkillType) continue

    const kind = topLevelKind(source)

    if (kind === 'AgentDialog') {
      summary.childAgents.count += 1
      summary.childAgents.names.push(displayName(component))
      continue
    }

    if (kind === 'TaskDialog' || isSkillType) {
      const category = toolCategory(source)
      if (category === 'connectedAgent') {
        summary.childAgents.count += 1
        summary.childAgents.names.push(displayName(component))
      } else {
        summary.tools.total += 1
        summary.tools[category] += 1
      }
      continue
    }

    if (kind !== 'AdaptiveDialog' && kind !== null) continue
    if (isSystemTopic(component, source)) continue

    const name = displayName(component)
    summary.customTopics.count += 1
    summary.customTopics.names.push(name)
    if (POWER_FX_VALUE.test(source)) {
      summary.powerFx.topics += 1
      summary.powerFx.names.push(name)
    }
    if (source.includes('AdaptiveCard')) {
      summary.adaptiveCards.topics += 1
      summary.adaptiveCards.names.push(name)
    }
  }

  return summary
}
