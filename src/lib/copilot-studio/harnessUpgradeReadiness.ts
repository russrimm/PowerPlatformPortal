/**
 * An estimate of how an agent maps onto the Microsoft Copilot harness upgrade, from data the portal can
 * read. The real report comes from Copilot Studio after the upgrade, so every result here is an estimate
 * and says so.
 *
 * The mapping follows the limitations documented as of 2026-11-24:
 * - https://learn.microsoft.com/en-us/microsoft-copilot-studio/upgrade-to-microsoft-copilot-from-standard-harness
 * - https://learn.microsoft.com/en-us/microsoft-copilot-studio/guidance/migrate-harness
 *
 * This module is pure and client-safe. `harnessUpgradeSources.ts` produces the summary it reads.
 */
import { UPGRADE_LEARN_LINKS, type UpgradeLearnLink } from './harnessUpgrade'

/** What the server read from an agent's components. It holds counts and names, never definitions. */
export interface UpgradeSourceSummary {
  /** Components the read returned for this agent. */
  componentsRead: number
  /** The read stopped at its limit, so every count is a lower bound. */
  truncated: boolean
  /** Components whose definition could not be parsed; they may be missing from the counts. */
  unparsedComponents: number
  instructions: { present: boolean }
  suggestedPrompts: number
  tools: { total: number; connector: number; flow: number; mcp: number; prompt: number; other: number }
  customTopics: { count: number; names: string[] }
  knowledge: { total: number; azureAiSearch: number; fileAttachments: number; names: string[] }
  powerFx: { topics: number; names: string[] }
  childAgents: { count: number; names: string[] }
  adaptiveCards: { topics: number; names: string[] }
}

export interface UpgradeAssessmentAgent {
  /** Inventory capability count: distinct Power Platform connectors the agent uses. */
  distinctConnectors?: number | null
}

/** Response of GET .../agents/[botId]/upgrade-readiness. */
export interface UpgradeReadinessPayload {
  summary: UpgradeSourceSummary
  readAt: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isNameList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((name) => typeof name === 'string')
}

/** Reject a malformed body so a bad answer is a failure, never an empty estimate. */
export function isUpgradeReadinessPayload(value: unknown): value is UpgradeReadinessPayload {
  if (!isRecord(value) || typeof value.readAt !== 'string' || !isRecord(value.summary)) return false
  const s = value.summary
  const tools = s.tools
  const topics = s.customTopics
  const knowledge = s.knowledge
  const powerFx = s.powerFx
  const children = s.childAgents
  const cards = s.adaptiveCards
  return (
    isCount(s.componentsRead) &&
    typeof s.truncated === 'boolean' &&
    isCount(s.unparsedComponents) &&
    isRecord(s.instructions) && typeof s.instructions.present === 'boolean' &&
    isCount(s.suggestedPrompts) &&
    isRecord(tools) && [tools.total, tools.connector, tools.flow, tools.mcp, tools.prompt, tools.other].every(isCount) &&
    isRecord(topics) && isCount(topics.count) && isNameList(topics.names) &&
    isRecord(knowledge) && isCount(knowledge.total) && isCount(knowledge.azureAiSearch) &&
    isCount(knowledge.fileAttachments) && isNameList(knowledge.names) &&
    isRecord(powerFx) && isCount(powerFx.topics) && isNameList(powerFx.names) &&
    isRecord(children) && isCount(children.count) && isNameList(children.names) &&
    isRecord(cards) && isCount(cards.topics) && isNameList(cards.names)
  )
}

export type ReadinessBucket = 'carries-over' | 'needs-attention' | 'not-migrated'

export const READINESS_BUCKET_LABELS: Record<ReadinessBucket, string> = {
  'carries-over': 'Carries over',
  'needs-attention': 'Needs attention after the upgrade',
  'not-migrated': 'Not migrated',
}

export interface ReadinessItem {
  id: string
  bucket: ReadinessBucket
  title: string
  /** Plain-language guidance. */
  detail: string
  /** Where the portal got the data, so an estimate is never mistaken for a measurement. */
  evidence: 'components' | 'inventory'
  /** Names of the affected components, capped. They are agent-authored text. */
  names?: string[]
  /** Microsoft documents no replacement, so this can block the decision to upgrade. */
  blocking?: boolean
  links?: UpgradeLearnLink[]
}

export interface ReadinessAssessment {
  /** `components` read the agent's definition; `inventory-only` had only inventory counts. */
  basis: 'components' | 'inventory-only'
  items: ReadinessItem[]
  /** Areas that were read and had nothing in them. */
  notDetected: string[]
  /** Areas the portal could not read, so nothing is claimed about them. */
  unread: string[]
  /** Reasons the estimate may be incomplete. */
  caveats: string[]
  counts: Record<ReadinessBucket, number>
}

export const READINESS_ESTIMATE_NOTICE =
  'This is an estimate from data the portal can see. Copilot Studio produces the real report after the upgrade.'

