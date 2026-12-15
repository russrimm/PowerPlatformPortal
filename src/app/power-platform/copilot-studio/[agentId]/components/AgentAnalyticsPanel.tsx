'use client'

import { InformationCircleIcon } from '@heroicons/react/24/outline'
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
  LineChart,
  Line,
} from 'recharts'
import type {
  AgentAnalytics,
  Recommendation,
  SessionOutcome,
  CitationStat,
  TranscriptRetention,
  TranscriptSampling,
} from '@/types/agentAnalytics'
import DateTime from '@/app/components/DateTime'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { describeTranscriptCoverage, emptyWindowReasons } from './coverageText'

interface ChartTooltipPayload {
  name?: string
  value?: number | string
  color?: string
  dataKey?: string | number
  payload?: Record<string, unknown>
}

interface ChartTooltipProps {
  active?: boolean
  label?: string | number
  payload?: ChartTooltipPayload[]
}

// ─── Color palette ───────────────────────────────────────────────────────────
const COLOR = {
  resolved: '#107c10',
  abandoned: '#c50f1f',
  unengaged: '#8764b8',
  sessions: '#0078d4',
  warning: '#f97316',
  info: '#0ea5e9',
}

const OUTCOME_COLORS: Record<SessionOutcome, string> = {
  resolved: COLOR.resolved,
  escalated: COLOR.warning,
  abandoned: COLOR.abandoned,
  unengaged: COLOR.unengaged,
}

const TOOLTIP_CURSOR = { fill: 'rgba(255,255,255,0.05)' }

const EXPLANATIONS = {
  totalSessions: 'Conversations (sessions) found for this agent in the selected window. A conversation that resumes after 30 minutes of inactivity is a new session, and a transcript split across several Dataverse rows is counted once.',
  resolutionRate: 'Percentage of sessions that Copilot Studio recorded as resolved (SessionInfo outcome). Sessions without that record fall back to a rule: the agent replied after the last user message.',
  abandonRate: 'Percentage of sessions recorded as abandoned (SessionInfo outcome), or, without that record, where the user spoke last or the agent never replied.',
  avgDuration: 'Average elapsed time from the first message to the last message in sessions that have valid timestamps.',
  avgResponse: 'Average time between a user message and the next bot reply, measured to the millisecond when the transcript carries timestampMs. Gaps over ten minutes are excluded as likely inactive sessions.',
  conversationOutcomes: 'Daily breakdown of resolved, escalated, abandoned, and unengaged sessions over the last 30 days, by the UTC day the conversation started.',
  outcomeSplit: 'Share of all sessions by outcome classification for the selected analytics window.',
  conversationDepth: 'Number of sessions grouped by how many user messages were sent in the conversation.',
  peakHours: 'Number of sessions started in each UTC hour. Use this to spot the busiest support windows.',
  responseTrend: 'Daily average bot response latency, measured in seconds from user message to next bot reply.',
  citations: 'Most frequently cited Gen-AI sources, deduplicated by URL when available and otherwise by title.',
  // ── New monitoring widgets ────────────────────────────────────────────────
  health: 'Transcript-table health and metadata signals derived directly from the conversationtranscript Dataverse rows.',
  csat: 'Average customer-satisfaction score from CSATSurveyResponse activity events.',
  prr: 'Percentage of post-resolution "did this answer your question?" prompts where the user answered yes.',
  channelMix: 'Sessions per channel (Teams, DirectLine, telephony, etc.) with per-channel resolution rate.',
  topics: 'Top topics triggered by IntentRecognition, with mean confidence score where available.',
  redirects: 'Topic-to-topic jumps from DialogRedirect activities — high counts often indicate misrouting.',
  errors: 'DialogErrorDetail events surfaced from channelData, grouped by the topic that raised them.',
  nodeLatency: 'Average node execution time from enhanced-transcript nodeTraceData (only populated when "Enhance transcripts" is enabled in agent settings).',
  // ── Drill-down list parity (Copilot Studio Analytics) ─────────────────────
  satisfaction: 'Drill-down "Satisfaction" filter bucketing: Satisfied (4–5), Neutral (3), Dissatisfied (1–2).',
  outcomeReason: 'Drill-down "Outcome reason" — additional context behind the session outcome (e.g., System error, Resolved implied).',
  reactions: 'Thumbs up / thumbs down reactions across all messages — same data as the Copilot Studio Reactions drill-down list.',
  comments: 'User free-text comments paired with thumbs reactions or CSAT responses (Copilot Studio Comments drill-down list). Retention: 28 days.',
  answered: 'Drill-down "Status" filter: share of user questions the bot replied to with non-empty text.',
  // ── Power Apps doc-parity ─────────────────────────────────────────────────
  uniqueUsers: 'Distinct end-users derived from the hashed `from.id` field per the Power Apps transcript doc ("the system hashes the ID before writing the ID to the transcript").',
  locale: 'Locale mix from `ConversationInfo` activities (per the Power Apps transcript doc).',
  variables: 'Variables captured via `VariableAssignment` events — the Power Apps transcript doc recommends parsing variables to slice analytics.',
  // ── Quality signals ───────────────────────────────────────────────────────
  escalated: 'Sessions Copilot Studio recorded as escalated (SessionInfo outcome), or that handed off to a person with a handoff event. Escalations are not counted as resolved.',
  notUnderstood: 'Sessions with at least one UnknownIntent event or fallback topic: the agent did not understand the user. Turns are user messages.',
  signedIn: 'Sessions where a user activity carried an Entra object ID. Sessions without one are anonymous, or come from a channel that does not report it.',
  toolCalls: 'Calls to tools, connectors, flows, MCP servers, prompts, code, and other agents, from DynamicPlanStepTriggered and DynamicPlanStepFinished events. A call is failed only when its finish event reported a failure.',
  knowledge: 'Knowledge searches from search trace events. Only searches whose trace reported a result count can be called empty; the rest are unknown, not zero.',
  systemErrors: 'ErrorCode and error trace events, grouped by error code. Dialog errors from channelData are listed separately.',
} as const

// ─── Sub-components ───────────────────────────────────────────────────────────

function ExplanationTooltip({ text }: { text: string }) {
  return (
    <span className="relative inline-flex shrink-0 group">
      <button
        type="button"
        className="inline-flex h-4 w-4 items-center justify-center rounded-full text-(--portal-standard-muted) transition-colors hover:text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500/60"
        aria-label={text}
        title={text}
      >
        <InformationCircleIcon className="h-4 w-4" aria-hidden="true" />
      </button>
      <span className="pointer-events-none absolute left-1/2 top-6 z-30 hidden w-72 -translate-x-1/2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-normal leading-relaxed text-slate-200 shadow-xl group-hover:block group-focus-within:block">
        {text}
      </span>
    </span>
  )
}

function MetricTitle({ children, explanation }: { children: React.ReactNode; explanation: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <span>{children}</span>
      <ExplanationTooltip text={explanation} />
    </div>
  )
}

