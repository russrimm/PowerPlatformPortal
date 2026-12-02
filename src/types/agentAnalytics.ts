// Types for Copilot Studio agent analytics — derived from conversation transcripts

export type SessionOutcome = 'resolved' | 'abandoned' | 'unengaged'

export interface SessionMeta {
  dateKey: string          // 'YYYY-MM-DD'
  hour: number             // 0–23
  outcome: SessionOutcome
  depthBucket: string      // '1-2' | '3-5' | '6-10' | '11-20' | '20+'
  responseTimes: number[]  // seconds between user message → next bot reply
}

export interface AgentAnalytics {
  totalSessions: number
  sessionsLast7Days: number
  sessionsLast30Days: number
  byDate: Array<{ date: string; count: number; successful: number; failed: number }>
  lastActivity: string | null
  /** % sessions with at least one bot reply */
  successRate: number
  avgDurationSeconds: number
  avgMessagesPerSession: number
  /** Period-over-period % delta: current 7d vs previous 7d */
  sessionsChange: number
  /** Percentage-point delta */
  successRateChange: number
  durationChange: number
  /** % sessions where user sent ≥2 messages */
  engagementRate: number
  avgResponseTimeSeconds: number
  outcomes: { resolved: number; abandoned: number; unengaged: number }
  outcomesByDate: Array<{ date: string; resolved: number; abandoned: number; unengaged: number }>
  depthDistribution: Array<{ range: string; count: number }>
  hourlyDistribution: Array<{ hour: number; count: number }>
  responseTimeByDate: Array<{ date: string; avgSeconds: number }>
  /** Gen-AI citations ranked by frequency — empty when no generative answers were found */
  citations: CitationStat[]
  totalCitationCount: number

  // ── Session / transcript health ──────────────────────────────────────────
  /** Total raw conversationtranscript rows pulled from Dataverse (pre-grouping). */
  rawTranscriptRows: number
  /** Sessions discarded as Copilot Studio test-pane traffic (isDesignMode=true). */
  testSessionCount: number
  /** Whether the analytics include test-pane sessions (controls UI badge). */
  includesTestSessions: boolean
  /** Sessions that overflowed the 1 MB content cap and were stitched from multiple rows. */
  batchSplitSessionCount: number
  /** % of sessions assembled from >1 BatchId row. */
  batchSplitRate: number
  /** Sessions whose modifiedon > createdon by ≥60s (post-write edit / redaction / tamper). */
  tamperedSessionCount: number
  /** Mix of `schemaversion` values seen on rows (drift detector). */
  schemaVersionMix: Array<{ value: string; count: number }>
  /** Mix of `schematype` values seen on rows. */
  schemaTypeMix: Array<{ value: string; count: number }>
  /** p95 of (createdon - conversationstarttime) in seconds. Null when conversationstarttime is missing on all rows. */
  writeLatencyP95Seconds: number | null
  /** True if any row carried `nodeTraceData` activities (enhanced transcripts enabled). */
  enhancedTranscriptsDetected: boolean
  /** Environment-wide bulk-delete-failure count on conversationtranscript records. Null when not probed. */
  bulkDeleteFailureCount: number | null

  // ── CSAT / PRR feedback ──────────────────────────────────────────────────
  /** Average CSAT score across sessions that surfaced a CSATSurveyResponse. */
  csatAverage: number | null
  /** Distinct sessions with a CSAT response. */
  csatResponseCount: number
  /** Distinct sessions where a CSATSurveyRequest activity was shown. */
  csatRequestCount: number
  /** % of CSAT surveys that received a response. Null when none were shown. */
  csatResponseRate: number | null
  /** Distribution of CSAT scores 1..5 (or the raw scale observed). */
  csatDistribution: Array<{ score: number; count: number }>
  /**
   * CSAT bucketed the way Copilot Studio drill-down lists do:
   * Satisfied (4–5), Neutral (3), Dissatisfied (1–2). Null when no CSAT responses.
   */
  csatBuckets: { satisfied: number; neutral: number; dissatisfied: number } | null
  /** % of PRR responses that were "yes" (topic answered the question). */
  prrYesRate: number | null
  /** Distinct sessions with a PRR response. */
  prrResponseCount: number
  /** Distinct sessions where a PRRSurveyRequest was shown. */
  prrRequestCount: number
  /** % of PRR surveys that received a response. */
  prrResponseRate: number | null

  // ── Outcome reason (Copilot Studio drill-down "Outcome reason" filter) ───
  /** Breakdown of SessionInfo `outcomeReason` values (e.g., "System error", "Resolved implied"). */
  outcomeReasons: Array<{ reason: string; count: number }>
  /** Sessions classified as resolved that also carried an ImpliedSuccess activity. */
  impliedSuccessCount: number
  /** % of resolved sessions that resolved implicitly (Studio CSV `IsResolvedImplied`). */
  impliedSuccessRate: number | null

