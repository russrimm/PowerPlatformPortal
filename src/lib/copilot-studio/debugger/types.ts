// Pure type declarations for the Copilot Studio agent debugger. Shared by the
// server-side report builder and client components, so this module must stay
// free of `server-only` and runtime imports.

import type { Severity } from '@/lib/copilot-studio/analyzer/types'

export type DebugStepKind =
  | 'topic'
  | 'systemTopic'
  | 'knowledge'
  | 'tool'
  | 'connector'
  | 'flow'
  | 'mcp'
  | 'code'
  | 'prompt'
  | 'reasoner'
  | 'connectedAgent'
  | 'unknown'

/**
 * - `succeeded`: the finish event explicitly reported success.
 * - `finished`: a finish event exists with no status and no error. This is not
 *   proof of success; the payload simply did not say.
 * - `failed`: an error or failed status was reported.
 * - `cancelled`: the step or its plan reported cancellation.
 * - `incomplete`: a start event exists but no finish event was recorded.
 */
export type DebugStepStatus = 'succeeded' | 'finished' | 'failed' | 'cancelled' | 'incomplete'

/**
 * - `reported`: the finish event carried an explicit execution time.
 * - `timestamps`: derived from start and finish activity timestamps.
 * - `none`: not enough data to compute a duration.
 */
export type DebugDurationSource = 'reported' | 'timestamps' | 'none'

export interface DebugTokenUsage {
  prompt?: number
  completion?: number
  total?: number
  model?: string
}

export interface DebugKnowledgeResult {
  name?: string
  url?: string
  type?: string
}

export interface DebugKnowledge {
  searched: string[]
  output: DebugKnowledgeResult[]
  /** Number of results reported or observed; undefined when not reported. */
  resultCount?: number
}

export interface DebugStepError {
  code?: string
  message?: string
  /** Set when the error looks like a Responsible AI or content filter block. */
  responsibleAiBlock?: boolean
}

export interface DebugStep {
  id: string
  turnIndex: number
  parentId?: string
  kind: DebugStepKind
  name: string
  /** Raw step identifier from the transcript, such as a task dialog schema name. */
  identifier?: string
  planId?: string
  status: DebugStepStatus
  startedAt?: number
  finishedAt?: number
  durationMs?: number
  durationSource: DebugDurationSource
  /**
   * Resolution of `durationMs` when it was derived from timestamps. Copilot
   * Studio commonly records whole-second timestamps, so a derived duration of
   * 0 ms means "under one second", not "instant".
   */
  durationPrecisionMs?: number
  thought?: string
  arguments?: unknown
  observation?: unknown
  error?: DebugStepError
  tokens?: DebugTokenUsage
  knowledge?: DebugKnowledge
  children: DebugStep[]
  /** False when the step payload did not match any recognized shape. */
  recognized: boolean
}

export interface DebugMessage {
  id?: string
  text: string
  timestamp?: number
  attachmentTypes: string[]
  citations: DebugKnowledgeResult[]
}

export interface DebugSystemError {
  code?: string
  message?: string
  timestamp?: number
  isUserError?: boolean
  responsibleAiBlock?: boolean
}

export interface DebugTurnStats {
  stepCount: number
  failedCount: number
  incompleteCount: number
  slowStepCount: number
  slowest?: { stepId: string; name: string; durationMs: number }
}

export interface DebugTurn {
  index: number
  sessionIndex: number
  userMessage: DebugMessage | null
  botMessages: DebugMessage[]
  steps: DebugStep[]
  systemErrors: DebugSystemError[]
  /** Topic names recorded by classic dialog tracing or intent recognition. */
  topics: string[]
  planSummary?: string
  planCancelled: boolean
  fallbackTriggered: boolean
  escalated: boolean
  startedAt?: number
  finishedAt?: number
  durationMs?: number
  stats: DebugTurnStats
}

export interface DebugSession {
  index: number
  startedAt?: number
  endedAt?: number
  outcome?: string
  outcomeReason?: string
  reportedTurnCount?: number
  turnIndexes: number[]
}

export interface DebugConversationInfo {
  conversationId?: string
  channelId?: string
  locale?: string
  isDesignMode: boolean
  /** Entra object ID of the first authenticated end user, when recorded. */
  endUserObjectId?: string
  model?: string
  startedAt?: number
  endedAt?: number
  durationMs?: number
  outcome?: string
  escalated: boolean
}

export interface DebugTimelineSummary {
  totalSteps: number
  failedCount: number
  incompleteCount: number
  slowStepCount: number
  slowStepThresholdMs: number
  slowest?: { stepId: string; name: string; durationMs: number; turnIndex: number }
}

export type DebugRecommendationCategory =
  | 'Errors'
  | 'Safety'
  | 'Conversation'
  | 'Performance'
  | 'Knowledge'
  | 'Tokens'

export interface DebugRecommendation {
  id: string
  severity: Severity
  category: DebugRecommendationCategory
  title: string
  detail: string
  suggestion: string
  turnIndex?: number
  stepId?: string
}

export type DebugReportSource = 'dataverse' | 'snapshot' | 'upload'

export interface DebugReport {
  source: DebugReportSource
  transcriptId?: string
  /** Number of Dataverse rows merged into this conversation (oversize transcripts are split). */
  batchCount: number
  activityCount: number
  conversation: DebugConversationInfo
  sessions: DebugSession[]
  turns: DebugTurn[]
  timeline: DebugTimelineSummary
  recommendations: DebugRecommendation[]
  /**
   * True when the transcript has no generative-orchestration plan events, so
   * the execution path comes from classic dialog tracing or messages only.
   */
  limited: boolean
  /** Event names present in the transcript that the parser did not interpret. */
  unrecognizedEvents: string[]
  /** True when long payload strings were shortened to bound the response. */
  truncated: boolean
  warnings: string[]
}
