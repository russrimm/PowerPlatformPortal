/**
 * KQL builders for the Copilot Studio **tool and connector call report**.
 *
 * Source of truth
 * ---------------
 * Environment-level agent telemetry is exported to Application Insights as
 * OpenTelemetry spans in the `dependencies` table. Each agent turn is a trace
 * (`operation_Id`) rooted at an `InvokeAgent` span, with `ExecuteTool` and
 * `OutputMessages` spans nested beneath it.
 *
 * GenAI exports set native `type` and `target` to `GenAI`. Classify the span by
 * `gen_ai.operation.name`, then its documented `data` operation, then the legacy
 * span name. The GenAI category alone does not identify a tool call.
 *
 * `ExecuteTool` is the only event that carries tool/connector identity, so it is
 * the only authoritative answer to "which connector did which agent call, when".
 * The design-time view (bot components joined to connection references, see
 * `/api/power-platform/dataverse/agent-connector-report`) reports what an agent
 * is *configured* to use and deliberately carries no timestamps.
 *
 * Relevant `customDimensions` keys on an `ExecuteTool` span:
 *   gen_ai.tool.name       e.g. `workiqsharepoint:mcp_SharePointRemoteServer`
 *   gen_ai.tool.type       e.g. `MCP - Power Platform Connector`
 *   gen_ai.tool.call.id    tool invocation identifier
 *   gen_ai.agent.name      e.g. `MCS Agent`
 *   gen_ai.agent.id
 *   gen_ai.conversation.id
 *   gen_ai.request.model
 *   microsoft.channel.name e.g. `Copilot Studio Test Pane`
 *   env.id, user.email, error.type
 *
 * `gen_ai.tool.call.arguments` and `gen_ai.tool.call.result` are deliberately
 * never projected — they carry end-user payloads and this report is an
 * aggregate usage view, not a conversation inspector.
 *
 * Environment-level agent telemetry is a preview feature that works only for
 * managed environments and agents built with the standard harness, so an empty
 * result can mean export is not configured rather than that no tools ran.
 *
 * @see https://learn.microsoft.com/microsoft-copilot-studio/advanced-environment-level-agent-telemetry
 */

/** Test-pane traffic, excluded unless the caller opts in. */
export const TEST_PANE_CHANNEL = 'Copilot Studio Test Pane'

export interface ToolCallQueryOptions {
  /** Lookback window in days. */
  days: number
  /** Restrict to these `gen_ai.agent.name` values. Empty means all agents. */
  agents?: string[]
  /** Restrict to these `gen_ai.tool.name` values. Empty means all tools. */
  tools?: string[]
  /** Include `Copilot Studio Test Pane` traffic. Defaults to false. */
  includeTestData?: boolean
}

/**
 * Render a JS value as a KQL `dynamic(...)` literal.
 *
 * Kusto string literals use the same escape rules as JSON for the characters
 * that matter here (`"`, `\`, and control characters), so `JSON.stringify` is a
 * correct and injection-safe encoder. Callers must never interpolate raw user
 * input into KQL any other way.
 */
function kqlDynamic(values: string[]): string {
  return `dynamic(${JSON.stringify(values)})`
}

/** Clamp to a positive integer so it can be safely inlined into `ago()`. */
function safeDays(days: number): number {
  if (!Number.isFinite(days)) return 30
  const rounded = Math.floor(days)
  if (rounded < 1) return 1
  if (rounded > 365) return 365
  return rounded
}

/**
 * Share classification with the presence probe so semantic-only tool spans do
 * not produce report rows that the UI hides behind a "no spans" empty state.
 */
function agentSpanBase(days: number): string {
  return classifiedSpans(`| where timestamp > ago(${safeDays(days)}d)`)
}

function classifiedSpans(timeFilter: string): string {
  return `dependencies
${timeFilter}
| extend spanOperation = coalesce(
    tostring(customDimensions['gen_ai.operation.name']),
    iff(type =~ 'GenAI' and target =~ 'GenAI'
        and data in~ ('invoke_agent', 'execute_tool', 'output_messages'), data, ''),
    name)
| extend spanName = case(
    spanOperation in~ ('invoke_agent', 'InvokeAgent'), 'InvokeAgent',
    spanOperation in~ ('execute_tool', 'ExecuteTool'), 'ExecuteTool',
    spanOperation in~ ('output_messages', 'OutputMessages'), 'OutputMessages',
    '')`
}

/**
 * Shared prelude: filter to `ExecuteTool` spans in the window and project the
 * `gen_ai.*` dimensions into real columns.
 */
