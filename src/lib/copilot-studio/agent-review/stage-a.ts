// Stage A: the deterministic half of the agent review. Walks a bot's components
// and emits ten anti-pattern verdicts. No AI, no Dataverse, no network calls.
//
// Ported from the Copilot Agent Kit agent-review-pipeline
// (src/analysis/StageAService.ts). See ./NOTICE.

import 'server-only'
import { PATTERN_CATEGORY, PATTERN_SEVERITY, PATTERN_THRESHOLDS } from './patterns'
import { calculatePatternScore } from './score'
import type {
  AgentReview,
  BotComponent,
  ChildAgentDetail,
  CloudFlowDetail,
  KnowledgeDetail,
  KnowledgeSourceType,
  MissingFields,
  ParsedBotData,
  ReviewPattern,
  SolutionZipBot,
  TestCaseDetail,
  ToolDetail,
  ToolType,
  TopicComponent,
} from './types'
import { extractAgentInstructions, extractVariables, parseComponentYaml } from './yaml'

const ComponentType = {
  Topic: '0',
  Skill: '1',
  BotEntity: '3',
  TopicV2: '9',
  BotEntityV2: '11',
  SkillV2: '13',
  CustomGPT: '15',
  KnowledgeSource: '16',
  TestCase: '19',
} as const

/** Built-in topics every agent ships with; not authored content, so not reviewed. */
const SYSTEM_TOPIC_NAMES = new Set([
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
])

const DEFAULT_TOPIC_NAMES = new Set(['Goodbye', 'Greeting', 'Start Over', 'Thank you'])

function componentYaml(component: BotComponent): string {
  return component.data || component.content || ''
}

/** Topic components double as tools and child agents; `kind` tells them apart. */
function detectYamlKind(component: BotComponent): string | undefined {
  return /^\s*kind\s*:\s*(\w+)/m.exec(componentYaml(component))?.[1]
}

function detectToolType(parsed: Record<string, unknown>): ToolType {
  const actionKind = (parsed.action as Record<string, unknown> | undefined)?.kind
  switch (actionKind) {
    case 'InvokeFlowTaskAction':
      return 'flow'
    case 'InvokeExternalAgentTaskAction':
      return 'mcp'
    case 'InvokeConnectorTaskAction':
      return 'connector'
    case 'InvokeAIBuilderModelTaskAction':
      return 'prompt'
    default:
      return 'unknown'
  }
}

function detectKnowledgeSourceType(parsed: Record<string, unknown>): {
  sourceType: KnowledgeSourceType
  url?: string
} {
  const source = parsed.source as Record<string, unknown> | undefined
  const url = (source?.site ?? source?.url) as string | undefined
  switch (source?.kind) {
    case 'SharePointSearchSource':
      return { sourceType: 'SharePoint', url }
    // PublicSiteSearchSource is what Copilot Studio actually emits for a
    // website knowledge source, and it carries `site` rather than `url`.
    // Upstream only knows the two names below, so real exports land in the
    // Unknown bucket without this case.
    case 'PublicSiteSearchSource':
    case 'WebSearchSource':
    case 'WebSource':
      return { sourceType: 'Web', url }
    case 'DataverseSource':
      return { sourceType: 'Dataverse' }
    case 'FileSource':
    case 'DocumentSource':
      return { sourceType: 'File' }
    default:
      // Unrecognised kinds still tell us something: anything carrying a site or
      // url is a web source in practice.
      return url ? { sourceType: 'Web', url } : { sourceType: 'Unknown' }
  }
}

function emptyMissingFields(): MissingFields {
  return {
    missingModelNames: [],
    missingModelDescriptions: [],
    missingInputVariableNames: [],
    missingInputVariableDescriptions: [],
    missingOutputVariableNames: [],
    missingOutputVariableDescriptions: [],
  }
}

function collectVariables(
  raw: unknown,
  topicName: string,
  missingNames: Array<{ topic: string; variable: string }>,
  missingDescriptions: Array<{ topic: string; variable: string }>,
) {
  const extracted = extractVariables(raw)
  for (const variable of extracted) {
    if (!variable.displayName?.trim()) {
      missingNames.push({ topic: topicName, variable: variable.variableName })
    }
    if (!variable.variableDescription?.trim()) {
      missingDescriptions.push({ topic: topicName, variable: variable.variableName })
    }
  }
  return extracted.map((variable) => ({
    variableName: variable.variableName,
    variableDescription: variable.variableDescription,
  }))
}