/** Items from the migration guidance that no portal data can reveal. */
export const MANUAL_REVIEW_ITEMS: readonly { id: string; title: string; detail: string }[] = [
  {
    id: 'message-interception',
    title: 'Message interception',
    detail:
      'System topics and triggers that intercept user messages or agent responses, such as On message received and On AI response generated, currently have no replacement.',
  },
  {
    id: 'grounded-only',
    title: 'Grounded-only answers',
    detail:
      'The toggle that limits answers to grounded knowledge is not offered on the Microsoft Copilot harness, by design. The agent decides when to generate content.',
  },
  {
    id: 'context-variables',
    title: 'System and environment variables',
    detail:
      'The Microsoft Copilot harness has no system variables. Instruct the agent to call a tool that fetches context such as department, role, or channel.',
  },
  {
    id: 'platform',
    title: 'Authentication, channels, and deployment',
    detail:
      'Verify authentication and access to tools and data, confirm that the channels you publish to are supported, and plan how the rebuilt agent moves through development, test, and production.',
  },
]

const NAME_LIMIT = 10

function plural(count: number, noun: string, pluralNoun = `${noun}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? noun : pluralNoun}`
}

function cap(names: readonly string[]): string[] | undefined {
  const unique = [...new Set(names.map((name) => name.trim()).filter(Boolean))]
  if (unique.length === 0) return undefined
  return unique.length > NAME_LIMIT ? [...unique.slice(0, NAME_LIMIT), `and ${unique.length - NAME_LIMIT} more`] : unique
}

function toolBreakdown(tools: UpgradeSourceSummary['tools']): string {
  const parts: string[] = []
  if (tools.connector > 0) parts.push(`${tools.connector} connector`)
  if (tools.flow > 0) parts.push(`${tools.flow} flow`)
  if (tools.mcp > 0) parts.push(`${tools.mcp} MCP or external agent`)
  if (tools.prompt > 0) parts.push(`${tools.prompt} prompt`)
  if (tools.other > 0) parts.push(`${tools.other} other`)
  return parts.length > 0 ? ` (${parts.join(', ')})` : ''
}

const ESTIMATE_CAVEAT = READINESS_ESTIMATE_NOTICE

function tally(items: readonly ReadinessItem[]): Record<ReadinessBucket, number> {
  const counts: Record<ReadinessBucket, number> = { 'carries-over': 0, 'needs-attention': 0, 'not-migrated': 0 }
  for (const item of items) counts[item.bucket] += 1
  return counts
}

const AREAS = [
  'Instructions',
  'Suggested prompts',
  'Tools',
  'Custom topics',
  'Knowledge sources',
  'Power Fx expressions',
  'Child agents',
  'Adaptive Cards',
] as const

/**
 * Map an agent onto the documented upgrade. A null summary means the components could not be read: the
 * result then claims nothing about them and lists them as unread instead of assuming they are empty.
 */
