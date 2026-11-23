import 'server-only'
import type { AgentProfile, KnowledgeSource, ToolComponent } from './types'

interface BotComponentLike {
  componenttype?: number | null
  name?: string | null
  data?: string | null
  content?: string | null
  description?: string | null
}

interface Input {
  displayName?: string | null
  template?: string | null
  orchestration?: string | null
  configuration?: string | null
  authenticationMode?: string | null
  components: BotComponentLike[]
}

const MODEL_LABELS: Record<string, string> = {
  sonnet46: 'Claude Sonnet 4.6',
  sonnet45: 'Claude Sonnet 4.5',
  sonnet4: 'Claude Sonnet 4',
  sonnet37: 'Claude Sonnet 3.7',
  haiku45: 'Claude Haiku 4.5',
  haiku4: 'Claude Haiku 4',
  opus41: 'Claude Opus 4.1',
  opus4: 'Claude Opus 4',
  gpt4o: 'GPT-4o',
  gpt4omini: 'GPT-4o mini',
  gpt41: 'GPT-4.1',
  gpt41mini: 'GPT-4.1 mini',
  gpt5: 'GPT-5',
}

function friendlyModel(series?: string): string | undefined {
  if (!series) return undefined
  return MODEL_LABELS[series.toLowerCase()] ?? series
}

function isModernAgent(template?: string | null, orchestration?: string | null): boolean {
  if (template && template.toLowerCase().includes('cliagent')) return true
  if (orchestration && orchestration.toLowerCase() === 'generative') return true
  return false
}

// Line-based extraction of top-level scalar fields from the YAML-ish content
// of a Custom GPT component (type 15). We only need instructions, model, and
// enableMemory — a full YAML parse would be overkill and adds a dependency.
function extractGptFields(raw: string): {
  instructions: string
  modelSeries?: string
  enableMemory: boolean
} {
  let instructions = ''
  let modelSeries: string | undefined
  let enableMemory = false

  // instructions may span multiple lines under `instructions:` or
  // `instructions:\n  segments:\n    - value: |`. Try both.
  const segmentsMatch = raw.match(/instructions:\s*\n\s*segments:\s*\n([\s\S]*?)(?:\n[a-zA-Z][a-zA-Z]*:|$)/)
  if (segmentsMatch) {
    const segmentsBlock = segmentsMatch[1]
    const values = [...segmentsBlock.matchAll(/-\s+value:\s*['"|>]?\s*\n?([\s\S]*?)(?=\n\s*-\s+value:|\n[a-zA-Z][a-zA-Z]*:|$)/g)]
    instructions = values
      .map((v) => v[1].replace(/^\s{4,}/gm, '').trim())
      .filter(Boolean)
      .join('\n\n')
  }
  if (!instructions) {
    const blockMatch = raw.match(/^instructions:\s*(?:\|-?|>-?)?\s*\n([\s\S]*?)(?=\n[a-zA-Z][a-zA-Z]*:|Z)/m)
    if (blockMatch) {
      instructions = blockMatch[1].replace(/^\s{2,}/gm, '').trim()
    }
  }
  if (!instructions) {
    const inline = raw.match(/^instructions:\s*['"](.+?)['"]$/m)
    if (inline) instructions = inline[1]
  }

  const modelMatch = raw.match(/^\s*model:\s*(?:\n\s+series:\s*['"]?([\w-]+)|['"]?([\w-]+))/m)
  if (modelMatch) modelSeries = modelMatch[1] ?? modelMatch[2]

  if (/enableMemory:\s*true/i.test(raw)) enableMemory = true

  return { instructions, modelSeries, enableMemory }
}

function extractKnowledgeSource(comp: BotComponentLike): KnowledgeSource | null {
  const raw = comp.data ?? comp.content ?? ''
  const displayName = comp.name ?? 'Knowledge source'

  const kindMatch = raw.match(/source:\s*\n\s+kind:\s*['"]?([\w-]+)/i) || raw.match(/^kind:\s*['"]?([\w-]+)/im)
  const siteMatch = raw.match(/siteUrl:\s*['"]?([^\s'"]+)/i)

  return {
    displayName,
    sourceKind: kindMatch?.[1],
    sourceSite: siteMatch?.[1] ? decodeURIComponent(siteMatch[1]) : undefined,
  }
}

export function parseBotDefinition(input: Input): AgentProfile {
  const knowledgeSources: KnowledgeSource[] = []
  const toolComponents: ToolComponent[] = []
  let instructions = ''
  let modelSeries: string | undefined
  let enableMemory = false

  for (const comp of input.components) {
    switch (comp.componenttype) {
      case 15: {
        const raw = comp.data ?? comp.content ?? ''
        if (raw) {
          const fields = extractGptFields(raw)
          if (fields.instructions) instructions = fields.instructions
          if (fields.modelSeries) modelSeries = fields.modelSeries
          if (fields.enableMemory) enableMemory = true
        }
        break
      }
      case 16: {
        const ks = extractKnowledgeSource(comp)
        if (ks) knowledgeSources.push(ks)
        break
      }
      case 1:
      case 13:
      case 17: {
        toolComponents.push({
          kind: comp.componenttype === 17 ? 'externalTrigger' : 'skill',
          displayName: comp.name ?? 'Tool',
        })
        break
      }
    }
  }

  return {
    displayName: input.displayName ?? 'Unknown agent',
    template: input.template ?? undefined,
    modelSeries,
    modelLabel: friendlyModel(modelSeries),
    authenticationMode: input.authenticationMode ?? undefined,
    instructions,
    knowledgeSources,
    toolComponents,
    enableMemory,
    isModern: isModernAgent(input.template, input.orchestration),
  }
}