/** Walk a bot's components and build the intermediate review data. */
export function parseBotComponents(
  components: readonly BotComponent[],
  botId: string,
  botName: string,
  toolConnectorsBySchemaName: Record<string, string[]> = {},
): ParsedBotData {
  const topics: string[] = []
  const topicComponents: TopicComponent[] = []
  const tools: string[] = []
  const knowledgeSources: string[] = []
  const testCases: string[] = []
  const toolDetails: ToolDetail[] = []
  const knowledgeDetails: KnowledgeDetail[] = []
  const childAgents: ChildAgentDetail[] = []
  const testCaseDetails: TestCaseDetail[] = []
  const missingFields = emptyMissingFields()
  let agentInstructions: string | undefined

  for (const component of components) {
    const name = component.name || 'Unnamed'
    const source = componentYaml(component)

    if (component.componenttype === ComponentType.CustomGPT) {
      if (source && !agentInstructions) {
        const instructions = extractAgentInstructions(parseComponentYaml(source), source)
        if (instructions) agentInstructions = instructions
      }
      continue
    }

    if (
      component.componenttype === ComponentType.Topic ||
      component.componenttype === ComponentType.TopicV2
    ) {
      const kind = detectYamlKind(component)

      if (kind === 'AgentDialog') {
        const parsed = parseComponentYaml(source)
        const beginDialog = parsed?.beginDialog as Record<string, unknown> | undefined
        childAgents.push({ name, description: beginDialog?.description as string | undefined })
        continue
      }

      if (kind === 'TaskDialog') {
        tools.push(name)
        const parsed = parseComponentYaml(source)
        const connectors = toolConnectorsBySchemaName[component.schemaname]
        toolDetails.push({
          name,
          displayName: parsed?.modelDisplayName as string | undefined,
          description: (parsed?.modelDescription as string | undefined) ?? component.description,
          toolType: parsed ? detectToolType(parsed) : 'unknown',
          connectors: connectors?.length ? connectors : undefined,
        })
        continue
      }

      topics.push(name)
      if (SYSTEM_TOPIC_NAMES.has(name) || DEFAULT_TOPIC_NAMES.has(name)) continue

      if (!source) {
        missingFields.missingModelNames.push(name)
        missingFields.missingModelDescriptions.push(name)
        topicComponents.push({ topicName: name })
        continue
      }

      const parsed = parseComponentYaml(source)
      if (!parsed) {
        topicComponents.push({ topicName: name })
        continue
      }

      const modelName = parsed.modelDisplayName as string | undefined
      const modelDescription = parsed.modelDescription as string | undefined
      if (!modelName?.trim()) missingFields.missingModelNames.push(name)
      if (!modelDescription?.trim()) missingFields.missingModelDescriptions.push(name)

      const topicComponent: TopicComponent = { topicName: name, modelName, modelDescription }

      const inputVars = parsed.inputType
        ? (parsed.inputType as Record<string, unknown>).properties
        : parsed.inputVariables
      if (inputVars) {
        topicComponent.inputVariables = collectVariables(
          inputVars,
          name,
          missingFields.missingInputVariableNames,
          missingFields.missingInputVariableDescriptions,
        )
      }

      const outputVars = parsed.outputType
        ? (parsed.outputType as Record<string, unknown>).properties
        : parsed.outputVariables
      if (outputVars) {
        topicComponent.outputVariables = collectVariables(
          outputVars,
          name,
          missingFields.missingOutputVariableNames,
          missingFields.missingOutputVariableDescriptions,
        )
      }

      if (Array.isArray(parsed.triggerQueries)) {
        topicComponent.triggerQueries = parsed.triggerQueries.filter(
          (query): query is string => typeof query === 'string',
        )
      }

      topicComponents.push(topicComponent)
      continue
    }

    if (
      component.componenttype === ComponentType.BotEntity ||
      component.componenttype === ComponentType.BotEntityV2 ||
      component.componenttype === ComponentType.KnowledgeSource
    ) {
      knowledgeSources.push(name)
      const parsed = parseComponentYaml(source)
      // A knowledge source's description lives in botcomponent.xml, not in its
      // YAML payload, so it has to come off the component record.
      knowledgeDetails.push({
        name,
        description: component.description,
        ...(parsed ? detectKnowledgeSourceType(parsed) : { sourceType: 'Unknown' as const }),
      })
      continue
    }

    if (component.componenttype === ComponentType.TestCase) {
      testCases.push(name)
      const parsed = parseComponentYaml(source)
      if (parsed?.kind === 'EvaluationData') {
        const firstRow = (parsed.rows as Array<Record<string, unknown>> | undefined)?.[0]
        testCaseDetails.push({
          name,
          input: (firstRow?.input as string | undefined) ?? name,
          source: firstRow?.source === 'Generated' ? 'Generated' : 'Manual',
        })
      }
    }
  }

  return {
    botId,
    botName,
    topics,
    topicComponents,
    tools,
    knowledgeSources,
    testCases: [...new Set(testCases)],
    agentInstructions,
    topicCount: topics.length,
    toolCount: tools.length,
    knowledgeCount: knowledgeSources.length,
    testCaseCount: testCases.length,
    toolDetails,
    knowledgeDetails,
    childAgents,
    testCaseDetails,
    missingFields,
  }
}