export function assessUpgradeReadiness(
  summary: UpgradeSourceSummary | null,
  agent: UpgradeAssessmentAgent = {},
): ReadinessAssessment {
  if (!summary || summary.componentsRead === 0) {
    const noComponents = summary !== null
    const items: ReadinessItem[] = []
    const connectors = typeof agent.distinctConnectors === 'number' ? agent.distinctConnectors : 0
    if (connectors > 0) {
      items.push({
        id: 'tools',
        bucket: 'carries-over',
        title: `Tools: ${plural(connectors, 'distinct connector')} reported`,
        detail:
          'Tools carry over to the copy. The inventory reports the connector count only, so confirm each connection, authentication, and input in the new agent.',
        evidence: 'inventory',
      })
    }
    return {
      basis: 'inventory-only',
      items,
      notDetected: [],
      unread: AREAS.filter((area) => area !== 'Tools' || connectors === 0),
      caveats: [
        noComponents
          ? 'Dataverse returned no components for this agent. That can mean your account cannot read them, so the portal claims nothing about them.'
          : 'The agent\u2019s components could not be read, so the portal claims nothing about them.',
        'Learn lists knowledge sources, Power Fx expressions, and child agents as not migrated: check whether the original uses them.',
        ESTIMATE_CAVEAT,
      ],
      counts: tally(items),
    }
  }

  const items: ReadinessItem[] = []
  const notDetected: string[] = []

  if (summary.instructions.present) {
    items.push({
      id: 'instructions',
      bucket: 'carries-over',
      title: 'Instructions',
      detail:
        'Carry over to the copy. Review them afterward: on the Microsoft Copilot harness you describe the outcome and the agent decides how to reach it, so step-by-step scripts often need rewriting.',
      evidence: 'components',
    })
  } else {
    items.push({
      id: 'instructions',
      bucket: 'needs-attention',
      title: 'No instructions found',
      detail:
        'The Microsoft Copilot harness relies on agent-level instructions to drive the conversation. Add instructions to the copy.',
      evidence: 'components',
    })
  }

  if (summary.suggestedPrompts > 0) {
    items.push({
      id: 'suggested-prompts',
      bucket: 'carries-over',
      title: plural(summary.suggestedPrompts, 'suggested prompt'),
      detail: 'Carry over to the copy.',
      evidence: 'components',
    })
  } else {
    notDetected.push('Suggested prompts')
  }

  if (summary.tools.total > 0) {
    items.push({
      id: 'tools',
      bucket: 'carries-over',
      title: `${plural(summary.tools.total, 'tool')}${toolBreakdown(summary.tools)}`,
      detail:
        'Carry over to the copy. Confirm each connection, authentication, and input still works in the new agent before you rely on it.',
      evidence: 'components',
    })
  } else {
    notDetected.push('Tools')
  }

  if (summary.customTopics.count > 0) {
    items.push({
      id: 'custom-topics',
      bucket: 'needs-attention',
      title: plural(summary.customTopics.count, 'custom topic'),
      detail:
        'Topics are not carried over one for one. Copilot Studio can rebuild them as skills or workflows: use a skill for a reusable procedure, a tool for a single action or lookup, and split a topic that does several jobs. Start from what the agent must accomplish rather than from each topic.',
      evidence: 'components',
      names: cap(summary.customTopics.names),
      links: [UPGRADE_LEARN_LINKS.migrate, UPGRADE_LEARN_LINKS.skills, UPGRADE_LEARN_LINKS.workflows],
    })
  } else {
    notDetected.push('Custom topics')
  }

  if (summary.knowledge.total > 0 || summary.knowledge.fileAttachments > 0) {
    const files =
      summary.knowledge.fileAttachments > 0
        ? ` The agent also stores ${plural(summary.knowledge.fileAttachments, 'file attachment')}; if they ground answers, add them again too.`
        : ''
    items.push({
      id: 'knowledge',
      bucket: 'not-migrated',
      title:
        summary.knowledge.total > 0
          ? plural(summary.knowledge.total, 'knowledge source')
          : plural(summary.knowledge.fileAttachments, 'file attachment'),
      detail: `The upgrade does not migrate knowledge sources. Add them to the new agent after the upgrade.${files}`,
      evidence: 'components',
      names: cap(summary.knowledge.names),
    })
  } else {
    notDetected.push('Knowledge sources')
  }

  if (summary.knowledge.azureAiSearch > 0) {
    items.push({
      id: 'azure-ai-search',
      bucket: 'not-migrated',
      title: `Azure AI Search grounding (${summary.knowledge.azureAiSearch.toLocaleString('en-US')} detected)`,
      detail:
        'The Microsoft Copilot harness does not support Azure AI Search as a knowledge source, so its grounding is not carried over. Reconfigure the new agent to connect to Foundry IQ as a tool, or add a connector as a tool and select a search action from the Azure AI Search connector.',
      evidence: 'components',
      links: [UPGRADE_LEARN_LINKS.foundryIq, UPGRADE_LEARN_LINKS.addTools, UPGRADE_LEARN_LINKS.azureAiSearchConnector],
    })
  }

  if (summary.powerFx.topics > 0) {
    items.push({
      id: 'power-fx',
      bucket: 'not-migrated',
      title: `Power Fx expressions in ${plural(summary.powerFx.topics, 'custom topic')}`,
      detail:
        'The upgrade does not migrate Power Fx expressions. Move deterministic logic into code the agent runs in its sandbox, helper code in a tool or skill, or a workflow.',
      evidence: 'components',
      names: cap(summary.powerFx.names),
      links: [UPGRADE_LEARN_LINKS.migrate],
    })
  } else {
    notDetected.push('Power Fx expressions')
  }

  if (summary.childAgents.count > 0) {
    items.push({
      id: 'child-agents',
      bucket: 'not-migrated',
      title: plural(summary.childAgents.count, 'child or connected agent'),
      detail:
        'The upgrade does not migrate child agents. Review how the agents relate to each other and redesign that relationship for the new agent.',
      evidence: 'components',
      names: cap(summary.childAgents.names),
    })
  } else {
    notDetected.push('Child agents')
  }

  if (summary.adaptiveCards.topics > 0) {
    items.push({
      id: 'adaptive-cards',
      bucket: 'not-migrated',
      title: `Adaptive Cards in ${plural(summary.adaptiveCards.topics, 'custom topic')}`,
      detail:
        'The Microsoft Copilot harness has no replacement today for displaying Adaptive Cards or collecting input with them. If the agent depends on them, consider a workaround or keep it on the standard harness.',
      evidence: 'components',
      blocking: true,
      names: cap(summary.adaptiveCards.names),
      links: [UPGRADE_LEARN_LINKS.migrate],
    })
  } else {
    notDetected.push('Adaptive Cards')
  }

  const caveats: string[] = []
  if (summary.truncated) {
    caveats.push(
      `The portal stopped reading at ${plural(summary.componentsRead, 'component')}, so the counts above can be lower than the real numbers.`,
    )
  }
  if (summary.unparsedComponents > 0) {
    caveats.push(
      `${plural(summary.unparsedComponents, 'component')} could not be parsed and may be missing from the counts.`,
    )
  }
  caveats.push(ESTIMATE_CAVEAT)

  return { basis: 'components', items, notDetected, unread: [], caveats, counts: tally(items) }
}