function ChartHeader({ title, explanation }: { title: string; explanation: string }) {
  return (
    <h2 className="text-sm font-semibold text-(--portal-standard-text)">
      <MetricTitle explanation={explanation}>{title}</MetricTitle>
    </h2>
  )
}

function formatTooltipValue(value: number | string | undefined): string {
  if (typeof value === 'number') return Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 2 })
  return value ?? '—'
}

function MetricChartTooltip({ active, payload, label, explanation }: ChartTooltipProps & { explanation: string }) {
  if (!active || !payload?.length) return null

  return (
    <div className="max-w-xs rounded-lg border border-(--portal-chart-tooltip-border) bg-(--portal-chart-tooltip-bg) px-3 py-2 text-xs text-(--portal-chart-tooltip-text) shadow-xl">
      {label != null && <p className="mb-1 text-(--portal-chart-tooltip-label)">{label}</p>}
      <div className="space-y-1">
        {payload.map((item, index) => {
          const name = item.name ?? String(item.dataKey ?? 'Value')
          const key = `${name}-${index}`
          return (
            <p key={key} className="flex items-center justify-between gap-4 font-medium">
              <span className="flex items-center gap-1.5 text-(--portal-chart-tooltip-label)">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: item.color ?? '#94a3b8' }} />
                {name}
              </span>
              <span className="text-(--portal-chart-tooltip-text)">{formatTooltipValue(item.value)}</span>
            </p>
          )
        })}
      </div>
      <p className="mt-2 border-t border-(--portal-chart-tooltip-border) pt-2 leading-relaxed text-(--portal-chart-tooltip-label)">{explanation}</p>
    </div>
  )
}

function KpiCard({
  label,
  value,
  delta,
  sub,
  good,
  explanation,
}: {
  label: string
  value: string | number
  delta?: number | null
  sub?: string
  good?: 'up' | 'down' | 'neutral'
  explanation: string
}) {
  const deltaPositive = delta != null && delta > 0
  const isGood =
    good === 'neutral'
      ? null
      : good === 'up'
      ? deltaPositive
      : !deltaPositive

  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-1">
      <div className="text-xs text-(--portal-standard-muted)">
        <MetricTitle explanation={explanation}>{label}</MetricTitle>
      </div>
      <div className="text-2xl font-bold text-(--portal-standard-text) dark:text-white">{value}</div>
      {delta != null && (
        <div
          className={`text-xs font-medium ${
            isGood === null
              ? 'text-(--portal-standard-muted)'
              : isGood
              ? 'text-(--portal-standard-success-text)'
              : 'text-(--portal-standard-danger-text)'
          }`}
        >
          {deltaPositive ? '▲' : '▼'} {Math.abs(delta).toFixed(1)}% vs prior period
        </div>
      )}
      {sub && <div className="text-xs text-(--portal-standard-muted)">{sub}</div>}
    </div>
  )
}

function RecommendationCard({ rec }: { rec: Recommendation }) {
  const color = {
    critical: 'border-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)',
    warning: 'border-(--portal-standard-warning-text) bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
    info: 'border-(--portal-standard-info-text) bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)',
    success: 'border-(--portal-standard-success-text) bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)',
  }[rec.severity]
  const icon = { critical: '🔴', warning: '🟡', info: '🔵', success: '🟢' }[rec.severity]

  return (
    <div className={`border rounded-xl p-3 flex gap-3 items-start ${color}`}>
      <span className="text-base mt-0.5">{icon}</span>
      <div>
        <p className="text-sm font-semibold">{rec.title}</p>
        <p className="text-xs mt-0.5 opacity-80">{rec.description}</p>
      </div>
    </div>
  )
}

// ─── Health, channel, intents, redirects, errors, node latency ──────────────