function pattern(
  patternId: string,
  patternName: keyof typeof PATTERN_SEVERITY,
  status: boolean,
  description: string,
  recommendation: string,
  topics: string[],
): ReviewPattern {
  return {
    patternId,
    patternName,
    description,
    recommendation,
    status,
    topics,
    category: PATTERN_CATEGORY[patternName],
    severity: PATTERN_SEVERITY[patternName],
  }
}

function uniqueTopics(entries: Array<{ topic: string }>): string[] {
  return [...new Set(entries.map((entry) => entry.topic))]
}

/** Produce the ten deterministic pattern verdicts for one bot. */
export function generatePatterns(botData: ParsedBotData): ReviewPattern[] {
  const mf = botData.missingFields
  const patterns: ReviewPattern[] = []

  patterns.push(
    pattern(
      'local-pattern-1',
      'Missing Model Name',
      mf.missingModelNames.length === 0,
      mf.missingModelNames.length > 0
        ? `${mf.missingModelNames.length} topic(s) are missing a model name: ${mf.missingModelNames.join(', ')}`
        : 'All topics have model names defined.',
      'Add a concise, meaningful model name to each topic describing its purpose and when it should be invoked.',
      mf.missingModelNames,
    ),
  )

  patterns.push(
    pattern(
      'local-pattern-2',
      'Missing Model Description',
      mf.missingModelDescriptions.length === 0,
      mf.missingModelDescriptions.length > 0
        ? `${mf.missingModelDescriptions.length} topic(s) are missing a model description: ${mf.missingModelDescriptions.join(', ')}`
        : 'All topics have model descriptions defined.',
      'Provide a short description for each topic explaining its purpose and trigger conditions.',
      mf.missingModelDescriptions,
    ),
  )

  const inputNameTopics = uniqueTopics(mf.missingInputVariableNames)
  patterns.push(
    pattern(
      'local-pattern-3',
      'Missing Input Variable Name',
      mf.missingInputVariableNames.length === 0,
      mf.missingInputVariableNames.length > 0
        ? `${mf.missingInputVariableNames.length} input variable(s) are missing a display name across ${inputNameTopics.length} topic(s).`
        : 'All input variables have display names defined.',
      'Add a clear display name to each input variable so the orchestrator knows what data is expected. Use descriptive camelCase names such as userId or orderDetails.',
      inputNameTopics,
    ),
  )

  const inputDescTopics = uniqueTopics(mf.missingInputVariableDescriptions)
  patterns.push(
    pattern(
      'local-pattern-4',
      'Missing Input Variable Description',
      mf.missingInputVariableDescriptions.length === 0,
      mf.missingInputVariableDescriptions.length > 0
        ? `${mf.missingInputVariableDescriptions.length} input variable(s) are missing a description across ${inputDescTopics.length} topic(s).`
        : 'All input variables have descriptions defined.',
      'Add a description to each input variable explaining its purpose, expected format, and constraints.',
      inputDescTopics,
    ),
  )

  const outputNameTopics = uniqueTopics(mf.missingOutputVariableNames)
  patterns.push(
    pattern(
      'local-pattern-5',
      'Missing Output Variable Name',
      mf.missingOutputVariableNames.length === 0,
      mf.missingOutputVariableNames.length > 0
        ? `${mf.missingOutputVariableNames.length} output variable(s) are missing a display name across ${outputNameTopics.length} topic(s).`
        : 'All output variables have display names defined.',
      'Add a clear display name to each output variable so downstream topics know what is produced. Use descriptive camelCase names such as resultStatus or reportUrl.',
      outputNameTopics,
    ),
  )

  const outputDescTopics = uniqueTopics(mf.missingOutputVariableDescriptions)
  patterns.push(
    pattern(
      'local-pattern-6',
      'Missing Output Variable Description',
      mf.missingOutputVariableDescriptions.length === 0,
      mf.missingOutputVariableDescriptions.length > 0
        ? `${mf.missingOutputVariableDescriptions.length} output variable(s) are missing a description across ${outputDescTopics.length} topic(s).`
        : 'All output variables have descriptions defined.',
      'Add a description to each output variable explaining what it contains, its format, and how downstream topics should use it.',
      outputDescTopics,
    ),
  )

  const highTools = botData.toolCount > PATTERN_THRESHOLDS.toolCountHigh
  const mediumTools = botData.toolCount > PATTERN_THRESHOLDS.toolCountMedium
  const excessiveTools = highTools || mediumTools
  patterns.push(
    pattern(
      'local-pattern-7',
      'Excessive Tools Usage',
      !excessiveTools,
      highTools
        ? `This agent has ${botData.toolCount} tools configured, significantly increasing complexity and response latency.`
        : mediumTools
          ? `This agent has ${botData.toolCount} tools configured, which may increase complexity.`
          : `Tools usage is appropriate (${botData.toolCount} tools configured).`,
      excessiveTools
        ? 'Reduce the number of tools. Keep a focused set of actions per agent to improve orchestration accuracy and reduce latency.'
        : 'Tools usage is within acceptable limits.',
      excessiveTools ? botData.tools : [],
    ),
  )

  const inadequateTests = botData.testCaseCount < PATTERN_THRESHOLDS.testCaseMinimum
  patterns.push(
    pattern(
      'local-pattern-8',
      'Inadequate Test Cases',
      !inadequateTests,
      inadequateTests
        ? botData.testCaseCount === 0
          ? 'No test cases are defined for this agent.'
          : `Only ${botData.testCaseCount} test case(s) are defined, which is insufficient for meaningful coverage.`
        : `Test coverage is adequate (${botData.testCaseCount} test cases defined).`,
      inadequateTests
        ? `Add more test cases to achieve adequate coverage. At least ${PATTERN_THRESHOLDS.testCaseMinimum} are recommended.`
        : 'Test case coverage is adequate.',
      [],
    ),
  )

  const childAgentCount = botData.childAgents.length
  if (childAgentCount > 0) {
    const undescribed = botData.childAgents.filter((agent) => !agent.description?.trim())
    patterns.push(
      pattern(
        'local-pattern-9',
        'Missing Child Agent Description',
        undescribed.length === 0,
        undescribed.length > 0
          ? `${undescribed.length} child agent(s) are missing descriptions: ${undescribed.map((agent) => agent.name).join(', ')}. In generative orchestration the parent routes to a child agent based solely on its description, so an undescribed child agent is effectively unreachable.`
          : 'All child agents have descriptions.',
        undescribed.length > 0
          ? 'Add a clear, specific description to each child agent. Treat a child agent like a tool: its description is the only signal the orchestrator uses to route to it.'
          : 'Child agent descriptions are in place.',
        undescribed.map((agent) => agent.name),
      ),
    )

    const sprawl = childAgentCount > PATTERN_THRESHOLDS.childAgentSprawl
    patterns.push(
      pattern(
        'local-pattern-10',
        'Child Agent Architecture Sprawl',
        !sprawl,
        sprawl
          ? `This agent has ${childAgentCount} child agents, which may indicate over-delegation and makes the system harder to maintain, debug, secure, and update.`
          : `Child agent count is manageable (${childAgentCount} agent${childAgentCount > 1 ? 's' : ''} configured).`,
        sprawl
          ? 'Review whether every child agent serves a distinct, meaningful purpose, and consolidate those handling small or overlapping tasks.'
          : 'Child agent count is within acceptable limits.',
        sprawl ? botData.childAgents.map((agent) => agent.name) : [],
      ),
    )
  }

  return patterns
}

