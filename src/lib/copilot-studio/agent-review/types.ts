// Pure type declarations shared between the server-side agent review modules and
// the client-side review page. Do not import server-only here or it will poison
// client consumers that use `import type` from the barrel.
//
// Ported from the Copilot Agent Kit agent-review-pipeline. See ./NOTICE.

export type ReviewSeverity = 'High' | 'Medium' | 'Low'

export type PatternCategory =
  | 'Model Naming'
  | 'Model Description'
  | 'Input Variables'
  | 'Output Variables'
  | 'Architecture'
  | 'Orchestration'
  | 'Evaluation'
  | 'Unknown'

/** A bot component record parsed out of a solution ZIP. */
export interface BotComponent {
  botcomponentid: string
  botid: string
  componenttype: string
  content: string
  data?: string
  name: string
  componentidunique: string
  schemaname: string
  /**
   * From `<description>` in botcomponent.xml. Knowledge source descriptions live
   * only here — the component's YAML payload has no description field.
   */
  description?: string
}

/** A bot entry extracted from bots/ inside a Copilot Studio solution ZIP. */
export interface SolutionZipBot {
  schemaName: string
  name: string
  generativeActionsEnabled: boolean
  description?: string
}

/**
 * A cloud flow the agent invokes. These come from `Assets/botcomponent_workflowset.xml`
 * rather than from a bot component, because a flow called inline from a topic
 * (`kind: InvokeFlowAction`) is not exported as a tool component.
 */
export interface CloudFlowDetail {
  name: string
  workflowId: string
  invokedByTopics: string[]
  /** Connector names the flow depends on, e.g. `shared_commondataserviceforapps`. */
  connectors: string[]
}

/** Full parsed result from a Copilot Studio solution ZIP. */
export interface SolutionZipParseResult {
  bots: SolutionZipBot[]
  componentsBySchemaName: Record<string, BotComponent[]>
  cloudFlowsBySchemaName: Record<string, CloudFlowDetail[]>
  /** Connector names per tool component schema name. */
  toolConnectorsBySchemaName: Record<string, string[]>
  /** Archive entries skipped because they were oversized, over the read budget, or unreadable. */
  unreadableEntryCount: number
}

/** Deterministic fields found missing while parsing components. */
export interface MissingFields {
  missingModelNames: string[]
  missingModelDescriptions: string[]
  missingInputVariableNames: Array<{ topic: string; variable: string }>
  missingInputVariableDescriptions: Array<{ topic: string; variable: string }>
  missingOutputVariableNames: Array<{ topic: string; variable: string }>
  missingOutputVariableDescriptions: Array<{ topic: string; variable: string }>
}

export type ToolType = 'flow' | 'mcp' | 'connector' | 'prompt' | 'unknown'

export interface ToolDetail {
  name: string
  displayName?: string
  description?: string
  toolType: ToolType
  /** Connector names the tool depends on, e.g. `shared_microsoftlearndocsmcpserver`. */
  connectors?: string[]
}

export type KnowledgeSourceType = 'SharePoint' | 'Web' | 'Dataverse' | 'File' | 'Unknown'

export interface KnowledgeDetail {
  name: string
  sourceType: KnowledgeSourceType
  url?: string
  description?: string
}

export interface ChildAgentDetail {
  name: string
  description?: string
}

export interface TestCaseDetail {
  name: string
  input: string
  source: 'Generated' | 'Manual'
}

export interface TopicVariable {
  variableName: string
  variableDescription?: string
}

export interface TopicComponent {
  topicName: string
  modelName?: string
  modelDescription?: string
  inputVariables?: TopicVariable[]
  outputVariables?: TopicVariable[]
  triggerQueries?: string[]
}

/** A single deterministic anti-pattern verdict. `status: true` means it passed. */
export interface ReviewPattern {
  patternId: string
  patternName: string
  description: string
  recommendation: string
  status: boolean
  topics: string[]
  category: PatternCategory
  severity: ReviewSeverity
}

/** Intermediate shape produced while walking a bot's components. */
export interface ParsedBotData {
  botId: string
  botName: string
  topics: string[]
  topicComponents: TopicComponent[]
  tools: string[]
  knowledgeSources: string[]
  testCases: string[]
  agentInstructions?: string
  topicCount: number
  toolCount: number
  knowledgeCount: number
  testCaseCount: number
  toolDetails: ToolDetail[]
  knowledgeDetails: KnowledgeDetail[]
  childAgents: ChildAgentDetail[]
  testCaseDetails: TestCaseDetail[]
  missingFields: MissingFields
}

/** The per-agent review produced by Stage A. */
export interface AgentReview {
  botId: string
  botName: string
  agentDescription?: string
  orchestrationMode: 'generative' | 'classic'
  topicCount: number
  toolCount: number
  knowledgeCount: number
  testCaseCount: number
  childAgentCount: number
  agentInstructions?: string
  patterns: ReviewPattern[]
  patternScore: number
  topics: string[]
  tools: string[]
  knowledgeSources: string[]
  topicComponents: TopicComponent[]
  toolDetails: ToolDetail[]
  knowledgeDetails: KnowledgeDetail[]
  cloudFlows: CloudFlowDetail[]
  childAgents: ChildAgentDetail[]
  testCaseDetails: TestCaseDetail[]
}

/** Response shape of POST /api/power-platform/copilot-studio/agent-review. */
export interface SolutionReviewResponse {
  fileName: string
  agents: AgentReview[]
  warnings: string[]
}

/** One failed instruction compliance criterion. */
export interface InstructionIssue {
  id: string
  title: string
  severity: ReviewSeverity
  description: string
  recommendation?: string
}

export interface InstructionEvaluation {
  issues: InstructionIssue[]
  instructionScore: number
  passedCriteria: string[]
  model: string
  /** Model findings that named no known criterion and were left out of the score. */
  unmappedIssueCount?: number
}

export interface ReviewScore {
  patternScore: number
  instructionScore: number
  overallScore: number
  passed: boolean
  threshold: number
  patternCount: number
  passingPatternCount: number
  instructionIssueCount: number
}
