/**
 * Copilot Studio YAML Builder
 *
 * Generates Copilot Studio agent YAML files following the schema and templates from
 * https://github.com/microsoft/skills-for-copilot-studio
 *
 * Template structure mirrors:
 *   templates/agents/agent.mcs.yml
 *   templates/topics/greeting.topic.mcs.yml
 *   templates/topics/fallback.topic.mcs.yml
 *   templates/topics/question-topic.topic.mcs.yml
 */

import { stringify } from 'yaml'

// ─── Types ─────────────────────────────────────────────────────────────────

export type ModelHint = 'GPT55Chat' | 'GPT5Chat' | 'GPT4Chat' | 'GPT4OChatNew' | 'GPT4MiniChat'

export interface ConversationStarter {
  title: string
  text: string
}

export interface AgentConfig {
  /** Internal schema name – letters, digits, underscores only */
  name: string
  displayName: string
  description?: string
  /** System instructions / persona for the agent */
  instructions: string
  language: string
  conversationStarters: ConversationStarter[]
  aiModel: ModelHint
  enableGenerativeAnswers: boolean
}

export interface TopicConfig {
  /** Human-readable display name */
  displayName: string
  /** Trigger phrases (5–10 recommended) */
  triggerPhrases: string[]
  /** Simple text response(s) */
  responses: string[]
}