/**
 * Review one bot from a solution ZIP.
 *
 * Deviation from upstream: orchestration mode is read from the bot's
 * GenerativeActionsEnabled setting rather than hard-coded to 'generative'.
 */
export function reviewAgent(
  bot: SolutionZipBot,
  components: readonly BotComponent[],
  cloudFlows: readonly CloudFlowDetail[] = [],
  toolConnectorsBySchemaName: Record<string, string[]> = {},
): AgentReview {
  const botData = parseBotComponents(
    components,
    bot.schemaName,
    bot.name,
    toolConnectorsBySchemaName,
  )
  const patterns = generatePatterns(botData)

  return {
    botId: botData.botId,
    botName: botData.botName,
    agentDescription: bot.description,
    orchestrationMode: bot.generativeActionsEnabled ? 'generative' : 'classic',
    topicCount: botData.topicCount,
    toolCount: botData.toolCount,
    knowledgeCount: botData.knowledgeCount,
    testCaseCount: botData.testCaseCount,
    childAgentCount: botData.childAgents.length,
    agentInstructions: botData.agentInstructions,
    patterns,
    patternScore: calculatePatternScore(patterns),
    topics: botData.topics,
    tools: botData.tools,
    knowledgeSources: botData.knowledgeSources,
    topicComponents: botData.topicComponents,
    toolDetails: botData.toolDetails,
    knowledgeDetails: botData.knowledgeDetails,
    cloudFlows: [...cloudFlows],
    childAgents: botData.childAgents,
    testCaseDetails: botData.testCaseDetails,
  }
}