export function toolCallBase(options: ToolCallQueryOptions): string {
  const agents = options.agents?.filter(Boolean) ?? []
  const tools = options.tools?.filter(Boolean) ?? []

  const lines = [
    agentSpanBase(options.days),
    "| where spanName == 'ExecuteTool'",
    '| extend',
    "    agentName = tostring(customDimensions['gen_ai.agent.name']),",
    "    agentId = tostring(customDimensions['gen_ai.agent.id']),",
    "    toolName = tostring(customDimensions['gen_ai.tool.name']),",
    "    toolType = tostring(customDimensions['gen_ai.tool.type']),",
    "    conversationId = tostring(customDimensions['gen_ai.conversation.id']),",
    "    channel = tostring(customDimensions['microsoft.channel.name']),",
    "    environmentId = tostring(customDimensions['env.id']),",
    "    requestModel = tostring(customDimensions['gen_ai.request.model']),",
    "    userEmail = tostring(customDimensions['user.email']),",
    "    errorType = tostring(customDimensions['error.type'])",
    "| extend toolName = iff(isempty(toolName), '(unnamed tool)', toolName)",
    "| extend agentName = iff(isempty(agentName), '(unknown agent)', agentName)",
    "| extend toolType = iff(isempty(toolType), '(unspecified)', toolType)",
    // `success` surfaces as a bool in the classic dependencies schema but as a
    // string in some workspace-based exports. Normalising through tobool() keeps
    // the failure counters correct either way, and leaves an unparseable value
    // as null so it is counted as neither a success nor a failure.
    '| extend callSucceeded = tobool(success)',
  ]

  if (!options.includeTestData) {
    lines.push(`| where channel != ${JSON.stringify(TEST_PANE_CHANNEL)}`)
  }
  if (agents.length) {
    lines.push(`| where agentName in (${kqlDynamic(agents)})`)
  }
  if (tools.length) {
    lines.push(`| where toolName in (${kqlDynamic(tools)})`)
  }

  return lines.join('\n')
}

/**
 * Headline counters. `dependencies` is a sampled table, so call volume must use
 * `sum(itemCount)` rather than `count()`.
 */
export function kqlSummary(options: ToolCallQueryOptions): string {
  return `${toolCallBase(options)}
| summarize
    totalCalls = sum(itemCount),
    failedCalls = sumif(itemCount, callSucceeded == false),
    uniqueTools = dcount(toolName),
    uniqueAgents = dcount(agentName),
    uniqueConversations = dcount(conversationId),
    uniqueUsers = dcount(userEmail),
    avgDurationMs = avg(duration),
    p95DurationMs = percentile(duration, 95)
| extend failureRatePct = iff(totalCalls > 0, round(100.0 * failedCalls / totalCalls, 2), 0.0)`
}

/** Calls per day split by outcome, for the trend chart. */
export function kqlDailyVolume(options: ToolCallQueryOptions): string {
  return `${toolCallBase(options)}
| summarize
    calls = sum(itemCount),
    failed = sumif(itemCount, callSucceeded == false)
    by day = format_datetime(bin(timestamp, 1d), 'yyyy-MM-dd')
| extend succeeded = calls - failed
| order by day asc`
}

/**
 * Row limits for the ranked result sets. Each query asks for one row more than
 * the limit, so the caller can tell a set that is exactly full from one that
 * was cut off, and report the cut instead of presenting a subset as everything.
 */
export const TOOL_CALL_RESULT_LIMITS = {
  agentTool: 1000,
  toolLeaderboard: 200,
  agentLeaderboard: 200,
  recentMax: 1000,
  agentOptions: 500,
  toolOptions: 500,
} as const

/** Which ranked result sets hit their row limit; the rows beyond it were not returned. */
export interface ToolCallTruncation {
  agentTool: boolean
  toolLeaderboard: boolean
  agentLeaderboard: boolean
  recent: boolean
  agentOptions: boolean
  toolOptions: boolean
}

/** Which agent calls which tool, and when it last did so. */
export function kqlAgentToolMatrix(options: ToolCallQueryOptions): string {
  return `${toolCallBase(options)}
| summarize
    calls = sum(itemCount),
    failed = sumif(itemCount, callSucceeded == false),
    conversations = dcount(conversationId),
    p95DurationMs = percentile(duration, 95),
    firstCall = min(timestamp),
    lastCall = max(timestamp)
    by agentName, agentId, toolName, toolType
| extend failureRatePct = iff(calls > 0, round(100.0 * failed / calls, 2), 0.0)
| order by calls desc
| take ${TOOL_CALL_RESULT_LIMITS.agentTool + 1}`
}

/** Tool leaderboard across all agents. */
export function kqlToolLeaderboard(options: ToolCallQueryOptions): string {
  return `${toolCallBase(options)}
| summarize
    calls = sum(itemCount),
    failed = sumif(itemCount, callSucceeded == false),
    agents = dcount(agentName),
    conversations = dcount(conversationId),
    p95DurationMs = percentile(duration, 95),
    lastCall = max(timestamp)
    by toolName, toolType
| extend failureRatePct = iff(calls > 0, round(100.0 * failed / calls, 2), 0.0)
| order by calls desc
| take ${TOOL_CALL_RESULT_LIMITS.toolLeaderboard + 1}`
}

