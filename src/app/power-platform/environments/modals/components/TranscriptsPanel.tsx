'use client'

import React, { useState, useEffect, useCallback, useRef, useId } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import type { AnalysisReport, Finding } from '@/lib/copilot-studio/analyzer'
import {
  ChatBubbleLeftRightIcon,
  ArrowPathIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  UserIcon,
  CpuChipIcon,
  ArrowsRightLeftIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  ChevronLeftIcon,
  ChevronDoubleLeftIcon,
  CodeBracketIcon,
  PlusIcon,
} from '@heroicons/react/24/outline'
import {
  type TranscriptActivity,
  type TranscriptActivityRun,
  isEventActivity,
  eventLabel,
  isActivityRun,
  groupRepeatedActivities,
} from '@/lib/copilot-studio/transcriptActivityGrouping'
import type { TranscriptFileAttachment } from '@/lib/copilot-studio/transcriptFiles'
import {
  TranscriptFileList,
  TranscriptFileReference,
  TranscriptFilesProvider,
  useTranscriptFiles,
} from './TranscriptFiles'

const AgentAnalyzerPanel = dynamic(
  () => import('@/app/power-platform/copilot-studio/[agentId]/components/AgentAnalyzerPanel'),
  { ssr: false, loading: () => <p role="status">Loading analyzer…</p> },
)

interface AnalysisContext {
  botId: string
  botName?: string
  instanceUrl: string
  orchestration?: string | null
  authenticationMode?: string | null
}

const SEVERITY_RANK: Record<Finding['severity'], number> = { critical: 0, warning: 1, info: 2 }

// ─── Types ────────────────────────────────────────────────────────────────────

interface TranscriptSummary {
  id: string
  createdOn: string
  schemaType?: string
  messageCount: number
  userMessages: number
  botMessages: number
  wasEscalated: boolean
  durationSeconds: number | null
  topics: string[]
}

type Activity = TranscriptActivity

