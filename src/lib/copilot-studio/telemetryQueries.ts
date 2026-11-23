/**
 * Catalog of Application Insights KQL reports for a Copilot Studio agent.
 *
 * Every query runs against the agent's own Application Insights resource
 * (resolved server-side from the agent's connection string), so none of them
 * filter on `cloud_RoleName` — the resource is already agent-scoped.
 *
 * See ./TELEMETRY-QUERIES-NOTICE for attribution and the upstream mapping.
 */

export type TelemetryChartType = 'line' | 'bar' | 'table'
export type TelemetryXKind = 'date' | 'category'
export type TelemetryAggregate = 'sum' | 'avg'

export interface TelemetryValueKey {
  key: string
  label: string
  color: string
  /** How the KPI card rolls this column up. Defaults to a name-based guess. */
  agg?: TelemetryAggregate
  /** Set false to keep the column out of the chart but still show a KPI card. */
  inChart?: boolean
}

export type TelemetryCategory =
  | 'Usage'
  | 'Performance'
  | 'Quality'
  | 'Engagement'
  | 'Dependencies & Tools'
  | 'Advanced'
  | 'Alerts'
  | 'Custom'

export interface TelemetryQueryDef {
  id: string
  label: string
  category: TelemetryCategory
  description: string
  chartType: TelemetryChartType
  xKey: string
  /** `date` formats the x axis as a short date. Defaults to `category`. */
  xKind?: TelemetryXKind
  valueKeys: TelemetryValueKey[]
  kql: (days: number) => string
}

/** Category order used by the query picker. */
export const TELEMETRY_CATEGORIES: TelemetryCategory[] = [
  'Usage',
  'Engagement',
  'Quality',
  'Performance',
  'Dependencies & Tools',
  'Advanced',
  'Alerts',
  'Custom',
]

// ─── Shared KQL fragments ─────────────────────────────────────────────────────

/**
 * Drops test-canvas traffic. Copilot Studio stamps `designMode` on every custom
 * event, but only when the agent is configured to log it, so rows missing the
 * dimension are kept rather than silently discarded.
 * https://learn.microsoft.com/microsoft-copilot-studio/advanced-bot-framework-composer-capture-telemetry
 */
const EXCLUDE_TEST = `| extend isDesignMode = tostring(customDimensions["designMode"])
| where isempty(isDesignMode) or tolower(isDesignMode) != "true"`

/**
 * Modern Copilot Studio agents emit TopicStart/TopicEnd with a `TopicName`
 * dimension; classic Bot Framework agents emit DialogStart/DialogComplete with
 * `dialogName`. Matching both keeps every report working across agent versions.
 */
const TOPIC_LABEL = `| extend Topic = coalesce(
    tostring(customDimensions["TopicName"]),
    tostring(customDimensions["dialogName"]),
    tostring(customDimensions["TopicId"]))`

const TOPIC_START_EVENTS = `"TopicStart", "DialogStart"`
const TOPIC_END_EVENTS = `"TopicEnd", "DialogComplete"`

/**
 * Message body. Copilot Studio documents `text` on activity events; the
 * GenerativeAnswers event uses `Message`. Both are only populated when
 * "Log conversation details" is enabled on the agent.
 */
const MESSAGE_TEXT = `| extend MessageText = coalesce(
    tostring(customDimensions["text"]),
    tostring(customDimensions["Message"]))`

/** Conversation key, falling back to the Bot Framework session id. */
const CONVERSATION_ID = `| extend ConvId = coalesce(
    tostring(customDimensions["conversationId"]),
    tostring(session_Id))`

// ─── Catalog ──────────────────────────────────────────────────────────────────

