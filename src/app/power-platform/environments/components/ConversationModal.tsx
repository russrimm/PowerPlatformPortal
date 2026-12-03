"use client"

import { useState, useEffect, useMemo } from "react"
import {
  XMarkIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  MagnifyingGlassIcon,
  ArrowsRightLeftIcon,
  ClockIcon,
  UserIcon,
  CpuChipIcon,
  ExclamationTriangleIcon,
  ChatBubbleLeftRightIcon,
  TagIcon,
  ArrowDownTrayIcon,
} from "@heroicons/react/24/outline"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { AccessStateNotice } from '@/components/ui/access-state'
import { resolveAccessState, type AccessFailure } from '@/lib/accessState'
import { formatAbsoluteDateTime, formatTimeOfDay } from '@/lib/time'
import { csvSafeCell } from '@/lib/exportUtils'

interface ConversationMessage {
  role: "user" | "agent" | "system"
  text: string
  timestamp?: number | string
  eventType?: string
  topicName?: string
}

interface ConversationItem {
  conversationtranscriptid: string
  name: string
  content: string
  createdon: string
  modifiedon: string
  _ownerid_value?: string
  '_ownerid_value@OData.Community.Display.V1.FormattedValue'?: string
  _bot_conversationtranscriptid_value?: string
  '_bot_conversationtranscriptid_value@OData.Community.Display.V1.FormattedValue'?: string
  metadata?: {
    conversationId?: string
    channel?: string
    userId?: string
    duration?: number
  }
}

interface ConversationModalProps {
  isOpen: boolean
  onClose: () => void
  conversations: ConversationItem[]
  userDisplayNames: Record<string, string>
  fetchUserDisplayName: (userId: string) => Promise<void>
  isLoading?: boolean
  /** Why the transcripts could not be loaded. Kept apart from an empty list so a failure is never read as "no transcripts". */
  error?: string | null
  /** Status and body of the failed request, used to name the cause (for example a missing Dataverse role). */
  failure?: AccessFailure | null
  onRetry?: () => void
}