interface TranscriptDetail {
  transcriptId: string
  createdOn: string
  activities: Activity[]
  /** Absent from responses cached before file downloads were added. */
  fileAttachments?: TranscriptFileAttachment[]
  rawContent: string | null
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fmtDuration(seconds: number | null) {
  if (seconds == null) return null
  if (seconds < 60) return `${seconds}s`
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return s > 0 ? `${m}m ${s}s` : `${m}m`
}

function fmtDate(iso: string) {
  const d = new Date(iso)
  return isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
}

function fmtTime(ts?: string | number) {
  if (ts == null) return null
  // Copilot Studio stores timestamps as Unix epoch seconds (integer)
  const d = typeof ts === 'number' ? new Date(ts * 1000) : new Date(ts)
  return isNaN(d.getTime()) ? null : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

const PAGE_SIZE = 25

// Activity types/names that are internal diagnostic noise and should not be shown to the user
const HIDDEN_ACTIVITY_TYPES = new Set(['trace', 'typing'])
const HIDDEN_ACTIVITY_NAMES = new Set([
  'startConversation',
  'DialogTracing',
  'DynamicPlanReceived',
  'DynamicPlanReceivedDebug',
  'DynamicPlanStepTriggered',
  'DynamicPlanStepBindUpdate',
  'ReasoningTraceData',
  'DynamicPlanStepFinished',
])

function isHiddenActivity(activity: Activity): boolean {
  if (activity.type && HIDDEN_ACTIVITY_TYPES.has(activity.type)) return true
  if (activity.name && HIDDEN_ACTIVITY_NAMES.has(activity.name)) return true
  // Hide any *Tracing / *Trace diagnostic events that don't carry user-facing text
  if (activity.name && /Tracing$|TraceData$/.test(activity.name)) return true
  return false
}

// ─── Activity bubble ─────────────────────────────────────────────────────────

function ActivityDetails({ activity }: { activity: Activity }) {
  return (
    <details className="mt-2 text-left">
      <summary className="cursor-pointer text-xs underline underline-offset-2 opacity-80 hover:opacity-100">
        View activity details
      </summary>
      <pre className="mt-1 max-h-48 overflow-auto rounded bg-black/10 p-2 text-xs whitespace-pre-wrap break-all">
        {JSON.stringify(activity, null, 2)}
      </pre>
    </details>
  )
}

function ActivityBubble({ activity }: { activity: Activity }) {
  const role = activity.from?.role
  // Copilot Studio uses numeric roles: 0 = bot, 1 = user
  const isUser = role === 'user' || role === 1

  const text = activity.text?.trim()
  const topicName = activity.channelData?.topicName
  const isHandoff = activity.type === 'handoff' || activity.channelData?.escalated
  const attachments = Array.isArray(activity.attachments) ? activity.attachments : []
  const files = useTranscriptFiles()?.filesFor(activity)

  // System / event row
  if (isEventActivity(activity)) {
    return (
      <div className="flex justify-center my-1">
        <div className="text-center">
          <span className="text-xs text-(--portal-standard-muted) bg-(--portal-standard-surface) px-2 py-0.5 rounded-full">
            {isHandoff
              ? '⚠ Escalated to human'
              : topicName
              ? `Topic: ${topicName}`
              : eventLabel(activity)}
          </span>
          {activity.timestamp && (
            <div className="text-[10px] text-(--portal-standard-muted) dark:text-gray-600 mt-0.5">{fmtTime(activity.timestamp)}</div>
          )}
          <ActivityDetails activity={activity} />
        </div>
      </div>
    )
  }

  // Chat bubble (user or bot message)
  return (
    <div className={`flex items-end gap-2 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}>
      {/* Avatar */}
      <div className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${isUser ? 'bg-(--portal-standard-action)' : 'bg-gray-400 dark:bg-(--portal-standard-border)/60'}`}>
        {isUser
          ? <UserIcon className="w-3.5 h-3.5 text-white" />
          : <CpuChipIcon className="w-3.5 h-3.5 text-white" />
        }
      </div>

      {/* Bubble */}
      <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${
        isUser
          ? 'bg-(--portal-standard-action) text-white rounded-br-sm'
          : 'bg-(--portal-standard-surface) text-(--portal-standard-text) rounded-bl-sm'
      }`}>
        {/* From label */}
        <p className={`text-[10px] font-semibold mb-0.5 ${isUser ? 'text-blue-200' : 'text-(--portal-standard-muted)'}`}>
          {isUser ? 'User' : 'Agent'}{activity.from?.name ? ` · ${activity.from.name}` : ''}
          {activity.type && activity.type !== 'message' && (
            <span className="ml-1 opacity-70">({activity.type})</span>
          )}
        </p>

        {/* Text */}
        {text ? (
          <p className="whitespace-pre-wrap break-words">{text}</p>
        ) : topicName ? (
          <p className="italic text-xs opacity-75">Topic triggered: {topicName}</p>
        ) : null}
        {attachments.length > 0 && (
          <div className="mt-2 space-y-1">
            {attachments.map((attachment, index) => {
              const file = files?.get(index)
              if (file) return <TranscriptFileReference key={`file-${index}`} file={file} />
              return (
                <details key={`${attachment.contentType ?? 'attachment'}-${index}`} className="rounded bg-black/10 p-1.5">
                  <summary className="cursor-pointer text-xs underline underline-offset-2">
                    Attachment: {attachment.contentType ?? 'unknown'}
                  </summary>
                  <pre className="mt-1 max-h-40 overflow-auto text-xs whitespace-pre-wrap break-all">
                    {JSON.stringify(attachment, null, 2)}
                  </pre>
                </details>
              )
            })}
          </div>
        )}

        {/* Timestamp */}
        {activity.timestamp && (
          <p className={`text-[10px] mt-1 ${isUser ? 'text-blue-200' : 'text-(--portal-standard-muted)'}`}>
            {fmtTime(activity.timestamp)}
          </p>
        )}
        <ActivityDetails activity={activity} />
      </div>
    </div>
  )
}

// ─── Repeated activity grouping ───────────────────────────────────────────────

function GroupedActivityRun({ run }: { run: TranscriptActivityRun }) {
  const [expanded, setExpanded] = useState(false)
  const count = run.activities.length
  const firstTs = run.activities[0]?.timestamp
  const lastTs = run.activities[count - 1]?.timestamp

  return (
    <div className="flex justify-center my-1">
      <div className="text-center">
        <button
          type="button"
          onClick={() => setExpanded(v => !v)}
          aria-expanded={expanded}
          className="inline-flex items-center gap-1 text-xs text-(--portal-standard-muted) bg-(--portal-standard-surface) px-2 py-0.5 rounded-full hover:bg-(--portal-standard-border)/30 transition-colors"
        >
          {expanded
            ? <ChevronDownIcon className="w-3 h-3" />
            : <PlusIcon className="w-3 h-3" />
          }
          <span>{run.key}</span>
          <span className="font-semibold">({count})</span>
        </button>
        {!expanded && firstTs && (
          <div className="text-[10px] text-(--portal-standard-muted) dark:text-gray-600 mt-0.5">
            {fmtTime(firstTs)}{lastTs && lastTs !== firstTs ? ` – ${fmtTime(lastTs)}` : ''}
          </div>
        )}
        {expanded && (
          <div className="mt-1 space-y-1">
            {run.activities.map((a, idx) => (
              <ActivityBubble key={`${a.id ?? ''}-${idx}`} activity={a} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Transcript row ───────────────────────────────────────────────────────────

function TranscriptRow({
  transcript,
  context,
  analysisOpen,
  onAnalysisToggle,
}: {
  transcript: TranscriptSummary
  context: AnalysisContext
  analysisOpen: boolean
  onAnalysisToggle: () => void
}) {
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<TranscriptDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'chat' | 'json'>('chat')
  const [analysisSummary, setAnalysisSummary] = useState<{ finding: Finding | null; limited: boolean } | null>(null)
  const analysisButton = useRef<HTMLButtonElement | null>(null)
  const detailRequest = useRef<AbortController | null>(null)
  const detailId = useId()
  const analyzerId = useId()

  useEffect(() => () => detailRequest.current?.abort(), [])

  const handleAnalyzed = useCallback((report: AnalysisReport) => {
    const finding = report.findings.reduce<Finding | null>((highest, current) =>
      !highest || SEVERITY_RANK[current.severity] < SEVERITY_RANK[highest.severity] ? current : highest, null)
    setAnalysisSummary({ finding, limited: report.transcriptSource === 'dataverse-activities' || report.warnings.length > 0 })
  }, [])

  const toggle = async () => {
    setOpen(!open)
    if (!open) {
      if (!detail && !detailRequest.current) {
        const controller = new AbortController()
        detailRequest.current = controller
        setLoading(true)
        setError(null)
        try {
          const res = await fetch('/api/power-platform/dataverse/transcripts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ instanceUrl: context.instanceUrl, botId: context.botId, transcriptId: transcript.id, top: 50 }),
            signal: controller.signal,
          })
          const data = await res.json()
          if (controller.signal.aborted) return
          if (!res.ok) {
            setError(data.error ?? `HTTP ${res.status}`)
          } else {
            setDetail(data)
          }
        } catch {
          if (!controller.signal.aborted) setError('Could not load this conversation. Close and reopen it to try again.')
        } finally {
          if (!controller.signal.aborted) {
            setLoading(false)
            detailRequest.current = null
          }
        }
      }
    }
  }

  const duration = fmtDuration(transcript.durationSeconds)

  return (
    <div className="border border-(--portal-standard-border) rounded-lg overflow-hidden">
      {/* Summary row */}
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={detailId}
        aria-label={`View transcript ${transcript.id}, ${fmtDate(transcript.createdOn)}`}
        className="w-full flex items-center gap-3 px-3 py-2.5 bg-(--portal-standard-panel) hover:bg-(--portal-standard-border)/30 transition-colors text-left"
      >
        {open
          ? <ChevronDownIcon className="w-4 h-4 text-(--portal-standard-muted) shrink-0" />
          : <ChevronRightIcon className="w-4 h-4 text-(--portal-standard-muted) shrink-0" />
        }
        <div className="flex-1 min-w-0 grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-0.5 text-xs">
          <span className="font-medium text-(--portal-standard-text) truncate col-span-2 sm:col-span-1">{fmtDate(transcript.createdOn)}</span>
          <span className="text-(--portal-standard-muted)">
            <UserIcon className="w-3 h-3 inline mr-0.5" />{transcript.userMessages}
            <span className="mx-1 text-gray-300">|</span>
            <CpuChipIcon className="w-3 h-3 inline mr-0.5" />{transcript.botMessages}
            <span className="text-(--portal-standard-muted)"> msgs</span>
          </span>
          {duration && (
            <span className="text-(--portal-standard-muted)">
              <ClockIcon className="w-3 h-3 inline mr-0.5" />{duration}
            </span>
          )}
          <div className="flex items-center gap-1 flex-wrap">
            {transcript.wasEscalated && (
              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text) text-[10px] font-medium">
                <ArrowsRightLeftIcon className="w-2.5 h-2.5" />Escalated
              </span>
            )}
            {transcript.topics.slice(0, 2).map(t => (
              <span key={t} className="px-1.5 py-0.5 rounded bg-(--portal-standard-info-bg) text-(--portal-standard-info-text) text-[10px] truncate max-w-[100px]">{t}</span>
            ))}
            {transcript.topics.length > 2 && (
              <span className="text-[10px] text-(--portal-standard-muted)">+{transcript.topics.length - 2}</span>
            )}
          </div>
        </div>
      </button>
      <div className="portal-card flex flex-wrap items-center gap-2 px-3 py-2">
        <button ref={analysisButton} type="button" className="portal-btn portal-btn-secondary portal-btn-sm"
          aria-expanded={analysisOpen} aria-controls={analyzerId}
          aria-label={`${analysisOpen ? 'Close analysis for' : 'Analyze'} transcript ${transcript.id}`}
          onClick={onAnalysisToggle}>
          {analysisOpen ? 'Close analysis' : 'Analyze'}
        </button>
        <Link
          className="portal-btn portal-btn-secondary portal-btn-sm"
          aria-label={`Debug transcript ${transcript.id} step by step`}
          href={`/power-platform/copilot-studio/agent-debugger?${new URLSearchParams({
            instanceUrl: context.instanceUrl,
            botId: context.botId,
            transcriptId: transcript.id,
            ...(context.botName ? { agentName: context.botName } : {}),
          }).toString()}`}
        >
          Debug
        </Link>
        {analysisSummary && (
          <span className={`portal-standard-status max-w-full ${
            analysisSummary.finding?.severity === 'critical' ? 'portal-standard-status-danger'
              : analysisSummary.finding?.severity === 'warning' ? 'portal-standard-status-warning'
                : 'portal-standard-surface'
          }`}>
            <span className="min-w-0 break-words">
              Last analysis: {analysisSummary.finding
                ? `${analysisSummary.finding.severity}: ${analysisSummary.finding.title}`
                : 'No findings in available data'}
              {analysisSummary.limited ? ' · Limited analysis' : ''}
            </span>
          </span>
        )}
      </div>
      <div id={analyzerId} hidden={!analysisOpen}>
        {analysisOpen && (
          <div className="p-3">
            <AgentAnalyzerPanel {...context} transcriptId={transcript.id} onAnalyzed={handleAnalyzed} />
            <button type="button" className="portal-btn portal-btn-secondary mt-3" onClick={() => {
              onAnalysisToggle()
              analysisButton.current?.focus()
            }}>Back to transcript</button>
          </div>
        )}
      </div>

      {/* Conversation detail */}
      <div id={detailId} hidden={!open}>
        {open && <div className="border-t border-(--portal-standard-border) bg-(--portal-standard-surface) px-4 py-3">
          {loading && (
            <div className="flex items-center justify-center py-6 gap-2 text-sm text-(--portal-standard-muted)">
              <div className="w-4 h-4 border-2 border-(--portal-standard-info-text) border-t-transparent rounded-full animate-spin" />
              Loading conversation…
            </div>
          )}
          {error && (
            <div className="flex items-start gap-2 text-sm text-(--portal-standard-danger-text) py-3">
              <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
          {detail && (
            <TranscriptFilesProvider activities={detail.activities} files={detail.fileAttachments ?? []}>
            <div className="space-y-2">
              <TranscriptFileList
                files={detail.fileAttachments ?? []}
                scope={{ instanceUrl: context.instanceUrl, botId: context.botId, transcriptId: transcript.id }}
              />
              {/* View mode toggle */}
              <div className="flex items-center justify-end gap-1">
                <button
                  type="button"
                  onClick={() => setViewMode('chat')}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors ${
                    viewMode === 'chat'
                      ? 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
                      : 'text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30'
                  }`}
                >
                  <ChatBubbleLeftRightIcon className="w-3.5 h-3.5" />
                  Chat
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('json')}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-medium transition-colors ${
                    viewMode === 'json'
                      ? 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
                      : 'text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30'
                  }`}
                >
                  <CodeBracketIcon className="w-3.5 h-3.5" />
                  JSON
                </button>
              </div>

              {viewMode === 'chat' ? (
                <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                  {(() => {
                    const visible = detail.activities.filter(a => !isHiddenActivity(a))
                    if (visible.length === 0) return <p className="text-xs text-(--portal-standard-muted) text-center py-4">No messages recorded.</p>
                    const grouped = groupRepeatedActivities(visible)
                    return grouped.map((item, i) => (
                      isActivityRun(item)
                        ? <GroupedActivityRun key={`run-${item.key}-${i}`} run={item} />
                        : <ActivityBubble key={`${item.id ?? ''}-${i}`} activity={item} />
                    ))
                  })()}
                </div>
              ) : (
                <pre className="max-h-96 overflow-auto rounded-lg bg-gray-900 dark:bg-(--portal-standard-surface) text-gray-100 text-xs p-3 whitespace-pre-wrap break-all">
                  {detail.rawContent
                    ? (() => { try { return JSON.stringify(JSON.parse(detail.rawContent), null, 2) } catch { return detail.rawContent } })()
                    : JSON.stringify({ activities: detail.activities }, null, 2)}
                </pre>
              )}
            </div>
            </TranscriptFilesProvider>
          )}
        </div>}
      </div>
    </div>
  )
}

// ─── Main Panel ───────────────────────────────────────────────────────────────

export default function TranscriptsPanel(props: AnalysisContext) {
  return <ScopedTranscriptsPanel key={JSON.stringify([props.instanceUrl, props.botId])} {...props} />
}

function ScopedTranscriptsPanel(context: AnalysisContext) {
  const { botId, instanceUrl } = context
  const [transcripts, setTranscripts] = useState<TranscriptSummary[]>([])
  const [totalCount, setTotalCount] = useState<number | null>(null)
  /** Dataverse caps `@odata.count` at 5,000; when true the real total is higher. */
  const [countCapped, setCountCapped] = useState(false)
  const [page, setPage] = useState(0)
  /**
   * Dataverse paging is cursor-based, so pages are not addressable by index.
   * `cursors[n]` is the `@odata.nextLink` that loads page `n`; page 0 is `null`.
   */
  const [cursors, setCursors] = useState<(string | null)[]>([null])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [analysisId, setAnalysisId] = useState<string | null>(null)
  const listRequest = useRef<AbortController | null>(null)
  const dateRangeId = useId()

  // Date range: last 30 days by default
  const [days, setDays] = useState(30)

  const load = useCallback(async (pageNum: number, dayWindow: number, cursor: string | null) => {
    listRequest.current?.abort()
    const controller = new AbortController()
    listRequest.current = controller
    setAnalysisId(null)
    setTranscripts([])
    setLoading(true)
    setError(null)
    try {
      const endDate = new Date().toISOString()
      const startDate = new Date(Date.now() - dayWindow * 24 * 60 * 60 * 1000).toISOString()
      const res = await fetch('/api/power-platform/dataverse/transcripts', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          botId,
          top: PAGE_SIZE,
          startDate,
          endDate,
          ...(cursor ? { nextLink: cursor } : {}),
        }),
      })
      const data = await res.json()
      if (controller.signal.aborted) return
      if (!res.ok) {
        setError(data.error ?? `HTTP ${res.status}`)
        return
      }
      setTranscripts(data.transcripts ?? [])
      setNextCursor(data.nextLink ?? null)
      // Only the first page reports a count; later pages send null, meaning "unchanged".
      if (typeof data.totalCount === 'number') {
        setTotalCount(data.totalCount)
        setCountCapped(data.totalCountLimitExceeded === true)
      }
      setCursors(prev => {
        const next = prev.slice(0, pageNum + 1)
        next[pageNum] = cursor
        if (typeof data.nextLink === 'string') next[pageNum + 1] = data.nextLink
        return next
      })
    } catch {
      if (!controller.signal.aborted) setError('Could not load transcripts. Try Refresh.')
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [botId, instanceUrl])

  useEffect(() => {
    setPage(0)
    setAnalysisId(null)
    setCursors([null])
    setNextCursor(null)
    setTotalCount(null)
    setCountCapped(false)
    void load(0, days, null)
    return () => listRequest.current?.abort()
  }, [load, days])

  const goToPage = (target: number, cursor: string | null) => {
    setPage(target)
    setAnalysisId(null)
    void load(target, days, cursor)
  }

  /** Cursors go stale on refresh, so start the chain over rather than reusing them. */
  const reloadFromStart = () => {
    setPage(0)
    setAnalysisId(null)
    setCursors([null])
    setNextCursor(null)
    void load(0, days, null)
  }

  const countLabel = totalCount === null
    ? null
    : `${totalCount.toLocaleString()}${countCapped ? '+' : ''} transcript${totalCount === 1 && !countCapped ? '' : 's'}`

  return (
    <div className="space-y-3">
      {/* Toolbar */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1.5 text-sm text-(--portal-standard-muted)">
          <ChatBubbleLeftRightIcon className="w-4 h-4" />
          <span role="status" className="font-medium">
            {loading ? 'Loading…' : error ? 'Transcripts could not be loaded.' : countLabel ?? 'No transcripts'}
          </span>
        </div>
        <div className="flex items-center gap-1 ml-auto">
          <label htmlFor={dateRangeId} className="text-xs text-(--portal-standard-muted)">Last</label>
          <select
            id={dateRangeId}
            value={days}
            onChange={e => setDays(Number(e.target.value))}
            className="text-xs border border-(--portal-standard-border) rounded px-2 py-1 bg-(--portal-standard-panel) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
          >
            <option value={7}>7 days</option>
            <option value={14}>14 days</option>
            <option value={30}>30 days</option>
            <option value={60}>60 days</option>
            <option value={90}>90 days</option>
          </select>
          <button
            type="button"
            onClick={reloadFromStart}
            disabled={loading}
            className="p-1 rounded hover:bg-(--portal-standard-border)/30 transition-colors"
            title="Refresh"
            aria-label="Refresh transcripts"
          >
            <ArrowPathIcon className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-(--portal-standard-info-text)' : 'text-(--portal-standard-muted)'}`} />
          </button>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) text-sm">
          <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* Empty */}
      {!loading && !error && transcripts.length === 0 && (
        <div className="py-10 text-center text-sm text-(--portal-standard-muted)">
          <ChatBubbleLeftRightIcon className="w-10 h-10 mx-auto mb-2 text-gray-300 dark:text-gray-600" />
          No transcripts found in the last {days} days.
        </div>
      )}

      {/* Transcript list */}
      {transcripts.length > 0 && (
        <div className="space-y-2">
          {transcripts.map(t => (
            <TranscriptRow
              key={t.id}
              transcript={t}
              context={context}
              analysisOpen={analysisId === t.id}
              onAnalysisToggle={() => setAnalysisId(prev => prev === t.id ? null : t.id)}
            />
          ))}
        </div>
      )}

      {/* Pagination */}
      {(page > 0 || nextCursor) && (
        <div className="flex items-center justify-between pt-2">
          <span className="text-xs text-(--portal-standard-muted)">
            Page {page + 1}{countLabel ? ` · ${countLabel}` : ''}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={page === 0 || loading}
              onClick={() => goToPage(0, null)}
              className="p-1 rounded hover:bg-(--portal-standard-border)/30 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              title="First page"
              aria-label="First page"
            >
              <ChevronDoubleLeftIcon className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={page === 0 || loading}
              onClick={() => goToPage(page - 1, page - 1 === 0 ? null : cursors[page - 1] ?? null)}
              className="p-1 rounded hover:bg-(--portal-standard-border)/30 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              title="Previous page"
              aria-label="Previous page"
            >
              <ChevronLeftIcon className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={!nextCursor || loading}
              onClick={() => { if (nextCursor) goToPage(page + 1, nextCursor) }}
              className="p-1 rounded hover:bg-(--portal-standard-border)/30 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              title="Next page"
              aria-label="Next page"
            >
              <ChevronRightIcon className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