export const TELEMETRY_QUERIES: TelemetryQueryDef[] = [
  // ── Usage ───────────────────────────────────────────────────────────────────
  {
    id: 'session-volume',
    label: 'Daily Conversations',
    category: 'Usage',
    description: 'Distinct conversations per day (excludes test canvas).',
    chartType: 'line',
    xKey: 'Day',
    xKind: 'date',
    valueKeys: [{ key: 'Conversations', label: 'Conversations', color: '#0078d4' }],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where name == "BotMessageReceived"
${CONVERSATION_ID}
| where isnotempty(ConvId)
| summarize Conversations = dcount(ConvId) by Day = bin(timestamp, 1d)
| order by Day asc`,
  },
  {
    id: 'unique-users',
    label: 'Unique Users per Day',
    category: 'Usage',
    description:
      'Distinct users per day. Accurate only on authenticated channels — anonymous channels mint a new user ID per conversation.',
    chartType: 'line',
    xKey: 'Day',
    xKind: 'date',
    valueKeys: [{ key: 'Users', label: 'Unique Users', color: '#107c10' }],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where isnotempty(user_Id)
| summarize Users = dcount(user_Id) by Day = bin(timestamp, 1d)
| order by Day asc`,
  },
  {
    id: 'message-volume',
    label: 'Message Volume',
    category: 'Usage',
    description: 'User messages received vs. agent messages sent per day (excludes test canvas).',
    chartType: 'bar',
    xKey: 'Day',
    xKind: 'date',
    valueKeys: [
      { key: 'Received', label: 'Received', color: '#0078d4' },
      { key: 'Sent', label: 'Sent', color: '#0ea5e9' },
    ],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where name in ("BotMessageReceived", "BotMessageSend")
| summarize Received = countif(name == "BotMessageReceived"), Sent = countif(name == "BotMessageSend")
    by Day = bin(timestamp, 1d)
| order by Day asc`,
  },
  {
    id: 'daily-activity',
    label: 'Daily Activity Breakdown',
    category: 'Usage',
    description:
      'Users, events, messages, topic starts/ends and average message length per day — the full daily rollup.',
    chartType: 'table',
    xKey: 'Day',
    xKind: 'date',
    valueKeys: [
      { key: 'UniqueUsers', label: 'Unique Users', color: '#107c10' },
      { key: 'TotalEvents', label: 'Total Events', color: '#0078d4' },
      { key: 'AvgEventsPerUser', label: 'Events / User', color: '#8764b8', agg: 'avg' },
      { key: 'AvgMessageLength', label: 'Avg Message Length', color: '#f97316', agg: 'avg' },
    ],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
${MESSAGE_TEXT}
| summarize
    UniqueUsers = dcount(user_Id),
    TotalEvents = count(),
    UserMessages = countif(name == "BotMessageReceived"),
    BotMessages = countif(name == "BotMessageSend"),
    TopicStarts = countif(name in (${TOPIC_START_EVENTS})),
    TopicEnds = countif(name in (${TOPIC_END_EVENTS})),
    AvgMessageLength = avgif(strlen(MessageText), name == "BotMessageSend" and isnotempty(MessageText))
    by Day = bin(timestamp, 1d)
| extend
    AvgEventsPerUser = iff(UniqueUsers > 0, round(todouble(TotalEvents) / todouble(UniqueUsers), 2), 0.0),
    AvgMessageLength = round(AvgMessageLength, 2)
| order by Day asc
| project Day, UniqueUsers, TotalEvents, UserMessages, BotMessages, TopicStarts, TopicEnds, AvgEventsPerUser, AvgMessageLength`,
  },
  {
    id: 'peak-hours',
    label: 'Peak Usage Hours',
    category: 'Usage',
    description: 'Message and user distribution by hour of day (UTC) — use it for capacity planning.',
    chartType: 'bar',
    xKey: 'Hour',
    valueKeys: [
      { key: 'Messages', label: 'Messages', color: '#0078d4' },
      { key: 'Users', label: 'Unique Users', color: '#107c10' },
    ],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where name in ("BotMessageReceived", "BotMessageSend")
| summarize Messages = count(), Users = dcount(user_Id) by HourOfDay = hourofday(timestamp)
| order by HourOfDay asc
| project Hour = strcat(iff(HourOfDay < 10, "0", ""), tostring(HourOfDay), ":00"), Messages, Users`,
  },
  {
    id: 'user-retention',
    label: 'User Retention Mix',
    category: 'Usage',
    description: 'How many users came back, bucketed by the number of distinct days they were active.',
    chartType: 'bar',
    xKey: 'UserType',
    valueKeys: [{ key: 'Users', label: 'Users', color: '#8764b8' }],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where isnotempty(user_Id)
| summarize DaysActive = dcount(bin(timestamp, 1d)), Interactions = count() by user_Id
| extend Rank = case(DaysActive == 1, 1, DaysActive <= 3, 2, DaysActive <= 10, 3, 4)
| extend UserType = case(
    DaysActive == 1, "1 day active",
    DaysActive <= 3, "2-3 days active",
    DaysActive <= 10, "4-10 days active",
    "10+ days active")
| summarize Users = count(), Interactions = sum(Interactions) by UserType, Rank
| order by Rank asc
| project UserType, Users, Interactions`,
  },
  {
    id: 'channel-breakdown',
    label: 'Channel Breakdown',
    category: 'Usage',
    description: 'Message volume by publishing channel (Teams, Direct Line, web chat, and so on).',
    chartType: 'bar',
    xKey: 'Channel',
    valueKeys: [{ key: 'Messages', label: 'Messages', color: '#0ea5e9' }],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where name == "BotMessageReceived"
| extend Channel = tostring(customDimensions["channelId"])
| summarize Messages = count(), Users = dcount(user_Id) by Channel
| order by Messages desc`,
  },
  {
    id: 'locale-breakdown',
    label: 'Locale Breakdown',
    category: 'Usage',
    description: 'Message volume by the client locale reported on each activity.',
    chartType: 'bar',
    xKey: 'Locale',
    valueKeys: [{ key: 'Messages', label: 'Messages', color: '#0078d4' }],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| extend Locale = tostring(customDimensions["locale"])
| where isnotempty(Locale)
| summarize Messages = count(), Users = dcount(user_Id) by Locale
| order by Messages desc
| take 20`,
  },
  {
    id: 'agent-comparison',
    label: 'Agent Instance Comparison',
    category: 'Usage',
    description:
      'Side-by-side volume, users and topic completion per agent instance. Useful when several agents share one Application Insights resource.',
    chartType: 'table',
    xKey: 'Agent',
    valueKeys: [
      { key: 'TotalEvents', label: 'Total Events', color: '#0078d4' },
      { key: 'UniqueUsers', label: 'Unique Users', color: '#107c10' },
      { key: 'TopicCompletionRate', label: 'Topic Completion', color: '#8764b8', agg: 'avg' },
    ],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where isnotempty(cloud_RoleInstance)
| summarize
    TotalEvents = count(),
    BotMessages = countif(name == "BotMessageSend"),
    TopicStarts = countif(name in (${TOPIC_START_EVENTS})),
    TopicEnds = countif(name in (${TOPIC_END_EVENTS})),
    UniqueUsers = dcount(user_Id),
    FirstEvent = min(timestamp),
    LastEvent = max(timestamp)
    by Agent = cloud_RoleInstance
| extend
    AvgEventsPerUser = iff(UniqueUsers > 0, round(todouble(TotalEvents) / todouble(UniqueUsers), 2), 0.0),
    TopicCompletionRate = iff(TopicStarts > 0, round(todouble(TopicEnds) / todouble(TopicStarts) * 100, 2), 0.0)
| order by TotalEvents desc
| project Agent, TotalEvents, UniqueUsers, BotMessages, TopicStarts, TopicEnds, TopicCompletionRate, AvgEventsPerUser, FirstEvent, LastEvent`,
  },

  // ── Engagement ──────────────────────────────────────────────────────────────
  {
    id: 'top-topics',
    label: 'Top Topics',
    category: 'Engagement',
    description: 'Most frequently triggered topics (matches both modern and classic agents).',
    chartType: 'bar',
    xKey: 'Topic',
    valueKeys: [{ key: 'Count', label: 'Triggers', color: '#8764b8' }],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where name in (${TOPIC_START_EVENTS})
${TOPIC_LABEL}
| where isnotempty(Topic)
| summarize Count = count() by Topic
| order by Count desc
| take 15`,
  },
  {
    id: 'topic-completion',
    label: 'Topic Completion Rates',
    category: 'Engagement',
    description: 'Started, completed, cancelled and failed counts per topic, with a completion rate.',
    chartType: 'table',
    xKey: 'Topic',
    valueKeys: [
      { key: 'Started', label: 'Started', color: '#0078d4' },
      { key: 'Completed', label: 'Completed', color: '#107c10' },
      { key: 'Cancelled', label: 'Cancelled', color: '#f97316' },
      { key: 'Failed', label: 'Failed', color: '#c50f1f' },
      { key: 'CompletionRate', label: 'Completion', color: '#8764b8', agg: 'avg' },
    ],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where name in (${TOPIC_START_EVENTS}, ${TOPIC_END_EVENTS}, "DialogCancel", "DialogFail")
${TOPIC_LABEL}
| where isnotempty(Topic)
| summarize
    Started = countif(name in (${TOPIC_START_EVENTS})),
    Completed = countif(name in (${TOPIC_END_EVENTS})),
    Cancelled = countif(name == "DialogCancel"),
    Failed = countif(name == "DialogFail")
    by Topic
| where Started > 0
| extend CompletionRate = round(todouble(Completed) / todouble(Started) * 100, 1)
| order by Started desc
| take 20`,
  },
  {
    id: 'escalations',
    label: 'Escalations to Human',
    category: 'Engagement',
    description: 'Daily count of topics whose name suggests a handoff to a human agent.',
    chartType: 'bar',
    xKey: 'Day',
    xKind: 'date',
    valueKeys: [{ key: 'Count', label: 'Escalations', color: '#f97316' }],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where name in (${TOPIC_START_EVENTS})
${TOPIC_LABEL}
| where tolower(Topic) contains "escalat" or tolower(Topic) contains "human" or tolower(Topic) contains "handoff"
| summarize Count = count() by Day = bin(timestamp, 1d)
| order by Day asc`,
  },
  {
    id: 'generative-answers',
    label: 'Generative Answers',
    category: 'Engagement',
    description: 'Daily generative answer volume and the share that returned an answer.',
    chartType: 'line',
    xKey: 'Day',
    xKind: 'date',
    valueKeys: [
      { key: 'Total', label: 'Attempts', color: '#0078d4' },
      { key: 'AnswerRate', label: 'Answer Rate', color: '#107c10', agg: 'avg' },
    ],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where name in ("GenerativeAnswers", "GenerativeAnswerResult")
| extend
    ResultText = tolower(coalesce(tostring(customDimensions["Result"]), tostring(customDimensions["result"]))),
    HasAnswerFlag = tolower(tostring(customDimensions["hasAnswer"]))
| extend IsAnswered = iff(
    isnotempty(HasAnswerFlag),
    HasAnswerFlag == "true",
    ResultText in ("success", "succeeded", "answered"))
| summarize Total = count(), Answered = countif(IsAnswered) by Day = bin(timestamp, 1d)
| extend AnswerRate = iff(Total > 0, round(todouble(Answered) / todouble(Total) * 100, 1), 0.0)
| order by Day asc`,
  },
  {
    id: 'unrecognized-inputs',
    label: 'Unanswered Questions',
    category: 'Engagement',
    description: 'Generative answer attempts that returned nothing — the backlog for knowledge tuning.',
    chartType: 'bar',
    xKey: 'Day',
    xKind: 'date',
    valueKeys: [{ key: 'Count', label: 'No Answer', color: '#c50f1f' }],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where name in ("GenerativeAnswers", "GenerativeAnswerResult")
| extend
    ResultText = tolower(coalesce(tostring(customDimensions["Result"]), tostring(customDimensions["result"]))),
    HasAnswerFlag = tolower(tostring(customDimensions["hasAnswer"]))
| extend IsAnswered = iff(
    isnotempty(HasAnswerFlag),
    HasAnswerFlag == "true",
    ResultText in ("success", "succeeded", "answered"))
| where IsAnswered == false
| summarize Count = count() by Day = bin(timestamp, 1d)
| order by Day asc`,
  },
  {
    id: 'user-engagement',
    label: 'User Engagement Levels',
    category: 'Engagement',
    description:
      'Per-user interaction totals, active days and an engagement band. Top 100 users by interaction count.',
    chartType: 'table',
    xKey: 'UserId',
    valueKeys: [
      { key: 'Interactions', label: 'Interactions', color: '#0078d4' },
      { key: 'DaysActive', label: 'Days Active', color: '#107c10' },
      { key: 'AvgPerDay', label: 'Interactions / Day', color: '#8764b8', agg: 'avg' },
    ],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where isnotempty(user_Id)
| summarize
    Interactions = count(),
    BotMessages = countif(name == "BotMessageSend"),
    TopicStarts = countif(name in (${TOPIC_START_EVENTS})),
    DaysActive = dcount(bin(timestamp, 1d)),
    FirstSeen = min(timestamp),
    LastSeen = max(timestamp)
    by UserId = user_Id
| extend AvgPerDay = iff(DaysActive > 0, round(todouble(Interactions) / todouble(DaysActive), 2), 0.0)
| extend EngagementLevel = case(
    Interactions >= 50 and DaysActive >= 7, "High",
    Interactions >= 20 and DaysActive >= 3, "Medium",
    Interactions >= 5, "Low",
    "Minimal")
| order by Interactions desc
| take 100
| project UserId, EngagementLevel, Interactions, BotMessages, TopicStarts, DaysActive, AvgPerDay, FirstSeen, LastSeen`,
  },
  {
    id: 'conversation-length',
    label: 'Conversation Length Distribution',
    category: 'Engagement',
    description: 'Conversations bucketed by message count, with the average duration of each bucket.',
    chartType: 'bar',
    xKey: 'LengthBand',
    valueKeys: [
      { key: 'Conversations', label: 'Conversations', color: '#0078d4' },
      { key: 'AvgDurationMin', label: 'Avg Duration (min)', color: '#f97316', agg: 'avg', inChart: false },
    ],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where name in ("BotMessageReceived", "BotMessageSend")
${CONVERSATION_ID}
| where isnotempty(ConvId)
| summarize Messages = count(), ConvStart = min(timestamp), ConvEnd = max(timestamp) by ConvId
| extend DurationMin = round(todouble(datetime_diff('second', ConvEnd, ConvStart)) / 60.0, 2)
| extend Rank = case(Messages == 1, 1, Messages <= 5, 2, Messages <= 15, 3, Messages <= 30, 4, 5)
| extend LengthBand = case(
    Messages == 1, "1 message",
    Messages <= 5, "2-5 messages",
    Messages <= 15, "6-15 messages",
    Messages <= 30, "16-30 messages",
    "30+ messages")
| summarize
    Conversations = count(),
    AvgMessages = round(avg(Messages), 2),
    AvgDurationMin = round(avg(DurationMin), 2)
    by LengthBand, Rank
| order by Rank asc
| project LengthBand, Conversations, AvgMessages, AvgDurationMin`,
  },

  // ── Quality ─────────────────────────────────────────────────────────────────
  {
    id: 'conversation-quality',
    label: 'Conversation Quality',
    category: 'Quality',
    description:
      'Daily message volume, messages per user and the share of agent messages that carried text. Text requires "Log conversation details".',
    chartType: 'line',
    xKey: 'Day',
    xKind: 'date',
    valueKeys: [
      { key: 'Messages', label: 'Agent Messages', color: '#0078d4' },
      { key: 'Users', label: 'Unique Users', color: '#107c10' },
      { key: 'AvgPerUser', label: 'Messages / User', color: '#8764b8', agg: 'avg', inChart: false },
      { key: 'TextRate', label: 'With Text', color: '#f97316', agg: 'avg', inChart: false },
    ],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where name == "BotMessageSend"
${MESSAGE_TEXT}
| summarize Messages = count(), Users = dcount(user_Id), WithText = countif(isnotempty(MessageText))
    by Day = bin(timestamp, 1d)
| extend
    AvgPerUser = iff(Users > 0, round(todouble(Messages) / todouble(Users), 2), 0.0),
    TextRate = iff(Messages > 0, round(todouble(WithText) / todouble(Messages) * 100, 1), 0.0)
| order by Day asc
| project Day, Messages, Users, AvgPerUser, TextRate`,
  },
  {
    id: 'dialog-errors',
    label: 'Failure Events per Day',
    category: 'Quality',
    description: 'Daily count of failed topics and waterfall steps (excludes test canvas).',
    chartType: 'bar',
    xKey: 'Day',
    xKind: 'date',
    valueKeys: [{ key: 'Errors', label: 'Errors', color: '#c50f1f' }],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where name in ("DialogFail", "WaterfallFail", "TopicFail")
| summarize Errors = count() by Day = bin(timestamp, 1d)
| order by Day asc`,
  },
  {
    id: 'failed-events',
    label: 'Failure Event Breakdown',
    category: 'Quality',
    description:
      'Custom events whose name or message text looks like a failure, grouped by event name.',
    chartType: 'table',
    xKey: 'EventName',
    valueKeys: [
      { key: 'Failures', label: 'Failures', color: '#c50f1f' },
      { key: 'AffectedUsers', label: 'Affected Users', color: '#f97316' },
    ],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
${MESSAGE_TEXT}
| where name contains "error" or name contains "fail" or name contains "exception"
    or MessageText contains "error" or MessageText contains "sorry"
| summarize
    Failures = count(),
    AffectedUsers = dcount(user_Id),
    FirstSeen = min(timestamp),
    LastSeen = max(timestamp)
    by EventName = name
| order by Failures desc
| take 25`,
  },
  {
    id: 'exception-analysis',
    label: 'Top Exceptions',
    category: 'Quality',
    description: 'Exceptions raised by the agent, grouped by type and problem ID, with a sample message.',
    chartType: 'table',
    xKey: 'ErrorType',
    valueKeys: [
      { key: 'Errors', label: 'Exceptions', color: '#c50f1f' },
      { key: 'AffectedSessions', label: 'Affected Sessions', color: '#f97316' },
    ],
    kql: (days) => `exceptions
| where timestamp > ago(${days}d)
| summarize
    Errors = count(),
    AffectedSessions = dcount(session_Id),
    FirstSeen = min(timestamp),
    LastSeen = max(timestamp),
    SampleMessage = take_any(outerMessage)
    by ErrorType = type, ProblemId = problemId
| order by Errors desc
| take 50`,
  },

  // ── Performance ─────────────────────────────────────────────────────────────
  {
    id: 'response-latency',
    label: 'Response Latency Percentiles',
    category: 'Performance',
    description:
      'Daily P50/P95/P99 latency across the agent\u2019s dependency calls. Requires dependency telemetry in this resource.',
    chartType: 'line',
    xKey: 'Day',
    xKind: 'date',
    valueKeys: [
      { key: 'P50Ms', label: 'P50 (ms)', color: '#107c10', agg: 'avg' },
      { key: 'P95Ms', label: 'P95 (ms)', color: '#f97316', agg: 'avg' },
      { key: 'P99Ms', label: 'P99 (ms)', color: '#c50f1f', agg: 'avg' },
      { key: 'Calls', label: 'Calls', color: '#0078d4', inChart: false },
    ],
    kql: (days) => `dependencies
| where timestamp > ago(${days}d)
| summarize
    Calls = count(),
    AvgMs = round(avg(duration), 1),
    P50Ms = round(percentile(duration, 50), 1),
    P95Ms = round(percentile(duration, 95), 1),
    P99Ms = round(percentile(duration, 99), 1)
    by Day = bin(timestamp, 1d)
| order by Day asc
| project Day, Calls, AvgMs, P50Ms, P95Ms, P99Ms`,
  },
  {
    id: 'latency-by-operation',
    label: 'Latency by Operation',
    category: 'Performance',
    description: 'Average and P95 latency per dependency operation — shows which call is the bottleneck.',
    chartType: 'bar',
    xKey: 'Operation',
    valueKeys: [
      { key: 'AvgMs', label: 'Avg (ms)', color: '#0078d4', agg: 'avg' },
      { key: 'P95Ms', label: 'P95 (ms)', color: '#f97316', agg: 'avg' },
    ],
    kql: (days) => `dependencies
| where timestamp > ago(${days}d)
| summarize
    Calls = count(),
    AvgMs = round(avg(duration), 1),
    P95Ms = round(percentile(duration, 95), 1)
    by Operation = name
| order by P95Ms desc
| take 20`,
  },

  // ── Dependencies & Tools ────────────────────────────────────────────────────
  {
    id: 'dependency-health',
    label: 'Dependency Health',
    category: 'Dependencies & Tools',
    description: 'Call volume, success rate and latency for every downstream connector, tool or API.',
    chartType: 'table',
    xKey: 'Operation',
    valueKeys: [
      { key: 'Calls', label: 'Calls', color: '#0078d4' },
      { key: 'SuccessRate', label: 'Success Rate', color: '#107c10', agg: 'avg' },
      { key: 'Failed', label: 'Failed', color: '#c50f1f' },
    ],
    kql: (days) => `dependencies
| where timestamp > ago(${days}d)
| summarize
    Calls = count(),
    Failed = countif(success == false),
    AvgMs = round(avg(duration), 1),
    P95Ms = round(percentile(duration, 95), 1)
    by Operation = name, Type = type, Target = target
| extend SuccessRate = iff(Calls > 0, round(todouble(Calls - Failed) / todouble(Calls) * 100, 2), 0.0)
| order by Failed desc, AvgMs desc
| take 50
| project Operation, Type, Target, Calls, SuccessRate, Failed, AvgMs, P95Ms`,
  },
  {
    id: 'slow-dependencies',
    label: 'Slowest Dependency Calls',
    category: 'Dependencies & Tools',
    description: 'Individual dependency calls that took longer than two seconds, slowest first.',
    chartType: 'table',
    xKey: 'Operation',
    valueKeys: [{ key: 'DurationSec', label: 'Duration (s)', color: '#f97316', agg: 'avg' }],
    kql: (days) => `dependencies
| where timestamp > ago(${days}d)
| where duration > 2000
| project
    Timestamp = timestamp,
    Operation = name,
    Type = type,
    Target = target,
    DurationSec = round(duration / 1000.0, 2),
    Success = success,
    ResultCode = resultCode
| order by DurationSec desc
| take 100`,
  },
  {
    id: 'dependency-failures',
    label: 'Dependency Failures',
    category: 'Dependencies & Tools',
    description: 'Failed downstream calls grouped by operation, with the result codes that came back.',
    chartType: 'table',
    xKey: 'Operation',
    valueKeys: [{ key: 'Failures', label: 'Failures', color: '#c50f1f' }],
    kql: (days) => `dependencies
| where timestamp > ago(${days}d)
| where success == false
| summarize
    Failures = count(),
    FirstFailure = min(timestamp),
    LastFailure = max(timestamp),
    ResultCodes = make_set(resultCode, 5)
    by Operation = name, Type = type, Target = target
| extend ResultCodes = strcat_array(ResultCodes, ", ")
| order by Failures desc
| take 50
| project Operation, Type, Target, Failures, ResultCodes, FirstFailure, LastFailure`,
  },

  // ── Advanced ────────────────────────────────────────────────────────────────
  {
    id: 'conversation-flow',
    label: 'Conversation Flow Transitions',
    category: 'Advanced',
    description:
      'Which event most often follows which, within the same conversation — a map of how users move through the agent.',
    chartType: 'table',
    xKey: 'FromEvent',
    valueKeys: [
      { key: 'Transitions', label: 'Transitions', color: '#8764b8' },
      { key: 'Conversations', label: 'Conversations', color: '#0078d4' },
    ],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
${CONVERSATION_ID}
| where isnotempty(name) and isnotempty(ConvId)
| order by ConvId asc, timestamp asc
| extend PrevEvent = prev(name, 1), PrevConv = prev(ConvId, 1)
| where ConvId == PrevConv and name != PrevEvent
| summarize Transitions = count(), Conversations = dcount(ConvId) by FromEvent = PrevEvent, ToEvent = name
| where Transitions > 5
| order by Transitions desc
| take 50`,
  },
  {
    id: 'message-patterns',
    label: 'User Message Patterns',
    category: 'Advanced',
    description:
      'Daily length, word count and question/greeting share of inbound user messages. Requires "Log conversation details".',
    chartType: 'line',
    xKey: 'Day',
    xKind: 'date',
    valueKeys: [
      { key: 'AvgLength', label: 'Avg Length', color: '#0078d4', agg: 'avg' },
      { key: 'AvgWords', label: 'Avg Words', color: '#107c10', agg: 'avg' },
      { key: 'QuestionRate', label: 'Questions', color: '#8764b8', agg: 'avg', inChart: false },
      { key: 'GreetingRate', label: 'Greetings', color: '#f97316', agg: 'avg', inChart: false },
    ],
    kql: (days) => `customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| where name == "BotMessageReceived"
${MESSAGE_TEXT}
| where isnotempty(MessageText)
| extend Len = strlen(MessageText), Words = array_length(split(MessageText, " "))
| extend
    IsQuestion = MessageText contains "?" or MessageText contains "how" or MessageText contains "what" or MessageText contains "why",
    IsGreeting = MessageText contains "hello" or MessageText contains "hi " or MessageText contains "hey"
| summarize
    Messages = count(),
    Users = dcount(user_Id),
    AvgLength = round(avg(Len), 1),
    AvgWords = round(avg(Words), 1),
    Questions = countif(IsQuestion),
    Greetings = countif(IsGreeting)
    by Day = bin(timestamp, 1d)
| extend
    QuestionRate = iff(Messages > 0, round(todouble(Questions) / todouble(Messages) * 100, 1), 0.0),
    GreetingRate = iff(Messages > 0, round(todouble(Greetings) / todouble(Messages) * 100, 1), 0.0)
| order by Day asc
| project Day, Messages, Users, AvgLength, AvgWords, QuestionRate, GreetingRate`,
  },

  // ── Alerts ──────────────────────────────────────────────────────────────────
  {
    id: 'alert-high-error-rate',
    label: 'Alert: Error Rate Spikes',
    category: 'Alerts',
    description: 'Hourly windows in the selected range where exceptions exceeded 10, with a severity band.',
    chartType: 'table',
    xKey: 'Hour',
    xKind: 'date',
    valueKeys: [{ key: 'Exceptions', label: 'Exceptions', color: '#c50f1f' }],
    kql: (days) => `let _errorThreshold = 10;
exceptions
| where timestamp > ago(${days}d)
| summarize Exceptions = count(), ErrorTypes = dcount(type), AffectedSessions = dcount(session_Id)
    by Hour = bin(timestamp, 1h)
| where Exceptions > _errorThreshold
| extend Severity = case(Exceptions >= 50, "Critical", Exceptions >= 25, "High", "Medium")
| order by Hour desc
| take 100
| project Hour, Exceptions, ErrorTypes, AffectedSessions, Threshold = _errorThreshold, Severity`,
  },
  {
    id: 'alert-low-activity',
    label: 'Alert: Activity Drops',
    category: 'Alerts',
    description:
      'Days where event volume fell more than 50% below the average for the selected range — catches an agent that quietly stopped answering.',
    chartType: 'table',
    xKey: 'Day',
    xKind: 'date',
    valueKeys: [
      { key: 'Events', label: 'Events', color: '#0078d4' },
      { key: 'DropPercent', label: 'Drop', color: '#c50f1f', agg: 'avg' },
    ],
    kql: (days) => `let _dropThreshold = 50.0;
let daily = customEvents
| where timestamp > ago(${days}d)
${EXCLUDE_TEST}
| summarize Events = count() by Day = bin(timestamp, 1d);
let baseline = toscalar(daily | summarize avg(Events));
daily
| extend BaselineAvg = round(baseline, 1)
| extend DropPercent = iff(baseline > 0, round((baseline - todouble(Events)) / baseline * 100, 1), 0.0)
| where DropPercent > _dropThreshold
| extend Severity = case(DropPercent >= 80, "Critical", DropPercent >= 65, "High", "Medium")
| order by Day desc
| project Day, Events, BaselineAvg, DropPercent, Severity`,
  },
  {
    id: 'alert-dependency-failures',
    label: 'Alert: Dependency Failure Rate',
    category: 'Alerts',
    description:
      'Dependencies whose failure rate exceeded 20%, or that failed at least 10 times, over the selected range.',
    chartType: 'table',
    xKey: 'Operation',
    valueKeys: [
      { key: 'Failed', label: 'Failed Calls', color: '#c50f1f' },
      { key: 'FailureRate', label: 'Failure Rate', color: '#f97316', agg: 'avg' },
    ],
    kql: (days) => `let _failureRateThreshold = 20.0;
let _failureCountThreshold = 10;
dependencies
| where timestamp > ago(${days}d)
| summarize Calls = count(), Failed = countif(success == false) by Operation = name, Type = type
| extend FailureRate = iff(Calls > 0, round(todouble(Failed) / todouble(Calls) * 100, 2), 0.0)
| where FailureRate > _failureRateThreshold or Failed >= _failureCountThreshold
| extend Severity = case(
    FailureRate >= 50 or Failed >= 50, "Critical",
    FailureRate >= 35 or Failed >= 25, "High",
    "Medium")
| order by FailureRate desc
| take 50
| project Operation, Type, Calls, Failed, FailureRate, Severity`,
  },

  // ── Custom ──────────────────────────────────────────────────────────────────
  {
    id: 'custom-kql',
    label: 'Custom KQL',
    category: 'Custom',
    description: 'Write your own KQL query.',
    chartType: 'table',
    xKey: '',
    valueKeys: [],
    kql: () => `// Write your KQL query here.
// Copilot Studio custom event names: TopicStart, TopicEnd, BotMessageReceived,
// BotMessageSend, Action, GenerativeAnswers, plus any custom telemetry events.
// Documented customDimensions: type, channelId, fromId, fromName, locale,
// recipientId, recipientName, text, designMode, TopicName, TopicId, Kind.
//
// Tip: add the lines below to exclude test canvas conversations:
//   | extend isDesignMode = tostring(customDimensions["designMode"])
//   | where isempty(isDesignMode) or tolower(isDesignMode) != "true"
customEvents
| where timestamp > ago(7d)
| extend isDesignMode = tostring(customDimensions["designMode"])
| where isempty(isDesignMode) or tolower(isDesignMode) != "true"
| take 20`,
  },
]