interface ConversationAnalysis {
  messages: ConversationMessage[]
  userTurns: number
  agentTurns: number
  wasEscalated: boolean
  topics: string[]
  firstUserMessage: string | null
  duration: string
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function extractAadObjectId(content: string): string | null {
  try {
    const parsed = JSON.parse(content)
    if (parsed?.activities && Array.isArray(parsed.activities)) {
      for (const activity of parsed.activities) {
        if (activity?.from?.role === 1 && activity.from.aadObjectId) {
          return activity.from.aadObjectId as string
        }
      }
    }
    return null
  } catch {
    return null
  }
}

function formatTimestamp(ts: number | string | undefined): string {
  if (!ts) return "—"
  return formatAbsoluteDateTime(ts, "—")
}

function formatTime(ts: number | string | undefined): string {
  if (ts == null) return ""
  // Copilot Studio timestamps can be Unix epoch seconds (integer)
  const value = typeof ts === "number" ? ts * 1000 : ts
  return formatTimeOfDay(value, "")
}

const SKIP_TYPES = new Set(["trace"])
const SKIP_NAMES = new Set([
  "startConversation", "DynamicPlanReceived", "DynamicPlanReceivedDebug",
  "DynamicPlanStepTriggered", "DynamicPlanStepBindUpdate", "ReasoningTraceData",
  "DynamicPlanStepFinished",
])

function analyzeConversation(content: string): ConversationAnalysis {
  const messages: ConversationMessage[] = []
  let wasEscalated = false
  const topicsSet = new Set<string>()
  let firstUserMessage: string | null = null
  let firstTs: number | null = null
  let lastTs: number | null = null

  try {
    const parsed = JSON.parse(content)

    // Normalize to raw activities array (handles multiple Dataverse formats)
    let raw: any[] = []
    if (Array.isArray(parsed?.activities)) raw = parsed.activities
    else if (Array.isArray(parsed)) raw = parsed
    else if (Array.isArray(parsed?.messages)) raw = parsed.messages
    else if (Array.isArray(parsed?.transcript)) raw = parsed.transcript
    // Double-encoded format: { text: "<json string>" }
    if (raw.length === 0 && typeof parsed?.text === "string") {
      try {
        const inner = JSON.parse(parsed.text)
        if (Array.isArray(inner?.activities)) raw = inner.activities
      } catch { /* ignore */ }
    }

    for (const a of raw) {
      if (!a || typeof a !== "object") continue

      // Escalation detection
      if (a.type === "handoff" || a?.channelData?.escalated === true) wasEscalated = true

      // Topic extraction
      const topic = a?.channelData?.topicName
      if (typeof topic === "string" && topic.trim()) topicsSet.add(topic.trim())

      // Timestamp tracking for duration
      const rawTs = a.timestamp
      const ts = typeof rawTs === "number" ? rawTs * 1000 : typeof rawTs === "string" ? Date.parse(rawTs) : NaN
      if (Number.isFinite(ts)) {
        if (firstTs === null || ts < firstTs) firstTs = ts
        if (lastTs === null || ts > lastTs) lastTs = ts
      }

      // Skip diagnostic noise
      if (SKIP_TYPES.has(a.type) || SKIP_NAMES.has(a.name)) continue

      const rawRole = a?.from?.role ?? a?.role
      const role: ConversationMessage["role"] =
        rawRole === "user" || rawRole === 1 ? "user" :
        rawRole === "bot" || rawRole === 0 || rawRole === "agent" ? "agent" :
        "system"

      const text = typeof a.text === "string" ? a.text.trim() : ""
      const isHandoff = a.type === "handoff"

      if (text || isHandoff) {
        messages.push({
          role: isHandoff ? "system" : role,
          text: isHandoff ? "Escalated to human agent" : text,
          timestamp: a.timestamp,
          eventType: a.type,
          topicName: a?.channelData?.topicName,
        })
        if (firstUserMessage === null && role === "user" && text) {
          firstUserMessage = text
        }
      }
    }
  } catch { /* ignore parse errors */ }

  const userTurns = messages.filter(m => m.role === "user").length
  const agentTurns = messages.filter(m => m.role === "agent").length

  let duration = "—"
  if (firstTs !== null && lastTs !== null) {
    const secs = Math.round((lastTs - firstTs) / 1000)
    if (secs < 60) duration = `${secs}s`
    else { const m = Math.floor(secs / 60), s = secs % 60; duration = s > 0 ? `${m}m ${s}s` : `${m}m` }
  }

  return { messages, userTurns, agentTurns, wasEscalated, topics: [...topicsSet], firstUserMessage, duration }
}

function exportJSON(conv: ConversationItem, messages: ConversationMessage[]) {
  const blob = new Blob([JSON.stringify({ id: conv.conversationtranscriptid, createdOn: conv.createdon, messages }, null, 2)], { type: "application/json" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a"); a.href = url; a.download = `transcript-${conv.conversationtranscriptid}.json`; a.click(); URL.revokeObjectURL(url)
}

function exportCSV(conv: ConversationItem, messages: ConversationMessage[]) {
  const rows = [["Timestamp", "Role", "Message"], ...messages.map(m => [formatTimestamp(m.timestamp), m.role, m.text])]
  const blob = new Blob([rows.map(r => r.map(csvSafeCell).join(",")).join("\n")], { type: "text/csv" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a"); a.href = url; a.download = `transcript-${conv.conversationtranscriptid}.csv`; a.click(); URL.revokeObjectURL(url)
}

function exportText(conv: ConversationItem, messages: ConversationMessage[]) {
  const text = messages.map(m => `[${formatTimestamp(m.timestamp)}] ${m.role.toUpperCase()}: ${m.text}`).join("\n\n")
  const blob = new Blob([text], { type: "text/plain" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a"); a.href = url; a.download = `transcript-${conv.conversationtranscriptid}.txt`; a.click(); URL.revokeObjectURL(url)
}

// ── Message Bubble ─────────────────────────────────────────────────────────────

function MessageBubble({ msg }: { msg: ConversationMessage }) {
  const isUser = msg.role === "user"
  const isSystem = msg.role === "system"

  if (isSystem) {
    const isHandoff = msg.eventType === "handoff"
    return (
      <div className="flex justify-center my-1">
        <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium ${
          isHandoff
            ? "bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text) border border-(--portal-standard-warning-text)/30"
            : "bg-(--portal-standard-surface) text-(--portal-standard-muted)"
        }`}>
          {isHandoff && <ExclamationTriangleIcon className="w-3 h-3" />}
          {msg.topicName ? `Topic: ${msg.topicName}` : msg.text}
        </span>
      </div>
    )
  }

  return (
    <div className={`flex items-end gap-2 ${isUser ? "flex-row-reverse" : "flex-row"}`}>
      <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${isUser ? "bg-(--portal-standard-action)" : "bg-gray-500 dark:bg-(--portal-standard-border)/60"}`}>
        {isUser
          ? <UserIcon className="w-3.5 h-3.5 text-white" />
          : <CpuChipIcon className="w-3.5 h-3.5 text-white" />
        }
      </div>
      <div className={`max-w-[80%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
        isUser
          ? "bg-(--portal-standard-action) text-white rounded-br-sm"
          : "bg-(--portal-standard-surface) text-(--portal-standard-text) rounded-bl-sm"
      }`}>
        <p className={`text-[10px] font-semibold mb-1 ${isUser ? "text-blue-200" : "text-(--portal-standard-muted)"}`}>
          {isUser ? "User" : "Agent"}
          {msg.timestamp && <span className="ml-2 font-normal opacity-80">{formatTime(msg.timestamp)}</span>}
        </p>
        <p className="whitespace-pre-wrap break-words">{msg.text}</p>
      </div>
    </div>
  )
}

// ── Conversation Row (accordion) ───────────────────────────────────────────────

function ConversationRow({
  conv,
  userName,
  isExpanded,
  onToggle,
}: {
  conv: ConversationItem
  userName: string | undefined
  isExpanded: boolean
  onToggle: () => void
}) {
  const analysis = useMemo(() => analyzeConversation(conv.content), [conv.content])
  const agentName = conv["_bot_conversationtranscriptid_value@OData.Community.Display.V1.FormattedValue"]
  const displayUser = userName ?? conv["_ownerid_value@OData.Community.Display.V1.FormattedValue"] ?? "Unknown User"

  return (
    <div className={`border rounded-xl overflow-hidden transition-all duration-200 ${
      isExpanded
      ? "border-(--portal-standard-info-text) shadow-md"
      : "border-(--portal-standard-border) hover:border-(--portal-standard-border)"
    }`}>
      {/* Row header (always visible) */}
      <button
        type="button"
        onClick={onToggle}
        className={`w-full flex items-start gap-3 px-4 py-3.5 text-left transition-colors ${
          isExpanded
            ? "bg-(--portal-standard-info-bg)"
            : "bg-(--portal-standard-panel) hover:bg-(--portal-standard-border)/30"
        }`}
      >
        {/* Chevron */}
        <div className="mt-0.5 shrink-0 text-(--portal-standard-muted)">
          {isExpanded
            ? <ChevronDownIcon className="w-4 h-4 text-(--portal-standard-info-text)" />
            : <ChevronRightIcon className="w-4 h-4" />
          }
        </div>

        {/* Main info */}
        <div className="flex-1 min-w-0">
          {/* Line 1: participants + timestamp */}
          <div className="flex items-center gap-2 flex-wrap mb-1.5">
            <span className="text-sm font-semibold text-(--portal-standard-text) truncate max-w-[200px]">
              {agentName ?? "Unknown Agent"}
            </span>
            <ArrowsRightLeftIcon className="w-3.5 h-3.5 text-(--portal-standard-muted) shrink-0" />
            <span className="text-sm text-(--portal-standard-muted) truncate max-w-[180px]">
              {displayUser}
            </span>
            <span className="ml-auto text-xs text-(--portal-standard-muted) shrink-0 tabular-nums">
              {formatTimestamp(conv.createdon)}
            </span>
          </div>

          {/* Line 2: metrics + badges */}
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 text-xs text-(--portal-standard-muted)">
              <ChatBubbleLeftRightIcon className="w-3 h-3" />
              {analysis.userTurns + analysis.agentTurns} msgs
            </span>
            <span className="inline-flex items-center gap-1 text-xs text-(--portal-standard-muted)">
              <UserIcon className="w-3 h-3" />
              {analysis.userTurns} user
            </span>
            {analysis.duration !== "—" && (
              <span className="inline-flex items-center gap-1 text-xs text-(--portal-standard-muted)">
                <ClockIcon className="w-3 h-3" />
                {analysis.duration}
              </span>
            )}
            {analysis.wasEscalated && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text) border border-(--portal-standard-warning-text)/30">
                <ExclamationTriangleIcon className="w-2.5 h-2.5" />
                Escalated
              </span>
            )}
            {analysis.topics.slice(0, 2).map(t => (
              <span key={t} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-(--portal-standard-info-bg) text-(--portal-standard-info-text) border border-(--portal-standard-info-text)/30 max-w-[130px] truncate">
                <TagIcon className="w-2.5 h-2.5 shrink-0" />
                {t}
              </span>
            ))}
            {analysis.topics.length > 2 && (
              <span className="text-[10px] text-(--portal-standard-muted)">+{analysis.topics.length - 2}</span>
            )}
          </div>

          {/* Line 3: first message preview (collapsed only) */}
          {!isExpanded && analysis.firstUserMessage && (
            <p className="mt-1.5 text-xs text-(--portal-standard-muted) truncate italic">
              &ldquo;{analysis.firstUserMessage}&rdquo;
            </p>
          )}
        </div>
      </button>

      {/* Expanded: full transcript + export */}
      {isExpanded && (
        <div className="border-t border-(--portal-standard-border)">
          <div className="px-4 py-4 max-h-[440px] overflow-y-auto space-y-3 bg-(--portal-standard-surface)">
            {analysis.messages.length === 0 ? (
              <p className="text-center text-sm text-(--portal-standard-muted) py-10">
                No readable messages in this transcript
              </p>
            ) : (
              analysis.messages.map((msg, i) => <MessageBubble key={i} msg={msg} />)
            )}
          </div>

          {/* Export bar */}
          <div className="flex items-center gap-1 px-4 py-2.5 border-t border-(--portal-standard-border) bg-(--portal-standard-surface)">
            <ArrowDownTrayIcon className="w-3.5 h-3.5 text-(--portal-standard-muted) mr-1" />
            <span className="text-xs text-(--portal-standard-muted) mr-1">Export:</span>
            {[
              { label: "JSON", fn: () => exportJSON(conv, analysis.messages) },
              { label: "CSV", fn: () => exportCSV(conv, analysis.messages) },
              { label: "Text", fn: () => exportText(conv, analysis.messages) },
            ].map(({ label, fn }) => (
              <button
                key={label}
                onClick={fn}
                className="text-xs text-(--portal-standard-muted) hover:text-(--portal-standard-info-text) transition-colors px-2 py-0.5 rounded hover:bg-(--portal-standard-info-bg)"
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

// ── Main Modal ─────────────────────────────────────────────────────────────────

export default function ConversationModal({
  isOpen,
  onClose,
  conversations,
  userDisplayNames,
  fetchUserDisplayName,
  isLoading = false,
  error = null,
  failure = null,
  onRetry,
}: ConversationModalProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [searchTerm, setSearchTerm] = useState("")
  const [filterEscalated, setFilterEscalated] = useState(false)

  // Decided by the server's own flags and codes (see `resolveAccessState`), never guessed from a status alone.
  const access = useMemo(
    () => (failure ? resolveAccessState(failure, { subject: 'conversation transcripts', canRetry: Boolean(onRetry) }) : null),
    [failure, onRetry],
  )
  const hasFailed = !isLoading && Boolean(error)
  useEffect(() => {
    if (!isOpen) return
    conversations.forEach(conv => {
      const aadObjectId = extractAadObjectId(conv.content)
      if (aadObjectId) fetchUserDisplayName(aadObjectId)
    })
  }, [isOpen, conversations, fetchUserDisplayName])

  useEffect(() => {
    if (!isOpen) { setExpandedId(null); setSearchTerm(""); setFilterEscalated(false) }
  }, [isOpen])

  if (!isOpen) return null

  const totalEscalated = conversations.filter(c =>
    c.content.includes('"handoff"') || c.content.includes('"escalated":true')
  ).length

  const filtered = conversations.filter(conv => {
    if (filterEscalated && !conv.content.includes('"handoff"') && !conv.content.includes('"escalated":true')) return false
    if (!searchTerm) return true
    const q = searchTerm.toLowerCase()
    const agentName = (conv["_bot_conversationtranscriptid_value@OData.Community.Display.V1.FormattedValue"] ?? "").toLowerCase()
    const aadObjectId = extractAadObjectId(conv.content)
    const userName = (aadObjectId ? userDisplayNames[aadObjectId] : undefined) ?? ""
    const ownerName = (conv["_ownerid_value@OData.Community.Display.V1.FormattedValue"] ?? "").toLowerCase()
    return agentName.includes(q) || userName.toLowerCase().includes(q) || ownerName.includes(q) || conv.content.toLowerCase().includes(q)
  })

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-xl shadow-2xl bg-(--portal-standard-panel) border border-(--portal-standard-border) overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 bg-(--portal-standard-surface) border-b border-(--portal-standard-border) shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-(--portal-standard-info-text)/10 flex items-center justify-center shrink-0">
              <ChatBubbleLeftRightIcon className="w-5 h-5 text-(--portal-standard-info-text)" />
            </div>
            <div>
              <DialogTitle className="text-base font-semibold text-(--portal-standard-text) dark:text-white leading-tight">
                Conversation Transcripts
              </DialogTitle>
              <DialogDescription className="text-xs text-(--portal-standard-muted)">
                {isLoading ? "Loading…" : hasFailed ? "Could not be loaded" : (
                  <>
                    {conversations.length} transcript{conversations.length !== 1 ? "s" : ""}
                    {totalEscalated > 0 && (
                      <span className="ml-2 text-(--portal-standard-warning-text)">
                        · {totalEscalated} escalated ({Math.round(totalEscalated / conversations.length * 100)}%)
                      </span>
                    )}
                  </>
                )}
              </DialogDescription>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-(--portal-standard-muted) hover:text-(--portal-standard-muted) dark:hover:text-white rounded-lg hover:bg-(--portal-standard-border)/30 transition-colors"
            aria-label="Close"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Search + filter bar */}
        {!hasFailed && (
        <div className="flex items-center gap-2 px-4 py-3 border-b border-(--portal-standard-border) bg-(--portal-standard-panel) shrink-0">
          <div className="relative flex-1">
            <MagnifyingGlassIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-(--portal-standard-muted) pointer-events-none" />
            <input
              aria-label="Search conversation transcripts"
              type="text"
              placeholder="Search by agent, user, or content…"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="w-full pl-9 pr-4 py-2 text-sm rounded-lg bg-(--portal-standard-surface) border border-transparent focus:border-(--portal-standard-info-text) focus:outline-none focus:bg-white dark:focus:bg-(--portal-standard-border)/30 text-(--portal-standard-text) placeholder:text-(--portal-standard-muted) transition-all"
            />
          </div>
          <button
            onClick={() => setFilterEscalated(v => !v)}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border transition-all whitespace-nowrap ${
              filterEscalated
                ? "bg-(--portal-standard-warning-bg) border-(--portal-standard-warning-text)/30 text-(--portal-standard-warning-text)"
                : "bg-(--portal-standard-surface) border-transparent text-(--portal-standard-muted) hover:border-(--portal-standard-border)"
            }`}
          >
            <ExclamationTriangleIcon className="w-3.5 h-3.5" />
            Escalated only
          </button>
        </div>
        )}

        {/* Transcript list */}
          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-2 bg-(--portal-standard-surface)">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center py-20 gap-3">
              <div className="w-8 h-8 border-2 border-(--portal-standard-info-text) border-t-transparent rounded-full animate-spin" />
              <span className="text-sm text-(--portal-standard-muted)">Loading transcripts…</span>
            </div>
          ) : hasFailed ? (
            access ? (
              <AccessStateNotice state={access} headingLevel={3} onRetry={onRetry} />
            ) : (
              <section role="alert" className="portal-severity-surface portal-severity-critical min-w-0 p-4 text-sm">
                <h3 className="text-base font-semibold">Transcripts could not be loaded</h3>
                <p className="mt-1 break-words">{error}</p>
                {onRetry && (
                  <button type="button" className="portal-btn portal-btn-primary portal-btn-sm mt-3" onClick={onRetry}>
                    Try again
                  </button>
                )}
              </section>
            )
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-(--portal-standard-muted)">
              <ChatBubbleLeftRightIcon className="w-10 h-10 mb-3 opacity-40" />
              <p className="text-sm">
                {searchTerm || filterEscalated ? "No transcripts match your filters" : "No transcripts available"}
              </p>
            </div>
          ) : (
            filtered.map(conv => {
              const aadObjectId = extractAadObjectId(conv.content)
              const userName = aadObjectId ? userDisplayNames[aadObjectId] : undefined
              return (
                <ConversationRow
                  key={conv.conversationtranscriptid}
                  conv={conv}
                  userName={userName}
                  isExpanded={expandedId === conv.conversationtranscriptid}
                  onToggle={() => setExpandedId(prev =>
                    prev === conv.conversationtranscriptid ? null : conv.conversationtranscriptid
                  )}
                />
              )
            })
          )}
        </div>

        {/* Footer count */}
        {!isLoading && !hasFailed && filtered.length > 0 && (
          <div className="px-4 py-2 border-t border-(--portal-standard-border) bg-(--portal-standard-panel) shrink-0">
            <p className="text-xs text-(--portal-standard-muted) text-center">
              Showing {filtered.length} of {conversations.length} transcripts
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
