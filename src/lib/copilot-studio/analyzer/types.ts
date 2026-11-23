// Pure type declarations shared between server-side analyzer modules and
// client-side panels. Do not import server-only here or it will poison client
// consumers that use `import type` from the barrel.

export interface KnowledgeSource {
  displayName: string
  sourceKind?: string
  sourceSite?: string
}

export interface ToolComponent {
  kind: string
  displayName: string
}

export interface AgentProfile {
  displayName: string
  template?: string
  modelSeries?: string
  modelLabel?: string
  authenticationMode?: string
  instructions: string
  knowledgeSources: KnowledgeSource[]
  toolComponents: ToolComponent[]
  enableMemory: boolean
  isModern: boolean
}

export interface RetrievedDoc {
  title?: string
  url?: string
  referenceId?: string
  snippet?: string
}

export interface ToolCall {
  id?: string
  name?: string
  status?: string
  displayName?: string
  params: Record<string, unknown>
  result?: string
  retrievedDocs: RetrievedDoc[]
  resultCount?: number
  zeroResult: boolean
}

export interface Thought {
  id?: string
  status?: string
  title?: string
  description?: string
}

export interface Message {
  role: 'user' | 'bot'
  id?: string
  text: string
  toolCalls: ToolCall[]
  thoughts: Thought[]
}

export interface Turn {
  index: number
  userMessage: Message | null
  botMessages: Message[]
}

export interface Conversation {
  messages: Message[]
  turns: Turn[]
  source: 'modern-upload' | 'dataverse-activities'
}

export type Severity = 'critical' | 'warning' | 'info'
export type FindingCategory =
  | 'Agent'
  | 'Tools'
  | 'Knowledge'
  | 'Citations'
  | 'Reasoning'
  | 'Quality'
  | 'Instructions'
  | 'Cost'
  | 'Sandbox'

export interface Finding {
  severity: Severity
  category: FindingCategory
  title: string
  detail: string
  turnIndex?: number
}

export interface Overview {
  turnCount: number
  userMessageCount: number
  botMessageCount: number
  toolCallCount: number
  knowledgeSearchCount: number
  thoughtCount: number
  failedToolCount: number
  hiddenFailureCount: number
  zeroResultSearchCount: number
}

export interface ToolUsageRow {
  name: string
  count: number
  completed: number
  failed: number
  hiddenFailed: number
}

export interface ToolAnalysis {
  usage: ToolUsageRow[]
  failures: Array<{ turnIndex: number; name: string; embedded: boolean; error: string }>
}

export interface KnowledgeQuery {
  turnIndex: number
  query: string
  resultCount: number
  zeroResult: boolean
  docs: RetrievedDoc[]
}

export interface KnowledgeAnalysis {
  queries: KnowledgeQuery[]
  distinctDocs: RetrievedDoc[]
  uncitedDocs: RetrievedDoc[]
  zeroResultQueries: string[]
  citedReferenceIds: string[]
}

export interface CitationAnalysis {
  totalMarkers: number
  uncitedAnswerCount: number
  uncitedAnswers: Array<{ turnIndex: number; excerpt: string }>
}

export interface CrossReference {
  modelInUse?: string
  definedKnowledgeSources: string[]
  contributingKnowledgeSources: string[]
  unusedKnowledgeSources: string[]
  toolsUsedNotDefined: string[]
}

export interface GroundednessAssessment {
  groundedAnswers: number
  ungroundedAnswers: number
  hallucinationRisk: Array<{ turnIndex: number; excerpt: string }>
  honestGaps: Array<{ turnIndex: number; excerpt: string }>
}

export interface CreditLineItem {
  turnIndex?: number
  label: string
  kind: 'generative_answer' | 'agent_action' | 'content_processing'
  credits: number
}

export interface CreditEstimate {
  lineItems: CreditLineItem[]
  totalCredits: number
  byKind: Record<string, number>
  notes: string[]
}

export interface AnalysisReport {
  agent: AgentProfile | null
  overview: Overview | null
  tools: ToolAnalysis | null
  knowledge: KnowledgeAnalysis | null
  citations: CitationAnalysis | null
  crossReference: CrossReference | null
  groundedness: GroundednessAssessment | null
  creditEstimate: CreditEstimate | null
  findings: Finding[]
  transcriptSource: Conversation['source'] | null
  warnings: string[]
}