/** Default report shown when the panel first mounts. */
export const DEFAULT_TELEMETRY_QUERY_ID = 'session-volume'

export function getTelemetryQuery(id: string): TelemetryQueryDef {
  return TELEMETRY_QUERIES.find((q) => q.id === id) ?? TELEMETRY_QUERIES[0]
}

/** Queries grouped for an `optgroup`-based picker, in `TELEMETRY_CATEGORIES` order. */
export function groupTelemetryQueries(): { category: TelemetryCategory; queries: TelemetryQueryDef[] }[] {
  return TELEMETRY_CATEGORIES.map((category) => ({
    category,
    queries: TELEMETRY_QUERIES.filter((q) => q.category === category),
  })).filter((group) => group.queries.length > 0)
}

/**
 * How a KPI card rolls a column up. Explicit `agg` wins; otherwise anything that
 * reads like a rate or a latency is averaged rather than summed.
 */
export function resolveAggregate(valueKey: TelemetryValueKey): TelemetryAggregate {
  if (valueKey.agg) return valueKey.agg
  return /rate|confidence|percent|avg|p50|p95|p99|latency|duration|ms\b/i.test(valueKey.key) ? 'avg' : 'sum'
}

/** True when the KPI card should render the value as a percentage. */
export function isPercentageKey(key: string): boolean {
  return /rate|percent|%/i.test(key)
}