function HealthBar({ a }: { a: AgentAnalytics }) {
  const pills: Array<{ key: string; label: string; value: string; tone: 'ok' | 'info' | 'warn' | 'bad' }> = []

  pills.push({
    key: 'rows',
    label: 'Raw rows',
    value: a.rawTranscriptRows.toLocaleString(),
    tone: 'info',
  })
  if (a.testSessionCount > 0) {
    pills.push({
      key: 'tests',
      label: a.includesTestSessions ? 'Test sessions (included)' : 'Test sessions (excluded)',
      value: a.testSessionCount.toLocaleString(),
      tone: a.includesTestSessions ? 'warn' : 'info',
    })
  }
  if (a.batchSplitSessionCount > 0) {
    pills.push({
      key: 'batch',
      label: 'Oversize (BatchId > 1)',
      value: `${a.batchSplitSessionCount} (${a.batchSplitRate.toFixed(0)}%)`,
      tone: a.batchSplitRate > 5 ? 'warn' : 'info',
    })
  }
  if (a.tamperedSessionCount > 0) {
    pills.push({
      key: 'tamper',
      label: 'Edited post-write',
      value: a.tamperedSessionCount.toLocaleString(),
      tone: 'info',
    })
  }
  if (a.writeLatencyP95Seconds !== null) {
    const min = a.writeLatencyP95Seconds / 60
    pills.push({
      key: 'latency',
      label: 'Write latency p95',
      value: min < 1 ? `${a.writeLatencyP95Seconds.toFixed(0)}s` : `${min.toFixed(0)}m`,
      tone: min > 35 ? 'warn' : 'ok',
    })
  }
  if (a.schemaVersionMix.length > 1) {
    pills.push({
      key: 'schemaver',
      label: 'Schema versions',
      value: a.schemaVersionMix.map((m) => `${m.value}×${m.count}`).join(', '),
      tone: 'warn',
    })
  } else if (a.schemaVersionMix.length === 1) {
    pills.push({
      key: 'schemaver',
      label: 'Schema version',
      value: a.schemaVersionMix[0].value,
      tone: 'ok',
    })
  }
  if (a.schemaTypeMix.length > 1) {
    pills.push({
      key: 'schematype',
      label: 'Schema types',
      value: a.schemaTypeMix.map((m) => `${m.value}×${m.count}`).join(', '),
      tone: 'info',
    })
  }
  if (a.durationAuthoritativeRate > 0) {
    pills.push({
      key: 'durauth',
      label: 'Duration source: SessionInfo',
      value: `${a.durationAuthoritativeRate.toFixed(0)}%`,
      tone: a.durationAuthoritativeRate >= 80 ? 'ok' : 'info',
    })
  }
  if (a.impliedSuccessCount > 0 && a.impliedSuccessRate !== null) {
    pills.push({
      key: 'implied',
      label: 'Implied resolutions',
      value: `${a.impliedSuccessCount} (${a.impliedSuccessRate.toFixed(0)}%)`,
      tone: 'info',
    })
  }
  if (a.enhancedTranscriptsDetected) {
    pills.push({ key: 'enh', label: 'Enhanced transcripts', value: 'On', tone: 'ok' })
  }
  if (a.bulkDeleteFailureCount !== null && a.bulkDeleteFailureCount > 0) {
    pills.push({
      key: 'bdf',
      label: 'Retention bulk-delete failures (env)',
      value: a.bulkDeleteFailureCount.toLocaleString(),
      tone: 'warn',
    })
  }

  if (pills.length === 0) return null

  const toneClass: Record<typeof pills[number]['tone'], string> = {
    ok: 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text) border-(--portal-standard-success-text)/60',
    info: 'bg-(--portal-standard-surface) text-(--portal-standard-muted) border-(--portal-standard-border)',
    warn: 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text) border-(--portal-standard-warning-text)/60',
    bad: 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) border-(--portal-standard-danger-text)/60',
  }

  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
      <ChartHeader title="Transcript health" explanation={EXPLANATIONS.health} />
      <div className="flex flex-wrap gap-2">
        {pills.map((p) => (
          <div
            key={p.key}
            className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1 text-xs ${toneClass[p.tone]}`}
            title={p.label}
          >
            <span className="opacity-70">{p.label}</span>
            <span className="font-semibold tabular-nums">{p.value}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function ChannelMixPanel({ channels }: { channels: AgentAnalytics['channelMix'] }) {
  if (channels.length === 0) return null
  const maxCount = channels[0].count || 1
  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
      <ChartHeader title="Channel mix" explanation={EXPLANATIONS.channelMix} />
      <div className="flex flex-col gap-2">
        {channels.map((c) => {
          const widthPct = Math.max(4, (c.count / maxCount) * 100)
          return (
            <div key={c.channel} className="flex items-center gap-3">
              <div className="w-28 shrink-0 text-xs font-medium text-(--portal-standard-text) truncate" title={c.channel}>
                {c.channel}
              </div>
              <div className="flex-1 h-2 rounded-full bg-(--portal-standard-surface) overflow-hidden">
                <div className="h-full rounded-full bg-(--portal-standard-action) dark:bg-sky-600" style={{ width: `${widthPct}%` }} />
              </div>
              <div className="w-16 shrink-0 text-right text-xs font-semibold text-(--portal-standard-text) tabular-nums">
                {c.count.toLocaleString()}
              </div>
              <div className="w-12 shrink-0 text-right text-[11px] text-(--portal-standard-muted) tabular-nums">
                {c.successRate.toFixed(0)}%
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function TopicsPanel({ topics, lowConf }: { topics: AgentAnalytics['topicTriggerStats']; lowConf: number | null }) {
  if (topics.length === 0) return null
  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <ChartHeader title="Top triggered topics" explanation={EXPLANATIONS.topics} />
        {lowConf !== null && (
          <span
            className={`text-xs font-semibold tabular-nums ${
              lowConf > 30 ? 'text-(--portal-standard-warning-text)' : 'text-(--portal-standard-muted)'
            }`}
          >
            {lowConf.toFixed(0)}% low-confidence
          </span>
        )}
      </div>
      <DataTable
        caption="Top triggered topics"
        columns={TOPIC_COLUMNS}
        rows={topics}
        getRowKey={(t) => t.topic}
      />
    </div>
  )
}

type TopicStat = AgentAnalytics['topicTriggerStats'][number]
type DialogRedirect = AgentAnalytics['dialogRedirects'][number]
type DialogError = AgentAnalytics['dialogErrors'][number]
type NodeLatency = AgentAnalytics['nodeLatencyTopSlow'][number]
type VariableCapture = AgentAnalytics['variablesCaptured'][number]

const TOPIC_COLUMNS: DataTableColumn<TopicStat>[] = [
  { key: 'topic', header: 'Topic', rowHeader: true, className: 'wrap-anywhere', cell: (t) => t.topic },
  { key: 'count', header: 'Triggers', numeric: true, className: 'font-semibold', cell: (t) => t.count.toLocaleString(), exportValue: (t) => t.count },
  {
    key: 'avgConfidence',
    header: 'Avg confidence',
    numeric: true,
    cell: (t) => (
      <span className={t.avgConfidence !== null && t.avgConfidence < 0.5 ? 'text-(--portal-standard-warning-text) font-semibold' : 'text-(--portal-standard-muted)'}>
        {t.avgConfidence !== null ? t.avgConfidence.toFixed(2) : '—'}
      </span>
    ),
    exportValue: (t) => t.avgConfidence,
  },
]

const REDIRECT_COLUMNS: DataTableColumn<DialogRedirect>[] = [
  { key: 'from', header: 'From', rowHeader: true, className: 'wrap-anywhere', cell: (r) => r.from },
  { key: 'to', header: 'To', className: 'wrap-anywhere', cell: (r) => r.to },
  { key: 'count', header: 'Count', numeric: true, className: 'font-semibold', cell: (r) => r.count.toLocaleString(), exportValue: (r) => r.count },
]

const ERROR_COLUMNS: DataTableColumn<DialogError>[] = [
  { key: 'topic', header: 'Topic', rowHeader: true, className: 'wrap-anywhere', cell: (e) => e.topic },
  {
    key: 'count',
    header: 'Count',
    numeric: true,
    cell: (e) => <span className="font-semibold text-(--portal-standard-danger-text)">{e.count.toLocaleString()}</span>,
    exportValue: (e) => e.count,
  },
  {
    key: 'sampleMessage',
    header: 'Sample message',
    className: 'text-(--portal-standard-muted) font-mono text-[11px] wrap-anywhere',
    cell: (e) => e.sampleMessage ?? '—',
    exportValue: (e) => e.sampleMessage,
  },
]

const NODE_LATENCY_COLUMNS: DataTableColumn<NodeLatency>[] = [
  { key: 'topic', header: 'Topic', rowHeader: true, className: 'wrap-anywhere', cell: (n) => n.topic },
  { key: 'nodeType', header: 'Node type', className: 'text-(--portal-standard-muted) font-mono wrap-anywhere', cell: (n) => n.nodeType },
  { key: 'avgMs', header: 'Avg (ms)', numeric: true, className: 'font-semibold', cell: (n) => n.avgMs.toFixed(0), exportValue: (n) => n.avgMs },
  { key: 'count', header: 'Invocations', numeric: true, className: 'text-(--portal-standard-muted)', cell: (n) => n.count.toLocaleString(), exportValue: (n) => n.count },
]

function buildVariableColumns(totalSessions: number): DataTableColumn<VariableCapture>[] {
  return [
    { key: 'name', header: 'Variable', rowHeader: true, className: 'font-mono wrap-anywhere', cell: (v) => v.name },
    { key: 'count', header: 'Assignments', numeric: true, className: 'font-semibold', cell: (v) => v.count.toLocaleString(), exportValue: (v) => v.count },
    {
      key: 'sessionCount',
      header: 'Sessions',
      numeric: true,
      className: 'text-(--portal-standard-muted)',
      cell: (v) => {
        const sessionPct = totalSessions > 0 ? (v.sessionCount / totalSessions) * 100 : 0
        return (
          <>
            {v.sessionCount.toLocaleString()} <span>({sessionPct.toFixed(0)}%)</span>
          </>
        )
      },
      exportValue: (v) => v.sessionCount,
    },
  ]
}

function RedirectsPanel({ redirects }: { redirects: AgentAnalytics['dialogRedirects'] }) {
  if (redirects.length === 0) return null
  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
      <ChartHeader title="Topic redirects" explanation={EXPLANATIONS.redirects} />
      <DataTable
        caption="Topic redirects"
        columns={REDIRECT_COLUMNS}
        rows={redirects}
        getRowKey={(r) => `${r.from}->${r.to}`}
      />
    </div>
  )
}

function ErrorsPanel({ errors, total, sessionsWithErrors, totalSessions }: {
  errors: AgentAnalytics['dialogErrors']
  total: number
  sessionsWithErrors: number
  totalSessions: number
}) {
  if (total === 0) return null
  const errorRate = totalSessions > 0 ? (sessionsWithErrors / totalSessions) * 100 : 0
  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <ChartHeader title="Dialog errors" explanation={EXPLANATIONS.errors} />
        <span className="text-xs text-(--portal-standard-muted)">
          <span className="font-semibold text-(--portal-standard-danger-text)">{total}</span> error{total !== 1 ? 's' : ''} ·{' '}
          <span className="font-semibold tabular-nums">{errorRate.toFixed(0)}%</span> of sessions affected
        </span>
      </div>
      <DataTable
        caption="Dialog errors"
        columns={ERROR_COLUMNS}
        rows={errors}
        getRowKey={(e) => e.topic}
      />
    </div>
  )
}

function NodeLatencyPanel({ nodes }: { nodes: AgentAnalytics['nodeLatencyTopSlow'] }) {
  if (nodes.length === 0) return null
  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
      <ChartHeader title="Slowest nodes (enhanced transcripts)" explanation={EXPLANATIONS.nodeLatency} />
      <DataTable
        caption="Slowest nodes"
        columns={NODE_LATENCY_COLUMNS}
        rows={nodes}
        getRowKey={(n) => `${n.topic}::${n.nodeType}`}
      />
    </div>
  )
}

// ─── Citations panel ──────────────────────────────────────────────────────────

function SatisfactionBucketsPanel({ buckets, total }: {
  buckets: NonNullable<AgentAnalytics['csatBuckets']>
  total: number
}) {
  if (total === 0) return null
  const segments: Array<{ key: string; label: string; count: number; cls: string }> = [
    { key: 'sat', label: 'Satisfied', count: buckets.satisfied, cls: 'bg-emerald-500 dark:bg-emerald-600' },
    { key: 'neu', label: 'Neutral', count: buckets.neutral, cls: 'bg-slate-400 dark:bg-slate-500' },
    { key: 'dis', label: 'Dissatisfied', count: buckets.dissatisfied, cls: 'bg-red-500 dark:bg-red-600' },
  ]
  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
      <ChartHeader title="Satisfaction" explanation={EXPLANATIONS.satisfaction} />
      <div className="h-3 w-full rounded-full overflow-hidden flex bg-(--portal-standard-surface)">
        {segments.map((s) => {
          const pct = total > 0 ? (s.count / total) * 100 : 0
          if (pct === 0) return null
          return <div key={s.key} className={s.cls} style={{ width: `${pct}%` }} title={`${s.label}: ${s.count}`} />
        })}
      </div>
      <div className="grid grid-cols-3 gap-2 text-xs">
        {segments.map((s) => {
          const pct = total > 0 ? (s.count / total) * 100 : 0
          return (
            <div key={s.key} className="flex flex-col">
              <div className="flex items-center gap-1.5">
                <span className={`inline-block h-2 w-2 rounded-full ${s.cls}`} />
                <span className="text-(--portal-standard-muted)">{s.label}</span>
              </div>
              <div className="font-semibold tabular-nums text-(--portal-standard-text)">
                {s.count} <span className="text-(--portal-standard-muted) font-normal">({pct.toFixed(0)}%)</span>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function OutcomeReasonsPanel({ reasons }: { reasons: AgentAnalytics['outcomeReasons'] }) {
  if (reasons.length === 0) return null
  const max = reasons[0].count || 1
  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
      <ChartHeader title="Outcome reasons" explanation={EXPLANATIONS.outcomeReason} />
      <div className="flex flex-col gap-2">
        {reasons.slice(0, 8).map((r) => {
          const widthPct = Math.max(4, (r.count / max) * 100)
          return (
            <div key={r.reason} className="flex items-center gap-3">
              <div className="w-44 shrink-0 text-xs font-medium text-(--portal-standard-text) truncate" title={r.reason}>
                {r.reason}
              </div>
              <div className="flex-1 h-2 rounded-full bg-(--portal-standard-surface) overflow-hidden">
                <div className="h-full rounded-full bg-portal-accent-violet-chart dark:bg-portal-accent-violet-solid" style={{ width: `${widthPct}%` }} />
              </div>
              <div className="w-12 shrink-0 text-right text-xs font-semibold text-(--portal-standard-text) tabular-nums">
                {r.count.toLocaleString()}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function ReactionsPanel({ up, down, posRate }: { up: number; down: number; posRate: number | null }) {
  if (up + down === 0) return null
  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
      <ChartHeader title="Reactions" explanation={EXPLANATIONS.reactions} />
      <div className="grid grid-cols-3 gap-3">
        <div className="flex flex-col items-start gap-1 rounded-lg bg-(--portal-standard-success-bg) px-3 py-2">
          <div className="text-[11px] uppercase tracking-wide text-(--portal-standard-success-text)/70">Thumbs up</div>
          <div className="text-xl font-semibold text-(--portal-standard-success-text) tabular-nums">{up.toLocaleString()}</div>
        </div>
        <div className="flex flex-col items-start gap-1 rounded-lg bg-(--portal-standard-danger-bg) px-3 py-2">
          <div className="text-[11px] uppercase tracking-wide text-(--portal-standard-danger-text)/70">Thumbs down</div>
          <div className="text-xl font-semibold text-(--portal-standard-danger-text) tabular-nums">{down.toLocaleString()}</div>
        </div>
        <div className="flex flex-col items-start gap-1 rounded-lg bg-(--portal-standard-surface) px-3 py-2">
          <div className="text-[11px] uppercase tracking-wide text-(--portal-standard-muted)">% positive</div>
          <div className="text-xl font-semibold text-(--portal-standard-text) tabular-nums">
            {posRate !== null ? `${posRate.toFixed(0)}%` : '—'}
          </div>
        </div>
      </div>
    </div>
  )
}

function CommentsPanel({ comments }: { comments: AgentAnalytics['recentComments'] }) {
  if (comments.length === 0) return null
  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <ChartHeader title="Recent comments" explanation={EXPLANATIONS.comments} />
        <span className="text-[11px] text-(--portal-standard-muted)">Studio retains query/response text for 28 days</span>
      </div>
      <ul className="flex flex-col divide-y divide-(--portal-standard-border)">
        {comments.map((c, i) => {
          const reactionBadge =
            c.reaction === 'up' ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-(--portal-standard-success-bg) text-(--portal-standard-success-text) px-1.5 py-0.5 text-[10px] font-semibold">↑ up</span>
            ) : c.reaction === 'down' ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) px-1.5 py-0.5 text-[10px] font-semibold">↓ down</span>
            ) : null
          return (
            <li key={`${c.timestamp}-${i}`} className="py-2.5 flex flex-col gap-1">
              <div className="flex items-center gap-2 text-[11px] text-(--portal-standard-muted)">
                <span className="tabular-nums"><DateTime value={c.timestamp} fallback={c.timestamp} /></span>
                {reactionBadge}
              </div>
              <div className="text-sm text-(--portal-standard-text)">{c.comment}</div>
              {(c.userQuery || c.botResponse) && (
                <div className="text-[11px] text-(--portal-standard-muted) flex flex-col gap-0.5 pl-3 border-l-2 border-(--portal-standard-border)">
                  {c.userQuery && (
                    <div className="truncate" title={c.userQuery}>
                      <span className="font-semibold text-(--portal-standard-muted)">User:</span> {c.userQuery}
                    </div>
                  )}
                  {c.botResponse && (
                    <div className="truncate" title={c.botResponse}>
                      <span className="font-semibold text-(--portal-standard-muted)">Bot:</span> {c.botResponse}
                    </div>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function AnsweredStatusPanel({ a }: { a: AgentAnalytics }) {
  if (a.totalUserQuestions === 0 || a.answeredQuestionRate === null) return null
  const answered = a.answeredQuestionCount
  const unanswered = Math.max(0, a.totalUserQuestions - answered)
  const total = a.totalUserQuestions
  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
      <ChartHeader title="Answered vs Unanswered questions" explanation={EXPLANATIONS.answered} />
      <div className="h-3 w-full rounded-full overflow-hidden flex bg-(--portal-standard-surface)">
        <div className="bg-emerald-500 dark:bg-emerald-600" style={{ width: `${(answered / total) * 100}%` }} />
        <div className="bg-amber-500 dark:bg-amber-600" style={{ width: `${(unanswered / total) * 100}%` }} />
      </div>
      <div className="grid grid-cols-3 gap-2 text-xs">
        <div className="flex flex-col">
          <div className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-full bg-emerald-500 dark:bg-emerald-600" />
            <span className="text-(--portal-standard-muted)">Answered</span>
          </div>
          <div className="font-semibold tabular-nums text-(--portal-standard-text)">
            {answered.toLocaleString()}
          </div>
        </div>
      </div>
    </div>
  )
}

function LocaleMixPanel({ locales }: { locales: AgentAnalytics['localeMix'] }) {
  if (locales.length === 0) return null
  const total = locales.reduce((sum, l) => sum + l.count, 0) || 1
  const max = locales[0].count || 1
  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
      <ChartHeader title="Locale mix" explanation={EXPLANATIONS.locale} />
      <div className="flex flex-col gap-2">
        {locales.slice(0, 8).map((l) => {
          const widthPct = Math.max(4, (l.count / max) * 100)
          const pct = (l.count / total) * 100
          return (
            <div key={l.locale} className="flex items-center gap-3">
              <div className="w-24 shrink-0 text-xs font-medium text-(--portal-standard-text) truncate" title={l.locale}>
                {l.locale}
              </div>
              <div className="flex-1 h-2 rounded-full bg-(--portal-standard-surface) overflow-hidden">
                <div className="h-full rounded-full bg-portal-accent-cyan-chart dark:bg-portal-accent-cyan-solid" style={{ width: `${widthPct}%` }} />
              </div>
              <div className="w-16 shrink-0 text-right text-xs font-semibold text-(--portal-standard-text) tabular-nums">
                {l.count.toLocaleString()}
              </div>
              <div className="w-12 shrink-0 text-right text-[11px] text-(--portal-standard-muted) tabular-nums">
                {pct.toFixed(0)}%
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function VariablesPanel({ variables, totalSessions }: {
  variables: AgentAnalytics['variablesCaptured']
  totalSessions: number
}) {
  if (variables.length === 0) return null
  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
      <ChartHeader title="Variables captured" explanation={EXPLANATIONS.variables} />
      <DataTable
        caption="Variables captured"
        columns={buildVariableColumns(totalSessions)}
        rows={variables}
        getRowKey={(v) => v.name}
      />
    </div>
  )
}

// ─── Citations panel ──────────────────────────────────────────────────────────

function CitationsPanel({ citations, total }: { citations: CitationStat[]; total: number }) {
  if (citations.length === 0) return null

  const top = citations.slice(0, 15)
  const maxCount = top[0]?.count ?? 1

  return (
    <div className="portal-card border rounded-xl p-4 flex flex-col gap-4">
      <div className="flex items-baseline justify-between gap-2">
        <ChartHeader title="Gen-AI citations · top sources" explanation={EXPLANATIONS.citations} />
        <span className="text-xs text-(--portal-standard-muted)">
          {total} total citation{total !== 1 ? 's' : ''} · {citations.length} unique source{citations.length !== 1 ? 's' : ''}
        </span>
      </div>

      <div className="flex flex-col gap-2">
        {top.map((c) => {
          const barPct = Math.max(4, (c.count / maxCount) * 100)
          return (
            <div key={c.key} className="flex items-center gap-3 group">
              {/* Bar */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  {c.url ? (
                    <a
                      href={c.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs font-medium text-(--portal-standard-info-text) hover:underline truncate max-w-sm"
                      title={c.title}
                    >
                      {c.title}
                    </a>
                  ) : (
                    <span className="text-xs font-medium text-(--portal-standard-text) truncate max-w-sm" title={c.title}>
                      {c.title}
                    </span>
                  )}
                </div>
                <div className="h-2 w-full rounded-full bg-(--portal-standard-surface) overflow-hidden">
                  <div
                    className="h-full rounded-full bg-(--portal-standard-action) dark:bg-sky-600 transition-all"
                    style={{ width: `${barPct}%` }}
                  />
                </div>
              </div>

              {/* Count + sessions badge */}
              <div className="flex flex-col items-end shrink-0 text-right">
                <span className="text-xs font-semibold text-(--portal-standard-text)">
                  {c.count}×
                </span>
                <span className="text-[10px] text-(--portal-standard-muted) whitespace-nowrap">
                  {c.sessionCount} session{c.sessionCount !== 1 ? 's' : ''}
                </span>
              </div>
            </div>
          )
        })}
      </div>

      {citations.length > 15 && (
        <p className="text-xs text-(--portal-standard-muted)">
          + {citations.length - 15} more sources not shown
        </p>
      )}
    </div>
  )
}

// ─── Coverage, quality signals, empty window ─────────────────────────────────

function CoverageNotices({
  sampling,
  retention,
  windowDays,
  capped,
}: {
  sampling?: TranscriptSampling | null
  retention?: TranscriptRetention | null
  windowDays: number
  capped: boolean
}) {
  const notices = describeTranscriptCoverage({ sampling, retention, windowDays, legacyCapped: capped })
  if (!notices.sample && !notices.coverage && !notices.retention) return null
  return (
    <div className="flex flex-col gap-2" data-testid="transcript-coverage">
      {notices.sample && (
        <div role="status" className="portal-severity-surface portal-severity-warning p-3 text-sm" data-testid="transcript-sample-notice">
          {notices.sample}
        </div>
      )}
      {notices.coverage && (
        <p className="text-xs text-(--portal-standard-muted)" data-testid="transcript-coverage-line">{notices.coverage}</p>
      )}
      {notices.retention && (
        <div
          role="status"
          className={`portal-severity-surface p-3 text-xs ${notices.retention.tone === 'warning' ? 'portal-severity-warning' : 'portal-severity-info'}`}
          data-testid="transcript-retention-notice"
        >
          {notices.retention.text}
        </div>
      )}
    </div>
  )
}

type ToolCallRow = AgentAnalytics['quality']['toolCalls']['byTool'][number]
type SystemErrorRow = AgentAnalytics['quality']['systemErrors']['byCode'][number]

const TOOL_CALL_COLUMNS: DataTableColumn<ToolCallRow>[] = [
  {
    key: 'name',
    header: 'Tool',
    rowHeader: true,
    className: 'wrap-anywhere',
    cell: (t) => (
      <>
        {t.name}
        <span className="block text-xs text-(--portal-standard-muted)">{t.kind}</span>
      </>
    ),
    exportValue: (t) => `${t.name} (${t.kind})`,
  },
  { key: 'calls', header: 'Calls', numeric: true, className: 'font-semibold', cell: (t) => t.calls.toLocaleString(), exportValue: (t) => t.calls },
  {
    key: 'failures',
    header: 'Failed',
    numeric: true,
    cell: (t) => (
      <span className={t.failures > 0 ? 'font-semibold text-(--portal-standard-danger-text)' : 'text-(--portal-standard-muted)'}>
        {t.failures.toLocaleString()}
      </span>
    ),
    exportValue: (t) => t.failures,
  },
]

const SYSTEM_ERROR_COLUMNS: DataTableColumn<SystemErrorRow>[] = [
  { key: 'code', header: 'Error code', rowHeader: true, className: 'font-mono wrap-anywhere', cell: (e) => e.code },
  {
    key: 'count',
    header: 'Count',
    numeric: true,
    cell: (e) => <span className="font-semibold text-(--portal-standard-danger-text)">{e.count.toLocaleString()}</span>,
    exportValue: (e) => e.count,
  },
]

function formatRate(rate: number | null): string {
  return rate === null ? '—' : `${rate.toFixed(rate < 10 && rate > 0 ? 1 : 0)}%`
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`
}

function QualityPanel({ quality, totalSessions }: { quality: AgentAnalytics['quality']; totalSessions: number }) {
  const { toolCalls, knowledge, systemErrors } = quality
  const knowledgeSub =
    knowledge.searchesWithResultCount > 0
      ? `${knowledge.searchesWithNoResults.toLocaleString()} of ${knowledge.searchesWithResultCount.toLocaleString()} returned no results`
      : knowledge.searches > 0
        ? 'result counts not reported'
        : 'no knowledge searches'

  return (
    <section aria-labelledby="quality-signals-heading" className="flex flex-col gap-3" data-testid="quality-signals">
      <h2 id="quality-signals-heading" className="text-sm font-semibold text-(--portal-standard-text) uppercase tracking-wide">
        Quality signals
      </h2>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
        <KpiCard
          label="Escalated"
          value={formatRate(quality.escalationRate)}
          sub={`${quality.escalatedSessions.toLocaleString()} of ${plural(totalSessions, 'session')}`}
          good="neutral"
          explanation={EXPLANATIONS.escalated}
        />
        <KpiCard
          label="Not understood"
          value={formatRate(quality.fallbackRate)}
          sub={`${plural(quality.fallbackSessions, 'session')} · ${quality.unknownIntentTurns.toLocaleString()} of ${plural(quality.userTurns, 'turn')}`}
          good="neutral"
          explanation={EXPLANATIONS.notUnderstood}
        />
        <KpiCard
          label="Signed-in sessions"
          value={quality.sessionsWithEntraUser.toLocaleString()}
          sub={`${quality.sessionsWithoutEntraUser.toLocaleString()} without an Entra ID`}
          good="neutral"
          explanation={EXPLANATIONS.signedIn}
        />
        <KpiCard
          label="Tool calls"
          value={toolCalls.total.toLocaleString()}
          sub={`${toolCalls.failed.toLocaleString()} failed · ${plural(toolCalls.sessions, 'session')}`}
          good="neutral"
          explanation={EXPLANATIONS.toolCalls}
        />
        <KpiCard
          label="Knowledge searches"
          value={knowledge.searches.toLocaleString()}
          sub={knowledgeSub}
          good="neutral"
          explanation={EXPLANATIONS.knowledge}
        />
        <KpiCard
          label="System errors"
          value={systemErrors.total.toLocaleString()}
          sub={plural(systemErrors.sessions, 'session')}
          good="neutral"
          explanation={EXPLANATIONS.systemErrors}
        />
      </div>
      {(toolCalls.byTool.length > 0 || systemErrors.byCode.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {toolCalls.byTool.length > 0 && (
            <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
              <ChartHeader title="Most called tools and agents" explanation={EXPLANATIONS.toolCalls} />
              <DataTable caption="Most called tools and agents" columns={TOOL_CALL_COLUMNS} rows={toolCalls.byTool} getRowKey={(t) => `${t.kind}::${t.name}`} />
            </div>
          )}
          {systemErrors.byCode.length > 0 && (
            <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
              <ChartHeader title="System errors by code" explanation={EXPLANATIONS.systemErrors} />
              <DataTable caption="System errors by code" columns={SYSTEM_ERROR_COLUMNS} rows={systemErrors.byCode} getRowKey={(e) => e.code} />
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function EmptyWindowCard({ analytics, windowDays }: { analytics: AgentAnalytics; windowDays: number }) {
  const reasons = emptyWindowReasons({
    testSessionCount: analytics.testSessionCount,
    includesTests: analytics.includesTestSessions,
  })
  return (
    <div className="portal-card border rounded-xl p-6 flex flex-col gap-3" data-testid="empty-window">
      <h2 className="text-base font-semibold text-(--portal-standard-text)">
        No conversations found in the last {windowDays} days
      </h2>
      <p className="text-sm text-(--portal-standard-muted)">
        This is what Dataverse holds for this agent. It does not prove nobody used the agent. Check these first:
      </p>
      <ul className="list-disc pl-5 text-sm text-(--portal-standard-muted) space-y-1">
        {reasons.map((reason) => <li key={reason}>{reason}</li>)}
      </ul>
    </div>
  )
}

// ─── Loading skeleton ─────────────────────────────────────────────────────────
function Skeleton({ className }: { className?: string }) {
  return (
    <div className={`animate-pulse rounded-xl bg-(--portal-standard-surface) ${className ?? ''}`} />
  )
}

// ─── Main panel ───────────────────────────────────────────────────────────────

interface Props {
  analytics: AgentAnalytics | null
  recommendations: Recommendation[]
  loading: boolean
  error: string | null
  /** True when the read stopped before the end of the window. Superseded by `sampling`, kept for older callers. */
  capped?: boolean
  /** How much of the window was read, so a sample is never shown as the whole period. */
  sampling?: TranscriptSampling | null
  /** What the environment's retention job does to older transcripts. */
  retention?: TranscriptRetention | null
  windowDays?: number
}

export default function AgentAnalyticsPanel({
  analytics,
  recommendations,
  loading,
  error,
  capped = false,
  sampling = null,
  retention = null,
  windowDays = 30,
}: Props) {
  // ── Loading state ──────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="flex flex-col gap-6">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-24" />)}
        </div>
        <Skeleton className="h-64" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Skeleton className="h-64" />
          <Skeleton className="h-64" />
        </div>
      </div>
    )
  }

  // ── Error state ────────────────────────────────────────────────────────────
  if (error) {
    return (
      <div className="rounded-xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-4 text-sm text-(--portal-standard-danger-text)">
        {error}
      </div>
    )
  }

  // ── Empty state ────────────────────────────────────────────────────────────
  if (!analytics) {
    return (
      <div className="flex flex-col items-center py-20 text-(--portal-standard-muted) gap-3">
        <span className="text-5xl">📊</span>
        <p className="text-lg font-medium">No analytics data</p>
        <p className="text-sm">Analytics were not loaded for this agent. Refresh to try again.</p>
      </div>
    )
  }

  // A window with no conversations is explained, not drawn as a row of zeros.
  if (analytics.totalSessions === 0) {
    return (
      <div className="flex flex-col gap-6">
        <CoverageNotices sampling={sampling} retention={retention} windowDays={windowDays} capped={capped} />
        <EmptyWindowCard analytics={analytics} windowDays={windowDays} />
      </div>
    )
  }

  // ── Chart data helpers ─────────────────────────────────────────────────────
  const dailyData = analytics.outcomesByDate.map((d) => ({
    date: d.date,
    Resolved: d.resolved,
    Escalated: d.escalated,
    Abandoned: d.abandoned,
    Unengaged: d.unengaged,
  }))

  const depthData = analytics.depthDistribution.map((d) => ({
    name: d.range,
    Sessions: d.count,
  }))

  const hourlyData = analytics.hourlyDistribution.map((d) => ({
    hour: `${d.hour}:00`,
    Sessions: d.count,
  }))

  const responseData = analytics.responseTimeByDate.map((d) => ({
    date: d.date,
    'Avg Response (s)': parseFloat(d.avgSeconds.toFixed(2)),
  }))

  const pieData = [
    { name: 'Resolved', value: analytics.outcomes.resolved },
    { name: 'Escalated', value: analytics.outcomes.escalated },
    { name: 'Abandoned', value: analytics.outcomes.abandoned },
    { name: 'Unengaged', value: analytics.outcomes.unengaged },
  ].filter((d) => d.value > 0)
  const pieTotal = pieData.reduce((total, item) => total + item.value, 0)

  const resolutionRate =
    analytics.totalSessions > 0
      ? ((analytics.outcomes.resolved / analytics.totalSessions) * 100).toFixed(1)
      : '—'
  const abandonRate =
    analytics.totalSessions > 0
      ? ((analytics.outcomes.abandoned / analytics.totalSessions) * 100).toFixed(1)
      : '—'
  const avgDuration = (() => {
    const s = analytics.avgDurationSeconds
    if (!s || s <= 0) return '—'
    if (s < 60) return `${Math.round(s)}s`
    const m = Math.floor(s / 60)
    const rem = Math.round(s % 60)
    return rem > 0 ? `${m}m ${rem}s` : `${m}m`
  })()
  const avgResponse = (() => {
    const s = analytics.avgResponseTimeSeconds
    if (!s || s <= 0) return '—'
    if (s < 60) return `${s.toFixed(1)}s`
    const m = Math.floor(s / 60)
    const rem = Math.round(s % 60)
    return rem > 0 ? `${m}m ${rem}s` : `${m}m`
  })()

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="flex flex-col gap-8">
      <CoverageNotices sampling={sampling} retention={retention} windowDays={windowDays} capped={capped} />
      {/* Recommendations */}
      {recommendations.length > 0 && (
        <div className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold text-(--portal-standard-text) uppercase tracking-wide">
            Recommendations
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {recommendations.map((r, i) => <RecommendationCard key={i} rec={r} />)}
          </div>
        </div>
      )}

      {/* KPI cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
        <KpiCard
          label="Total sessions"
          value={analytics.totalSessions}
          delta={analytics.sessionsChange}
          good="up"
          explanation={EXPLANATIONS.totalSessions}
        />
        <KpiCard
          label="Resolution rate"
          value={`${resolutionRate}%`}
          delta={analytics.successRateChange}
          good="up"
          explanation={EXPLANATIONS.resolutionRate}
        />
        <KpiCard
          label="Abandon rate"
          value={`${abandonRate}%`}
          good="down"
          explanation={EXPLANATIONS.abandonRate}
        />
        <KpiCard
          label="Avg duration"
          value={avgDuration}
          delta={analytics.durationChange}
          good="neutral"
          explanation={EXPLANATIONS.avgDuration}
        />
        <KpiCard
          label="Avg response"
          value={avgResponse}
          good="down"
          explanation={EXPLANATIONS.avgResponse}
        />
        {analytics.uniqueUserCount > 0 && (
          <KpiCard
            label="Unique users"
            value={analytics.uniqueUserCount.toLocaleString()}
            sub="hashed from.id (per doc)"
            good="up"
            explanation={EXPLANATIONS.uniqueUsers}
          />
        )}
      </div>

      {/* Quality signals: escalation, understanding, identity, tools, knowledge, errors */}
      {analytics.quality && <QualityPanel quality={analytics.quality} totalSessions={analytics.totalSessions} />}

      {/* Trends + Pie */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 portal-card border rounded-xl p-4 flex flex-col gap-3">
          <ChartHeader title="Conversation outcomes · 30 days" explanation={EXPLANATIONS.conversationOutcomes} />
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={dailyData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(150,150,150,0.1)" />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 10 }}
                  tickFormatter={(v: string) => v.slice(5)}
                />
                <YAxis tick={{ fontSize: 10 }} />
                <Tooltip cursor={TOOLTIP_CURSOR} content={<MetricChartTooltip explanation={EXPLANATIONS.conversationOutcomes} />} />
                <Legend iconSize={10} wrapperStyle={{ fontSize: 11 }} />
                <Area type="monotone" dataKey="Resolved" stackId="1" stroke={COLOR.resolved} fill={COLOR.resolved} fillOpacity={0.3} />
                <Area type="monotone" dataKey="Escalated" stackId="1" stroke={COLOR.warning} fill={COLOR.warning} fillOpacity={0.3} />
                <Area type="monotone" dataKey="Abandoned" stackId="1" stroke={COLOR.abandoned} fill={COLOR.abandoned} fillOpacity={0.3} />
                <Area type="monotone" dataKey="Unengaged" stackId="1" stroke={COLOR.unengaged} fill={COLOR.unengaged} fillOpacity={0.3} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
          <ChartHeader title="Outcome split" explanation={EXPLANATIONS.outcomeSplit} />
          <div className="flex min-h-52 flex-col items-center justify-center gap-3">
            <div className="h-36 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart margin={{ top: 4, right: 4, bottom: 4, left: 4 }}>
                  <Pie data={pieData} cx="50%" cy="50%" innerRadius="45%" outerRadius="72%" paddingAngle={3} cornerRadius={6} dataKey="value" label={false} labelLine={false}>
                    {pieData.map((entry) => (
                      <Cell
                        key={entry.name}
                        fill={OUTCOME_COLORS[entry.name.toLowerCase() as SessionOutcome] ?? '#888'}
                      />
                    ))}
                  </Pie>
                  <Tooltip content={<MetricChartTooltip explanation={EXPLANATIONS.outcomeSplit} />} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="flex w-full flex-col gap-1 text-xs text-(--portal-standard-muted)">
              {pieData.map((entry) => {
                const outcome = entry.name.toLowerCase() as SessionOutcome
                const percent = pieTotal > 0 ? Math.round((entry.value / pieTotal) * 100) : 0
                return (
                  <div key={entry.name} className="flex items-center gap-2 rounded-md px-2 py-1">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: OUTCOME_COLORS[outcome] ?? '#888' }} />
                    <span className="font-medium text-(--portal-standard-text)">
                      {entry.name}
                    </span>
                    <span className="ml-auto shrink-0 font-semibold tabular-nums" style={{ color: OUTCOME_COLORS[outcome] ?? '#888' }}>
                      {percent}%
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Depth + Hourly distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
          <ChartHeader title="Conversation depth (messages)" explanation={EXPLANATIONS.conversationDepth} />
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={depthData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(150,150,150,0.1)" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 10 }} />
                <Tooltip cursor={TOOLTIP_CURSOR} content={<MetricChartTooltip explanation={EXPLANATIONS.conversationDepth} />} />
                <Bar dataKey="Sessions" fill={COLOR.sessions} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
          <ChartHeader title="Peak hours (UTC)" explanation={EXPLANATIONS.peakHours} />
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={hourlyData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(150,150,150,0.1)" />
                <XAxis dataKey="hour" tick={{ fontSize: 9 }} interval={3} />
                <YAxis tick={{ fontSize: 10 }} />
                <Tooltip cursor={TOOLTIP_CURSOR} content={<MetricChartTooltip explanation={EXPLANATIONS.peakHours} />} />
                <Bar dataKey="Sessions" fill={COLOR.warning} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Variables captured + Locale mix paired (doc-recommended slicing dimensions) */}
      {(analytics.variablesCaptured.length > 0 || analytics.localeMix.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <VariablesPanel variables={analytics.variablesCaptured} totalSessions={analytics.totalSessions} />
          <LocaleMixPanel locales={analytics.localeMix} />
        </div>
      )}

      {/* Response time trend */}
      {responseData.some((d) => d['Avg Response (s)'] > 0) && (
        <div className="portal-card border rounded-xl p-4 flex flex-col gap-3">
          <ChartHeader title="Response time trend (seconds)" explanation={EXPLANATIONS.responseTrend} />
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={responseData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(150,150,150,0.1)" />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 10 }}
                  tickFormatter={(v: string) => v.slice(5)}
                />
                <YAxis tick={{ fontSize: 10 }} />
                <Tooltip content={<MetricChartTooltip explanation={EXPLANATIONS.responseTrend} />} />
                <Line type="monotone" dataKey="Avg Response (s)" stroke={COLOR.info} strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Transcript health (raw rows, batch splits, schema drift, write latency, bulk-delete failures) */}
      <HealthBar a={analytics} />

      {/* Answered vs Unanswered question rate (Studio drill-down "Status" filter) */}
      <AnsweredStatusPanel a={analytics} />

      {/* CSAT + PRR — only render when present */}
      {(analytics.csatAverage !== null || analytics.prrYesRate !== null) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {analytics.csatAverage !== null && (
            <KpiCard
              label="CSAT (avg)"
              value={analytics.csatAverage.toFixed(2)}
              sub={
                analytics.csatResponseRate !== null
                  ? `${analytics.csatResponseCount}/${analytics.csatRequestCount} answered (${analytics.csatResponseRate.toFixed(0)}%)`
                  : `${analytics.csatResponseCount} response${analytics.csatResponseCount !== 1 ? 's' : ''}`
              }
              good="up"
              explanation={EXPLANATIONS.csat}
            />
          )}
          {analytics.prrYesRate !== null && (
            <KpiCard
              label={'PRR "yes" rate'}
              value={`${analytics.prrYesRate.toFixed(0)}%`}
              sub={
                analytics.prrResponseRate !== null
                  ? `${analytics.prrResponseCount}/${analytics.prrRequestCount} answered (${analytics.prrResponseRate.toFixed(0)}%)`
                  : `${analytics.prrResponseCount} response${analytics.prrResponseCount !== 1 ? 's' : ''}`
              }
              good="up"
              explanation={EXPLANATIONS.prr}
            />
          )}
        </div>
      )}

      {/* Satisfaction buckets (Studio drill-down "Satisfaction" filter) */}
      {analytics.csatBuckets && (
        <SatisfactionBucketsPanel buckets={analytics.csatBuckets} total={analytics.csatResponseCount} />
      )}

      {/* Reactions + Outcome reasons paired (Studio drill-down "Reactions" + "Outcome reason" filters) */}
      {(analytics.thumbsUpCount + analytics.thumbsDownCount > 0 || analytics.outcomeReasons.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <ReactionsPanel
            up={analytics.thumbsUpCount}
            down={analytics.thumbsDownCount}
            posRate={analytics.reactionPositiveRate}
          />
          <OutcomeReasonsPanel reasons={analytics.outcomeReasons} />
        </div>
      )}

      {/* Channel mix + Top topics side by side */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <ChannelMixPanel channels={analytics.channelMix} />
        <TopicsPanel topics={analytics.topicTriggerStats} lowConf={analytics.lowConfidenceIntentRate} />
      </div>

      {/* Topic redirects + dialog errors side by side */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <RedirectsPanel redirects={analytics.dialogRedirects} />
        <ErrorsPanel
          errors={analytics.dialogErrors}
          total={analytics.totalDialogErrors}
          sessionsWithErrors={analytics.sessionsWithErrors}
          totalSessions={analytics.totalSessions}
        />
      </div>

      {/* Node-level latency (only when enhanced transcripts are on) */}
      <NodeLatencyPanel nodes={analytics.nodeLatencyTopSlow} />

      {/* Recent user comments (Studio drill-down "Comments" list) */}
      <CommentsPanel comments={analytics.recentComments} />

      {/* Gen-AI citations */}
      <CitationsPanel citations={analytics.citations ?? []} total={analytics.totalCitationCount ?? 0} />
    </div>
  )
}