/** Per-agent rollup, including how many distinct tools the agent reaches for. */
export function kqlAgentLeaderboard(options: ToolCallQueryOptions): string {
  return `${toolCallBase(options)}
| summarize
    calls = sum(itemCount),
    failed = sumif(itemCount, callSucceeded == false),
    tools = dcount(toolName),
    conversations = dcount(conversationId),
    lastCall = max(timestamp)
    by agentName, agentId
| extend failureRatePct = iff(calls > 0, round(100.0 * failed / calls, 2), 0.0)
| order by calls desc
| take ${TOOL_CALL_RESULT_LIMITS.agentLeaderboard + 1}`
}

/** Hour-of-day x day-of-week heatmap describing *when* tools get called. */
export function kqlHourlyHeatmap(options: ToolCallQueryOptions): string {
  return `${toolCallBase(options)}
| summarize calls = sum(itemCount)
    by dayOfWeek = toint(dayofweek(timestamp) / 1d), hour = datetime_part('hour', timestamp)
| order by dayOfWeek asc, hour asc`
}

/** Grouping of calls by tool type (connector vs MCP vs agent flow, etc.). */
export function kqlToolTypeBreakdown(options: ToolCallQueryOptions): string {
  return `${toolCallBase(options)}
| summarize calls = sum(itemCount), tools = dcount(toolName) by toolType
| order by calls desc`
}

/**
 * Most recent individual invocations. Payload dimensions
 * (`gen_ai.tool.call.arguments` / `.result`) are intentionally not projected.
 * Returns one row beyond `limit` so the caller can report a cut-off list.
 */
export function kqlRecentCalls(options: ToolCallQueryOptions, limit = 200): string {
  const take = Math.min(Math.max(Math.floor(limit) || 200, 1), TOOL_CALL_RESULT_LIMITS.recentMax)
  return `${toolCallBase(options)}
| project
    timestamp,
    agentName,
    toolName,
    toolType,
    success,
    resultCode,
    errorType,
    durationMs = duration,
    channel,
    requestModel,
    conversationId,
    operation_Id
| order by timestamp desc
| take ${take + 1}`
}

/** Distinct agent names present in the window, for the filter control. */
export function kqlAgentOptions(days: number): string {
  return `${toolCallBase({ days, includeTestData: true })}
| distinct agentName
| order by agentName asc
| take ${TOOL_CALL_RESULT_LIMITS.agentOptions + 1}`
}

/** Distinct tool names present in the window, for the filter control. */
export function kqlToolOptions(days: number): string {
  return `${toolCallBase({ days, includeTestData: true })}
| distinct toolName
| order by toolName asc
| take ${TOOL_CALL_RESULT_LIMITS.toolOptions + 1}`
}

/**
 * Probe for recognized environment-level spans, using stable names for the UI.
 * An empty result cannot establish whether export is configured.
 */
export function kqlSpanPresence(days: number): string {
  return `${agentSpanBase(days)}
| where isnotempty(spanName)
| summarize spans = sum(itemCount) by name = spanName
| order by name asc`
}

export type ToolCallReportSection =
  | 'summary'
  | 'daily'
  | 'agentTool'
  | 'toolLeaderboard'
  | 'agentLeaderboard'
  | 'heatmap'
  | 'toolTypes'
  | 'recent'
  | 'presence'
  | 'filters'

/** Maximum spans returned for one conversation. */
export const CONVERSATION_SPAN_LIMIT = 500

const KQL_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/

/**
 * Every recognized agent span (`InvokeAgent`, `ExecuteTool`, `OutputMessages`)
 * for one conversation, for the Agent Debugger's measured-telemetry view.
 *
 * Tool arguments and results are deliberately not projected, matching the
 * aggregate report; the transcript already carries them under Dataverse
 * access control. `itemCount` is kept so the caller can tell when sampling
 * dropped spans.
 */
export function kqlConversationSpans(conversationId: string, fromIso: string, toIso: string): string {
  if (!KQL_DATETIME_RE.test(fromIso) || !KQL_DATETIME_RE.test(toIso)) {
    throw new Error('Span window bounds must be UTC ISO 8601 timestamps')
  }
  return `${classifiedSpans(`| where timestamp between (datetime(${fromIso}) .. datetime(${toIso}))`)}
| where isnotempty(spanName)
| where tostring(customDimensions['gen_ai.conversation.id']) == ${JSON.stringify(conversationId)}
| project
    timestamp,
    spanName,
    toolName = tostring(customDimensions['gen_ai.tool.name']),
    toolType = tostring(customDimensions['gen_ai.tool.type']),
    toolCallId = tostring(customDimensions['gen_ai.tool.call.id']),
    agentName = tostring(customDimensions['gen_ai.agent.name']),
    requestModel = tostring(customDimensions['gen_ai.request.model']),
    channel = tostring(customDimensions['microsoft.channel.name']),
    errorType = tostring(customDimensions['error.type']),
    durationMs = duration,
    callSucceeded = tobool(success),
    resultCode,
    operationId = operation_Id,
    spanId = id,
    parentSpanId = operation_ParentId,
    itemCount
| order by timestamp asc
| take ${CONVERSATION_SPAN_LIMIT + 1}`
}