  // ── Reactions / feedback (drill-down "Reactions" + "Comments" lists) ─────
  /** Thumbs up count across all messages. */
  thumbsUpCount: number
  /** Thumbs down count across all messages. */
  thumbsDownCount: number
  /** % positive reactions among messages that received any reaction. Null when no reactions. */
  reactionPositiveRate: number | null
  /** Recent user comments (free-text feedback) — newest first, capped at 25. */
  recentComments: Array<{
    timestamp: string
    reaction: 'up' | 'down' | null
    comment: string
    userQuery: string | null
    botResponse: string | null
  }>

  // ── Answered / Unanswered (drill-down "Status" filter) ───────────────────
  /** Total user questions detected (one per user-message followed by anything). */
  totalUserQuestions: number
  /** User questions where the bot replied with non-empty text. */
  answeredQuestionCount: number
  /** % answered. Null when no questions detected. */
  answeredQuestionRate: number | null

  // ── Topic & intent signals ───────────────────────────────────────────────
  /** Top topics by IntentRecognition trigger count, with mean confidence. */
  topicTriggerStats: Array<{ topic: string; count: number; avgConfidence: number | null }>
  /** % IntentRecognition events with confidence < 0.5. Null when no confidence values present. */
  lowConfidenceIntentRate: number | null
  /** Topic-to-topic redirect counts. */
  dialogRedirects: Array<{ from: string; to: string; count: number }>

  // ── Errors & runtime quality ─────────────────────────────────────────────
  /** DialogErrorDetail events grouped by topic. */
  dialogErrors: Array<{ topic: string; count: number; sampleMessage: string | null }>
  /** Sum of all DialogErrorDetail events. */
  totalDialogErrors: number
  /** Sessions that contained at least one DialogErrorDetail. */
  sessionsWithErrors: number

  // ── Channel pivot ────────────────────────────────────────────────────────
  /** Per-channel session counts and resolution rate. */
  channelMix: Array<{ channel: string; count: number; successRate: number }>

  // ── Node-level latency (only populated when enhanced transcripts on) ─────
  /** Slowest node types by avg execution time (ms). */
  nodeLatencyTopSlow: Array<{ nodeType: string; topic: string; avgMs: number; count: number }>

  // ── Doc-parity additions (Power Apps transcript schema) ──────────────────
  /**
   * Distinct end-users derived from hashed `from.id` values.
   * Per the doc: "For security and privacy, the system hashes the ID before writing the ID to the transcript."
   */
  uniqueUserCount: number
  /** % sessions where `durationSeconds` was sourced from authoritative SessionInfo start/end vs message timestamps. */
  durationAuthoritativeRate: number
  /** Locale mix from ConversationInfo.locale activities. */
  localeMix: Array<{ locale: string; count: number }>
  /**
   * Variables captured via VariableAssignment events, with frequency.
   * Doc-recommended slicing dimension: "Use variables to slice data ... by parsing the variable and its value from the conversation transcript".
   */
  variablesCaptured: Array<{ name: string; count: number; sessionCount: number }>
}

export interface CitationStat {
  /** Deduplication key: URL when available, otherwise title */
  key: string
  title: string
  url: string | null
  /** Total times this source was cited across all sessions */
  count: number
  /** Number of distinct sessions that referenced this source */
  sessionCount: number
}

export type RecommendationSeverity = 'critical' | 'warning' | 'info' | 'success'

export interface Recommendation {
  severity: RecommendationSeverity
  icon: string
  title: string
  description: string
}

export type AnalyticsFilter =
  | { type: 'outcome'; value: SessionOutcome }
  | { type: 'depth'; value: string }
  | { type: 'hour'; value: number }
  | null

/**
 * One reason the agent list is incomplete or partly unenriched. Reported by
 * GET /api/power-platform/copilot-studio/agents so a failed source is never
 * indistinguishable from an environment that simply has no agents.
 */
export interface CopilotStudioAgentsIssue {
  scope: 'inventory' | 'environments' | 'dataverse' | 'transcripts'
  /**
   * For `transcripts`: `forbidden` is no read privilege on the Conversation Transcript table (needs the Bot
   * Transcript Viewer role), `reauth_required` a rejected token, `unavailable` any other failure. An
   * environment without the table is not reported at all.
   */
  code: 'unavailable' | 'partial' | 'truncated' | 'forbidden' | 'reauth_required' | 'consent_required'
  environmentId?: string
  environmentName?: string
}

export interface CopilotStudioAgentsMeta {
  /** False when any source failed or was truncated. */
  complete: boolean
  issues: CopilotStudioAgentsIssue[]
}