export interface AgentYamlPackage {
  /** agent.mcs.yml content */
  agentYaml: string
  /** topic name → YAML content */
  topicYamls: Record<string, string>
  /** greeting.topic.mcs.yml content */
  greetingYaml: string
  /** fallback.topic.mcs.yml content */
  fallbackYaml: string
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function shortId(): string {
  return crypto.randomUUID().slice(0, 8).toUpperCase()
}

/**
 * Convert a display name to a safe schema name:
 * letters, digits, underscores only, max 100 chars.
 */
export function toSchemaName(displayName: string): string {
  return displayName
    .replace(/[^a-zA-Z0-9 _]/g, '')
    .replace(/\s+/g, '_')
    .replace(/^_+/, '')
    .substring(0, 100)
    || 'agent'
}

// ─── Agent YAML (agent.mcs.yml) ─────────────────────────────────────────────

function agentDefinition(cfg: AgentConfig) {
  return {
    kind: 'GptComponentMetadata',
    instructions: cfg.instructions,
    conversationStarters: cfg.conversationStarters,
    aISettings: { model: { modelNameHint: cfg.aiModel } },
  }
}

/** Editor headers are compiled into row fields by the Copilot Studio extension. */
export function buildAgentYaml(cfg: AgentConfig): string {
  return stringify({
    'mcs.metadata': { componentName: cfg.name },
    displayName: cfg.displayName,
    description: cfg.description ?? '',
    ...agentDefinition(cfg),
  })
}

/** Dataverse's data column takes the definition, not the editor file envelope. */
export function buildAgentComponentYaml(cfg: AgentConfig): string {
  return stringify(agentDefinition(cfg))
}

export function defaultGptSchemaName(botSchemaName: string): string {
  return `${botSchemaName}.gpt.default`
}

// ─── Greeting Topic ──────────────────────────────────────────────────────────

export function buildGreetingTopicYaml(displayName: string): string {
  const msgId = shortId()
  return [
    `# Name: Greeting`,
    `# Template: Conversation start greeting topic`,
    `# Based on: https://github.com/microsoft/skills-for-copilot-studio/blob/main/templates/topics/greeting.topic.mcs.yml`,
    `kind: AdaptiveDialog`,
    `beginDialog:`,
    `  kind: OnConversationStart`,
    `  id: main`,
    `  actions:`,
    `    - kind: SendActivity`,
    `      id: sendMessage_${msgId}`,
    `      activity:`,
    `        text:`,
    `          - Hello! I'm {System.Bot.Name}. How can I help you today?`,
    `          - ${JSON.stringify(`Hi there! Welcome to ${displayName}! What can I assist you with?`)}`,
    `          - Greetings! I'm here to help. What would you like to know?`,
  ].join('\n')
}

// ─── Fallback Topic ──────────────────────────────────────────────────────────

export function buildFallbackTopicYaml(): string {
  const cg1 = shortId()
  const ci1 = shortId()
  const sm1 = shortId()
  const sm2 = shortId()

  return [
    `# Name: Fallback`,
    `# Template: Unknown intent fallback with support guidance`,
    `# Based on: https://github.com/microsoft/skills-for-copilot-studio/blob/main/templates/topics/fallback.topic.mcs.yml`,
    `kind: AdaptiveDialog`,
    `beginDialog:`,
    `  kind: OnUnknownIntent`,
    `  id: main`,
    `  priority: -1`,
    `  actions:`,
    `    - kind: ConditionGroup`,
    `      id: conditionGroup_${cg1}`,
    `      conditions:`,
    `        - id: conditionItem_${ci1}`,
    `          condition: =System.FallbackCount < 3`,
    `          actions:`,
    `            - kind: SendActivity`,
    `              id: sendMessage_${sm1}`,
    `              activity:`,
    `                text:`,
    `                  - I'm not sure I understand. Could you rephrase that?`,
    `                  - I didn't quite get that. Can you try asking in a different way?`,
    `      elseActions:`,
    `        - kind: SendActivity`,
    `          id: sendMessage_${sm2}`,
    `          activity:`,
    `            text:`,
    `              - I'm having trouble understanding your request. Please contact your support team for help.`,
  ].join('\n')
}

// ─── Custom Q&A Topic ────────────────────────────────────────────────────────

export function buildQuestionTopicYaml(topic: TopicConfig): string {
  const msgId1 = shortId()
  const phrases = topic.triggerPhrases.map((p) => `      - ${JSON.stringify(p)}`).join('\n')
  const responses = topic.responses.map((r) => `          - ${JSON.stringify(r)}`).join('\n')

  return [
    `# Name: ${JSON.stringify(topic.displayName)}`,
    `# Template: Custom intent topic`,
    `# Based on: https://github.com/microsoft/skills-for-copilot-studio/blob/main/templates/topics/question-topic.topic.mcs.yml`,
    `kind: AdaptiveDialog`,
    `beginDialog:`,
    `  kind: OnRecognizedIntent`,
    `  id: main`,
    `  intent:`,
    `    displayName: ${JSON.stringify(topic.displayName)}`,
    `    triggerQueries:`,
    phrases,
    `  actions:`,
    `    - kind: SendActivity`,
    `      id: sendMessage_${msgId1}`,
    `      activity:`,
    `        text:`,
    responses || `          - ${topic.responses[0] ?? 'I can help you with that!'}`,
  ].join('\n')
}

// ─── Package Builder ─────────────────────────────────────────────────────────

export function buildAgentPackage(
  agent: AgentConfig,
  topics: TopicConfig[],
): AgentYamlPackage {
  const topicYamls: Record<string, string> = {}
  for (const t of topics) {
    const key = toSchemaName(t.displayName) + '.topic.mcs.yml'
    topicYamls[key] = buildQuestionTopicYaml(t)
  }

  return {
    agentYaml: buildAgentYaml(agent),
    topicYamls,
    greetingYaml: buildGreetingTopicYaml(agent.displayName),
    fallbackYaml: buildFallbackTopicYaml(),
  }
}

// ─── Configuration JSON (for Dataverse bot entity) ───────────────────────────

/**
 * Build the `configuration` JSON blob that goes in the Dataverse `bots` entity.
 * This represents the agent's runtime config (not YAML topics).
 */
export function buildBotConfigurationJson(cfg: AgentConfig): string {
  const config = {
    $kind: 'BotConfiguration',
    settings: {
      GenerativeActionsEnabled: cfg.enableGenerativeAnswers,
    },
    gPTSettings: {
      $kind: 'GPTSettings',
      defaultSchemaName: defaultGptSchemaName(cfg.name),
    },
    ...(cfg.enableGenerativeAnswers ? { recognizer: { $kind: 'GenerativeAIRecognizer' } } : {}),
  }
  return JSON.stringify(config)
}
