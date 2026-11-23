import 'server-only'
import {
  analyzeCitations,
  analyzeKnowledge,
  analyzeTools,
  assessGroundedness,
  buildOverview,
  crossReference,
  estimateCredits,
} from './analysis'
import { collectFindings } from './findings'
import type { AgentProfile, AnalysisReport, Conversation } from './types'

export interface AnalyzeInput {
  profile: AgentProfile | null
  conversation: Conversation | null
}

export function analyze({ profile, conversation }: AnalyzeInput): AnalysisReport {
  const warnings: string[] = []
  if (conversation?.source === 'dataverse-activities') {
    warnings.push(
      'Transcript loaded from Dataverse activities — tool calls, reasoning, and knowledge search details are unavailable. Upload a conversation-details.json from the Copilot Studio test pane for the full report.',
    )
  }
  if (profile && !profile.isModern) {
    warnings.push(
      'This agent does not use the modern cliagent template. Findings related to tools, knowledge, and reasoning may be incomplete.',
    )
  }

  const report: AnalysisReport = {
    agent: profile,
    overview: null,
    tools: null,
    knowledge: null,
    citations: null,
    crossReference: null,
    groundedness: null,
    creditEstimate: null,
    findings: [],
    transcriptSource: conversation?.source ?? null,
    warnings,
  }

  if (conversation) {
    report.overview = buildOverview(conversation)
    report.tools = analyzeTools(conversation)
    report.knowledge = analyzeKnowledge(conversation)
    report.citations = analyzeCitations(conversation)
    report.groundedness = assessGroundedness(conversation)
  }
  report.crossReference = crossReference(profile, conversation, report.knowledge)
  report.creditEstimate = estimateCredits(profile, conversation)
  report.findings = collectFindings(report)

  return report
}

export { parseBotDefinition } from './parse-bot-definition'
export { parseModernTranscript, parseDataverseActivities } from './parse-transcript'
export type {
  AgentProfile,
  AnalysisReport,
  Conversation,
  CreditEstimate,
  Finding,
  KnowledgeAnalysis,
  Overview,
  ToolAnalysis,
} from './types'