// Shape returned by GET /api/power-platform/copilot-studio/agents
export interface CopilotStudioAgent {
  botid: string
  name: string
  statecode: number | null   // 0 = Active, 1 = Inactive; null when the Dataverse bot record could not be read
  statuscode: number | null  // 1=Provisioned 2=Deprovisioned 3=Provisioning 4=ProvisionFailed 5=MissingLicense; null when unread
  /** False when the Dataverse bot record could not be read, so Dataverse-only fields are unknown. */
  dataverseEnriched?: boolean
  publishedon: string | null
  createdon: string
  modifiedon: string
  runtimeprovider: number | null  // 0 = Power Virtual Agents, 1 = Nuance Mix Shell
  schemaname: string | null
  description: string | null
  // Security & access — from official Dataverse bot entity schema
  authenticationmode: number | null   // 0=Unspecified 1=None 2=Integrated 3=Custom Entra ID 4=Generic OAuth2
  authenticationtrigger: number | null // 0=As Needed 1=Always
  accesscontrolpolicy: number | null  // 0=Any 1=Copilot readers 2=Group membership 3=Any(multi-tenant)
  authorizedsecuritygroupids: string | null  // comma-delimited AAD group IDs (when policy=2)
  language: number | null             // LCID of primary language
  ismanaged: boolean | null           // true = part of a managed solution
  // New Dataverse fields (inventory schema additions)
  solutionid: string | null
  origin: string | null               // authoring tool identifier from Dataverse
  componentstate: number | null       // 0=Published 1=Unpublished 2=Deleted 3=Deleted Unpublished
  supportedlanguages: string | null   // comma-separated LCIDs for multi-language agents
  ownerId: string | null              // _ownerid_value GUID
  ownerDisplayName: string | null     // _ownerid_value formatted display name (full name or team name)
  ownerType?: 'user' | 'team' | null  // _ownerid_value lookup target: systemuser or team
  createdById: string | null          // _createdby_value GUID
  createdByDisplayName: string | null // _createdby_value formatted display name
  modifiedById: string | null         // _modifiedby_value GUID
  modifiedByDisplayName: string | null // _modifiedby_value formatted display name
  publishedById: string | null        // _publishedby_value GUID
  publishedByDisplayName: string | null // _publishedby_value formatted display name
  // Power Platform inventory API enrichment (best-effort — may be null if API unavailable)
  isQuarantined: boolean | null       // inventory schema: properties.isQuarantined (Preview)
  quarantinedAt: string | null        // inventory schema: properties.quarantinedAt (Preview)
  entraAppId: string | null           // inventory schema: properties.entraAppId — Legacy Entra app registration ID
  entraAgentId: string | null         // inventory schema: properties.entraAgentId — Entra Agent Identity ID (current)
  entraAgentBlueprintId: string | null // inventory schema: properties.entraAgentBlueprintId
  aiModel: string | null              // inventory schema: properties.model e.g. "gpt-4o" (Preview)
  channels: string[] | null           // inventory schema: properties.channels e.g. ["Teams","SharePoint"] (Preview)
  orchestration: string | null        // inventory schema: properties.orchestration "Classic"|"Generative" (Preview)
  createdIn: string | null            // inventory schema: properties.createdIn "Copilot Studio"|"Microsoft 365 Copilot Agent Builder"
  isCLIAgent: boolean | null          // inventory schema: properties.isCLIAgent — true = Modern, false = Classic, null = unknown
  harness?: string | null             // inventory schema: properties.harness, or derived value when not reported
  harnessDerived?: boolean            // true when harness was derived from isCLIAgent/model/createdIn
  authentication?: string | null      // inventory schema: properties.authentication "None"|"Microsoft Entra"|"Generic OAuth 2.0" (Preview)
  inventorySchemaName?: string | null // inventory schema: properties.schemaName
  inventoryIsManaged?: boolean | null // inventory schema: properties.isManaged (managed Dataverse solution)
  inventoryOwnerId?: string | null    // inventory schema: properties.ownerId
  inventoryCreatedBy?: string | null  // inventory schema: properties.createdBy
  inventoryLastPublishedAt?: string | null // inventory schema: properties.lastPublishedAt
  sharedWithViewersUserCount?: number | null    // inventory schema: properties.sharedWithViewers.userCount (Preview)
  sharedWithViewersGroupCount?: number | null   // inventory schema: properties.sharedWithViewers.groupCount (Preview)
  sharedWithViewersEntireTenant?: boolean | null // inventory schema: properties.sharedWithViewers.entireTenant (Preview)
  sharedWithEditorsUserCount?: number | null    // inventory schema: properties.sharedWithEditors.userCount (Preview)
  sharedWithEditorsGroupCount?: number | null   // inventory schema: properties.sharedWithEditors.groupCount (Preview)
  distinctConnectors?: number | null            // inventory schema: capabilitiesCounts.distinctPowerPlatformConnectors (Preview)
  distinctConnectorOps?: number | null          // inventory schema: capabilitiesCounts.distinctPowerPlatformConnectorsOperations (Preview)
  isWebSearchEnabledForKnowledge?: boolean | null // inventory schema: IsWebSearchEnabledForKnowledge (Preview)
  lastUsed?: string | null            // inventory last-used join
  environmentId: string
  environmentDisplayName: string
  instanceUrl: string
  /** conversationtranscript rows in the last 30 days; null when they could not be read. */
  transcriptCount30d: number | null
  /** True when the transcript read stopped early, so the count is a lower bound. */
  transcriptCountTruncated?: boolean
  transcriptsByDay: number[] | null  // 7 daily buckets, oldest → newest; null when unread
  // Branding (from Dataverse bot entity)
  iconbase64: string | null   // base64-encoded PNG icon (may be empty string when not set)
  accentcolor: string | null  // hex accent color e.g. "#0078D4"
}
