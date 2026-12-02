'use client'

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowPathIcon,
  ArrowUpTrayIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  MagnifyingGlassIcon,
  SparklesIcon,
  XCircleIcon,
} from '@heroicons/react/24/outline'
import type {
  AnalysisReport,
  Finding,
  ToolAnalysis,
} from '@/lib/copilot-studio/analyzer'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { classifyAuthFailure } from '@/lib/clientAuthRecovery'
import { formatAbsoluteDateTime, parseDateValue } from '@/lib/time'

interface TranscriptListItem {
  id: string
  createdOn: string
  messageCount: number
  userMessages: number
  botMessages: number
}

interface Props {
  instanceUrl: string
  botId: string
  botName?: string
  template?: string | null
  orchestration?: string | null
  authenticationMode?: string | null
  transcriptId?: string
  onAnalyzed?: (report: AnalysisReport) => void
}

type SectionKey = 'findings' | 'overview' | 'knowledge' | 'tools' | 'groundedness' | 'crossref' | 'credit'

const SEVERITY_ICON: Record<Finding['severity'], typeof ExclamationTriangleIcon> = {
  critical: XCircleIcon,
  warning: ExclamationTriangleIcon,
  info: InformationCircleIcon,
}

const SEVERITY_CLASS: Record<Finding['severity'], string> = {
  critical: 'text-(--portal-standard-danger-text)',
  warning: 'text-(--portal-standard-warning-text)',
  info: 'text-(--portal-standard-info-text)',
}

const SEVERITY_BG: Record<Finding['severity'], string> = {
  critical: 'border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg)/60',
  warning: 'border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg)/60',
  info: 'border-(--portal-standard-info-text)/30 bg-(--portal-standard-info-bg)/60',
}

const SEVERITY_LABEL: Record<Finding['severity'], string> = {
  critical: 'Critical',
  warning: 'Warning',
  info: 'Info',
}

function formatDate(iso: string): string {
  const date = parseDateValue(iso)
  return date ? formatAbsoluteDateTime(date) : iso
}

type ToolUsageRow = ToolAnalysis['usage'][number]

const TOOL_USAGE_COLUMNS: DataTableColumn<ToolUsageRow>[] = [
  { key: 'name', header: 'Tool', rowHeader: true, className: 'font-mono text-xs wrap-anywhere', cell: (row) => row.name },
  { key: 'count', header: 'Calls', numeric: true, cell: (row) => row.count, exportValue: (row) => row.count },
  { key: 'completed', header: 'Completed', numeric: true, cell: (row) => row.completed, exportValue: (row) => row.completed },
  {
    key: 'failed',
    header: 'Failed',
    numeric: true,
    cell: (row) => <span className="text-(--portal-standard-danger-text)">{row.failed}</span>,
    exportValue: (row) => row.failed,
  },
  {
    key: 'hiddenFailed',
    header: 'Hidden',
    numeric: true,
    cell: (row) => <span className="text-(--portal-standard-warning-text)">{row.hiddenFailed}</span>,
    exportValue: (row) => row.hiddenFailed,
  },
]

function FindingRow({ finding }: { finding: Finding }) {
  const Icon = SEVERITY_ICON[finding.severity]
  return (
    <li className={`rounded-lg border p-3 flex items-start gap-3 ${SEVERITY_BG[finding.severity]}`}>
      <Icon className={`w-5 h-5 shrink-0 mt-0.5 ${SEVERITY_CLASS[finding.severity]}`} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`text-[10px] font-semibold uppercase tracking-wider ${SEVERITY_CLASS[finding.severity]}`}>
            {SEVERITY_LABEL[finding.severity]}
          </span>
          <span className="text-[10px] uppercase tracking-wider text-(--portal-standard-muted)">
            {finding.category}
          </span>
          {finding.turnIndex !== undefined && (
            <span className="text-[10px] font-medium text-(--portal-standard-muted)">
              Turn {finding.turnIndex}
            </span>
          )}
        </div>
        <p className="text-sm font-medium text-(--portal-standard-text) mt-0.5">{finding.title}</p>
        {finding.detail && (
          <p className="text-xs text-(--portal-standard-muted) mt-1 whitespace-pre-wrap break-words">
            {finding.detail}
          </p>
        )}
      </div>
    </li>
  )
}

function Section({
  id,
  title,
  count,
  open,
  onToggle,
  children,
}: {
  id: SectionKey
  title: string
  count?: string | number
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  const instanceId = useId()
  const panelId = `${instanceId}-${id}`
  return (
    <div className="rounded-2xl border border-(--portal-standard-border) bg-(--portal-standard-panel) overflow-hidden">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={panelId}
        className="w-full flex items-center gap-2 px-4 py-3 text-left hover:bg-(--portal-standard-border)/30 transition"
      >
        {open ? (
          <ChevronDownIcon className="w-4 h-4 text-(--portal-standard-muted)" />
        ) : (
          <ChevronRightIcon className="w-4 h-4 text-(--portal-standard-muted)" />
        )}
        <span className="text-sm font-semibold text-(--portal-standard-text) flex-1">{title}</span>
        {count !== undefined && (
          <span className="text-xs text-(--portal-standard-muted) font-medium">{count}</span>
        )}
      </button>
      <div id={panelId} hidden={!open} className="px-4 pb-4 border-t border-(--portal-standard-border)">
        {open && <div className="pt-3">{children}</div>}
      </div>
    </div>
  )
}

export default function AgentAnalyzerPanel(props: Props) {
  return <ScopedAgentAnalyzerPanel key={JSON.stringify([props.instanceUrl, props.botId, props.transcriptId])} {...props} />
}

function ScopedAgentAnalyzerPanel({
  instanceUrl,
  botId,
  botName,
  template,
  orchestration,
  authenticationMode,
  transcriptId,
  onAnalyzed,
}: Props) {
  const [transcripts, setTranscripts] = useState<TranscriptListItem[]>([])
  const [transcriptsLoading, setTranscriptsLoading] = useState(false)
  const [transcriptsError, setTranscriptsError] = useState<string | null>(null)
  const [search, setSearch] = useState('')

  const [selectedTranscriptId, setSelectedTranscriptId] = useState<string | null>(null)
  const [uploadedName, setUploadedName] = useState<string | null>(null)

  const [report, setReport] = useState<AnalysisReport | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [analyzeError, setAnalyzeError] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const analysisRequest = useRef<AbortController | null>(null)
  const listRequest = useRef<AbortController | null>(null)
  const headingRef = useRef<HTMLHeadingElement | null>(null)
  const cancelRef = useRef<HTMLButtonElement | null>(null)
  const resultRef = useRef<HTMLElement | null>(null)
  const mounted = useRef(true)

  const [openSections, setOpenSections] = useState<Record<SectionKey, boolean>>({
    findings: true,
    overview: false,
    knowledge: false,
    tools: false,
    groundedness: false,
    crossref: false,
    credit: false,
  })

  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const toggleSection = useCallback((key: SectionKey) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }))
  }, [])

  const loadTranscripts = useCallback(async () => {
    listRequest.current?.abort()
    const controller = new AbortController()
    listRequest.current = controller
    setTranscriptsLoading(true)
    setTranscriptsError(null)
    try {
      const res = await fetch('/api/power-platform/dataverse/transcripts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceUrl, botId, top: 50 }),
        signal: controller.signal,
      })
      const data = await res.json()
      if (controller.signal.aborted) return
      if (!res.ok) {
        setTranscriptsError(data.error ?? `HTTP ${res.status}`)
      } else {
        setTranscripts(data.transcripts ?? [])
      }
    } catch {
      if (!controller.signal.aborted) setTranscriptsError('Could not load transcripts. Try Refresh.')
    } finally {
      if (!controller.signal.aborted) setTranscriptsLoading(false)
    }
  }, [instanceUrl, botId])

  useEffect(() => {
    mounted.current = true
    if (!transcriptId) void loadTranscripts()
    else headingRef.current?.focus()
    return () => {
      mounted.current = false
      analysisRequest.current?.abort()
      listRequest.current?.abort()
    }
  }, [loadTranscripts, transcriptId])

  useEffect(() => {
    if (analyzing) cancelRef.current?.focus()
    else if (report) resultRef.current?.focus()
    else if (status) headingRef.current?.focus()
  }, [analyzing, report, status])

  const filteredTranscripts = useMemo(() => {
    if (!search.trim()) return transcripts
    const q = search.trim().toLowerCase()
    return transcripts.filter(
      (t) =>
        t.id.toLowerCase().includes(q) ||
        formatDate(t.createdOn).toLowerCase().includes(q),
    )
  }, [transcripts, search])

  const runAnalysis = useCallback(
    async (opts: { transcriptId?: string; uploadedTranscript?: unknown; uploadedName?: string }) => {
      if (analysisRequest.current) return
      const controller = new AbortController()
      analysisRequest.current = controller
      setAnalyzing(true)
      setStatus('Analyzing conversation…')
      setAnalyzeError(null)
      setReport(null)
      try {
        const res = await fetch(
          `/api/power-platform/copilot-studio/agents/${encodeURIComponent(botId)}/analyze`,
          {
            method: 'POST',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              instanceUrl,
              botName,
              template,
              orchestration,
              authenticationMode,
              transcriptId: opts.transcriptId,
              uploadedTranscript: opts.uploadedTranscript,
            }),
          },
        )
        const data = await res.json()
        if (controller.signal.aborted) return
        if (!res.ok) {
          // A consent or MFA gap is not an expired session; signing in again cannot fix it.
          const authFailure = res.status === 401 ? classifyAuthFailure(res.status, data, 'transcript analysis') : null
          setAnalyzeError(authFailure && authFailure.kind !== 'session'
            ? authFailure.message
            : res.status === 401
              ? 'Sign in again to analyze this transcript.'
              : res.status === 403
                ? 'You do not have access to analyze this transcript.'
                : 'Could not analyze this transcript. Try again.')
          setStatus('Analysis failed.')
          return
        }
        setReport(data as AnalysisReport)
        setStatus('Analysis complete.')
        onAnalyzed?.(data as AnalysisReport)
        if (opts.transcriptId) {
          setSelectedTranscriptId(opts.transcriptId)
          setUploadedName(null)
        } else if (opts.uploadedName) {
          setUploadedName(opts.uploadedName)
          setSelectedTranscriptId(null)
        }
      } catch {
        if (!controller.signal.aborted) {
          setAnalyzeError('Could not analyze this transcript. Try again.')
          setStatus('Analysis failed.')
        }
      } finally {
        if (!controller.signal.aborted && analysisRequest.current === controller) {
          analysisRequest.current = null
          setAnalyzing(false)
        }
      }
    },
    [instanceUrl, botId, botName, template, orchestration, authenticationMode, onAnalyzed],
  )

  const handleFileUpload = useCallback(
    async (file: File) => {
      if (file.size > 2 * 1024 * 1024) {
        setAnalyzeError('File is too large (max 2 MB).')
        return
      }
      try {
        const text = await file.text()
        if (!mounted.current) return
        const json = JSON.parse(text)
        await runAnalysis({ uploadedTranscript: json, uploadedName: file.name })
      } catch {
        if (mounted.current) setAnalyzeError('Could not read this JSON file. Check the file and try again.')
      }
    },
    [runAnalysis],
  )

  const changeTranscript = () => {
    setReport(null)
    setSelectedTranscriptId(null)
    setUploadedName(null)
    setAnalyzeError(null)
    setStatus(transcriptId ? 'Ready to analyze this transcript again.' : 'Choose a transcript to analyze.')
  }

  return (
    <div className="flex flex-col gap-4">
      <p role="status" className="text-sm">{analyzeError ?? status}</p>
      {!report && !analyzing && (
        <div className="portal-card border rounded-2xl p-5 sm:p-6">
          <div className="flex items-start gap-3">
            <SparklesIcon className="w-5 h-5 text-(--portal-standard-info-text) mt-0.5" />
            <div className="flex-1 min-w-0">
              <h2 ref={headingRef} tabIndex={-1} className="text-base font-semibold text-(--portal-standard-text)">Agent Analyzer</h2>
              <p className="text-sm text-(--portal-standard-muted) mt-1">
                Diagnose a single conversation against this agent&rsquo;s build using deterministic
                heuristics. Analysis starts only when you choose to run it.
              </p>
            </div>
          </div>

          {transcriptId ? (
            <div className="mt-4 space-y-3">
              <p className="text-sm break-words">Agent: {botName || botId}</p>
              <p className="text-xs break-all">Environment: {instanceUrl}</p>
              <p className="text-xs break-all">Transcript: {transcriptId}</p>
              <p className="text-sm">
                Classic Dataverse transcripts omit tool calls, reasoning, and knowledge search details.
                This limited analysis cannot establish that the conversation is free of problems.
              </p>
              <button type="button" onClick={() => void runAnalysis({ transcriptId })} className="portal-btn portal-btn-primary">
                Run analysis
              </button>
            </div>
          ) : (
          <div className="mt-5 flex flex-col gap-4">
            <div>
              <div className="flex items-center gap-2 mb-2">
                <label htmlFor="analyzer-transcript-search" className="text-xs font-medium uppercase tracking-wider text-(--portal-standard-muted)">
                  Pick a recent transcript
                </label>
                <button
                  type="button"
                  onClick={() => void loadTranscripts()}
                  disabled={transcriptsLoading}
                  className="ml-auto inline-flex items-center gap-1 text-xs text-(--portal-standard-muted) hover:text-(--portal-standard-text)"
                  title="Reload transcript list"
                >
                  <ArrowPathIcon className={`w-3.5 h-3.5 ${transcriptsLoading ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>

              <div className="relative">
                <MagnifyingGlassIcon className="absolute left-3 top-2.5 w-4 h-4 text-(--portal-standard-muted)" />
                <input
                  id="analyzer-transcript-search"
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search by date or ID"
                  className="w-full rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) pl-9 pr-3 py-2 text-sm text-(--portal-standard-text) placeholder:text-(--portal-standard-muted) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
                />
              </div>

              {transcriptsLoading && (
                <p className="mt-3 text-xs text-(--portal-standard-muted)">Loading transcripts&hellip;</p>
              )}
              {transcriptsError && (
                <p className="mt-3 text-xs text-(--portal-standard-danger-text)">{transcriptsError}</p>
              )}
              {!transcriptsLoading && !transcriptsError && filteredTranscripts.length === 0 && (
                <p className="mt-3 text-xs text-(--portal-standard-muted)">
                  No transcripts found. Upload a <code className="font-mono">conversation-details.json</code> below instead.
                </p>
              )}

              {filteredTranscripts.length > 0 && (
                <ul className="mt-3 max-h-72 overflow-y-auto rounded-lg border border-(--portal-standard-border) divide-y divide-(--portal-standard-border)">
                  {filteredTranscripts.map((t) => (
                    <li key={t.id}>
                      <button
                        type="button"
                        onClick={() => void runAnalysis({ transcriptId: t.id })}
                        aria-label={`Analyze transcript ${t.id}, ${formatDate(t.createdOn)}`}
                        className="w-full text-left px-3 py-2 hover:bg-(--portal-standard-border)/30 transition flex items-center gap-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-sm text-(--portal-standard-text) truncate">
                            {formatDate(t.createdOn)}
                          </div>
                          <div className="text-xs text-(--portal-standard-muted) font-mono truncate">
                            {t.id}
                          </div>
                        </div>
                        <div className="text-xs text-(--portal-standard-muted) shrink-0">
                          {t.userMessages}u &middot; {t.botMessages}b
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex items-center gap-3">
              <div className="flex-1 border-t border-(--portal-standard-border)" />
              <span className="text-xs text-(--portal-standard-muted) uppercase tracking-wider">Or</span>
              <div className="flex-1 border-t border-(--portal-standard-border)" />
            </div>

            <div>
              <input
                aria-label="Upload transcript JSON file"
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void handleFileUpload(file)
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full rounded-lg border-2 border-dashed border-(--portal-standard-border) hover:border-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg)/40 transition p-6 flex flex-col items-center gap-2 text-center"
              >
                <ArrowUpTrayIcon className="w-6 h-6 text-(--portal-standard-muted)" />
                <div>
                  <p className="text-sm font-medium text-(--portal-standard-text)">
                    Upload <code className="font-mono text-xs">conversation-details.json</code>
                  </p>
                  <p className="text-xs text-(--portal-standard-muted) mt-0.5">
                    Exported from the Copilot Studio test pane (thumbs-up/down &rarr; Download conversation details).
                  </p>
                </div>
              </button>
            </div>
          </div>
          )}
        </div>
      )}
      {analyzing && (
      <div className="portal-card border rounded-2xl p-8 flex flex-col items-center gap-3 text-center">
        <div aria-hidden className="w-8 h-8 border-4 border-(--portal-standard-info-text) border-t-transparent rounded-full motion-safe:animate-spin" />
        <p className="text-sm">
          Cancel stops waiting for the result. Server-side analysis may continue.
        </p>
        <button ref={cancelRef} type="button" className="portal-btn portal-btn-secondary" onClick={() => {
          analysisRequest.current?.abort()
          analysisRequest.current = null
          setAnalyzing(false)
          setStatus('Analysis canceled. No new result was saved.')
        }}>Cancel analysis</button>
      </div>
      )}
      {report && (
        <section ref={resultRef} tabIndex={-1} aria-label="Analysis result">
          <AnalyzerReport report={report} uploadedName={uploadedName} selectedTranscriptId={selectedTranscriptId}
            changeTranscript={changeTranscript} fixedTranscript={!!transcriptId} openSections={openSections} toggleSection={toggleSection} />
        </section>
      )}
    </div>
  )
}

function AnalyzerReport({ report, uploadedName, selectedTranscriptId, changeTranscript, fixedTranscript, openSections, toggleSection }: {
  report: AnalysisReport
  uploadedName: string | null
  selectedTranscriptId: string | null
  changeTranscript: () => void
  fixedTranscript: boolean
  openSections: Record<SectionKey, boolean>
  toggleSection: (key: SectionKey) => void
}) {
  // ── Report ────────────────────────────────────────────────────────────────
  const { overview, tools, knowledge, groundedness, crossReference, creditEstimate, findings, warnings } = report
  const sourceLabel = uploadedName
    ? `Uploaded: ${uploadedName}`
    : selectedTranscriptId
      ? `Transcript ${selectedTranscriptId}`
      : 'Loaded'

  return (
    <div className="flex flex-col gap-4">
      <div className="portal-card border rounded-2xl p-4 flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-0">
          <div className="text-xs uppercase tracking-wider text-(--portal-standard-muted)">Analysis result</div>
          <div className="text-sm text-(--portal-standard-text) font-medium break-all">
            {sourceLabel}
            {overview && (
              <span className="ml-2 text-(--portal-standard-muted) font-normal">
                &middot; {overview.turnCount} turn{overview.turnCount === 1 ? '' : 's'}
                {overview.toolCallCount > 0 && ` · ${overview.toolCallCount} tool call${overview.toolCallCount === 1 ? '' : 's'}`}
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={changeTranscript}
          className="text-xs text-(--portal-standard-info-text) hover:underline"
        >
          {fixedTranscript ? 'Analyze again' : 'Change transcript'}
        </button>
      </div>

      {warnings.length > 0 && (
        <div className="rounded-2xl border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg)/60 p-4 text-sm text-(--portal-standard-warning-text)">
          <ul className="space-y-1">
            {warnings.map((w, i) => (
              <li key={i} className="flex items-start gap-2">
                <ExclamationTriangleIcon className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{w}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Section
        id="findings"
        title="Findings"
        count={findings.length}
        open={openSections.findings}
        onToggle={() => toggleSection('findings')}
      >
        {findings.length === 0 ? (
          <p className="text-sm text-(--portal-standard-muted)">No findings in the available transcript data. This does not establish that the conversation is free of problems.</p>
        ) : (
          <ul className="space-y-2">
            {findings.map((f, i) => (
              <FindingRow key={i} finding={f} />
            ))}
          </ul>
        )}
      </Section>

      {overview && (
        <Section
          id="overview"
          title="Overview"
          count={`${overview.turnCount} turns`}
          open={openSections.overview}
          onToggle={() => toggleSection('overview')}
        >
          <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
            <div>
              <dt className="text-xs text-(--portal-standard-muted)">Turns</dt>
              <dd className="text-lg font-semibold text-(--portal-standard-text)">{overview.turnCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-(--portal-standard-muted)">Tool calls</dt>
              <dd className="text-lg font-semibold text-(--portal-standard-text)">{overview.toolCallCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-(--portal-standard-muted)">Knowledge searches</dt>
              <dd className="text-lg font-semibold text-(--portal-standard-text)">{overview.knowledgeSearchCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-(--portal-standard-muted)">Reasoning steps</dt>
              <dd className="text-lg font-semibold text-(--portal-standard-text)">{overview.thoughtCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-(--portal-standard-muted)">Failed tools</dt>
              <dd className="text-lg font-semibold text-(--portal-standard-text)">{overview.failedToolCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-(--portal-standard-muted)">Hidden failures</dt>
              <dd className="text-lg font-semibold text-(--portal-standard-text)">{overview.hiddenFailureCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-(--portal-standard-muted)">Zero-result searches</dt>
              <dd className="text-lg font-semibold text-(--portal-standard-text)">{overview.zeroResultSearchCount}</dd>
            </div>
            <div>
              <dt className="text-xs text-(--portal-standard-muted)">Bot messages</dt>
              <dd className="text-lg font-semibold text-(--portal-standard-text)">{overview.botMessageCount}</dd>
            </div>
          </dl>
        </Section>
      )}

      {knowledge && (
        <Section
          id="knowledge"
          title="Knowledge & grounding"
          count={`${knowledge.queries.length} search${knowledge.queries.length === 1 ? '' : 'es'}`}
          open={openSections.knowledge}
          onToggle={() => toggleSection('knowledge')}
        >
          {knowledge.queries.length === 0 ? (
            <p className="text-sm text-(--portal-standard-muted)">No knowledge searches in this conversation.</p>
          ) : (
            <div className="space-y-4">
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-(--portal-standard-muted) mb-2">Searches</h4>
                <ul className="space-y-2">
                  {knowledge.queries.map((q, i) => (
                    <li key={i} className="text-sm p-2 rounded border border-(--portal-standard-border) flex items-start gap-2">
                      <span className="text-xs font-mono text-(--portal-standard-muted) shrink-0 mt-0.5">T{q.turnIndex}</span>
                      <div className="min-w-0 flex-1">
                        <div className="text-(--portal-standard-text) truncate" title={q.query}>{q.query}</div>
                        <div className="text-xs text-(--portal-standard-muted) mt-0.5">
                          {q.resultCount} result{q.resultCount === 1 ? '' : 's'}
                          {q.zeroResult && ' · zero-result'}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
              {knowledge.uncitedDocs.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-(--portal-standard-muted) mb-2">
                    Retrieved but never cited ({knowledge.uncitedDocs.length})
                  </h4>
                  <ul className="space-y-1 text-sm">
                    {knowledge.uncitedDocs.slice(0, 10).map((d, i) => (
                      <li key={i} className="text-(--portal-standard-text) truncate" title={d.url ?? d.title ?? d.referenceId}>
                        {d.title ?? d.referenceId ?? d.url}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </Section>
      )}

      {tools && (
        <Section
          id="tools"
          title="Tools & actions"
          count={`${tools.usage.length} tool${tools.usage.length === 1 ? '' : 's'} used`}
          open={openSections.tools}
          onToggle={() => toggleSection('tools')}
        >
          {tools.usage.length === 0 ? (
            <p className="text-sm text-(--portal-standard-muted)">No tool calls in this conversation.</p>
          ) : (
            <div className="space-y-4">
              <DataTable
                caption="Tools and actions"
                columns={TOOL_USAGE_COLUMNS}
                rows={tools.usage}
                getRowKey={(row) => row.name}
              />
              {tools.failures.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-(--portal-standard-muted) mb-2">Failures</h4>
                  <ul className="space-y-1 text-sm">
                    {tools.failures.map((f, i) => (
                      <li key={i} className="text-(--portal-standard-text)">
                        <span className="text-xs font-mono text-(--portal-standard-muted) mr-2">T{f.turnIndex}</span>
                        <span className="font-medium">{f.name}</span>
                        {f.embedded && <span className="ml-2 text-xs text-(--portal-standard-warning-text)">(hidden behind &lsquo;completed&rsquo;)</span>}
                        <div className="text-xs text-(--portal-standard-muted) ml-8">{f.error}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </Section>
      )}

      {groundedness && (
        <Section
          id="groundedness"
          title="Groundedness"
          count={`${groundedness.groundedAnswers} grounded · ${groundedness.ungroundedAnswers} ungrounded`}
          open={openSections.groundedness}
          onToggle={() => toggleSection('groundedness')}
        >
          <div className="space-y-3 text-sm">
            {groundedness.hallucinationRisk.length > 0 && (
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-(--portal-standard-danger-text) mb-1">
                  Hallucination risk
                </h4>
                <ul className="space-y-1">
                  {groundedness.hallucinationRisk.map((h, i) => (
                    <li key={i} className="text-(--portal-standard-text)">
                      <span className="text-xs font-mono text-(--portal-standard-muted) mr-2">T{h.turnIndex}</span>
                      {h.excerpt}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {groundedness.honestGaps.length > 0 && (
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-(--portal-standard-success-text) mb-1">
                  Honest gaps acknowledged
                </h4>
                <ul className="space-y-1">
                  {groundedness.honestGaps.map((g, i) => (
                    <li key={i} className="text-(--portal-standard-text)">
                      <span className="text-xs font-mono text-(--portal-standard-muted) mr-2">T{g.turnIndex}</span>
                      {g.excerpt}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {groundedness.hallucinationRisk.length === 0 && groundedness.honestGaps.length === 0 && (
              <p className="text-(--portal-standard-muted)">No specific grounding concerns detected.</p>
            )}
          </div>
        </Section>
      )}

      {crossReference && (
        <Section
          id="crossref"
          title="Build vs. runtime cross-reference"
          open={openSections.crossref}
          onToggle={() => toggleSection('crossref')}
        >
          <dl className="text-sm space-y-3">
            {crossReference.modelInUse && (
              <div>
                <dt className="text-xs text-(--portal-standard-muted) uppercase tracking-wider">Model</dt>
                <dd className="text-(--portal-standard-text)">{crossReference.modelInUse}</dd>
              </div>
            )}
            <div>
              <dt className="text-xs text-(--portal-standard-muted) uppercase tracking-wider mb-1">Knowledge sources</dt>
              <dd className="text-(--portal-standard-text)">
                {crossReference.definedKnowledgeSources.length === 0 ? (
                  <span className="text-(--portal-standard-muted)">None defined on this agent.</span>
                ) : (
                  <ul className="space-y-1">
                    {crossReference.definedKnowledgeSources.map((s) => {
                      const contributing = crossReference.contributingKnowledgeSources.includes(s)
                      return (
                        <li key={s} className="flex items-center gap-2">
                          <span className={`inline-block w-2 h-2 rounded-full ${contributing ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                          <span>{s}</span>
                          <span className="text-xs text-(--portal-standard-muted)">
                            {contributing ? 'contributed' : 'not used'}
                          </span>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </dd>
            </div>
            {crossReference.toolsUsedNotDefined.length > 0 && (
              <div>
                <dt className="text-xs text-(--portal-standard-muted) uppercase tracking-wider mb-1">Tools called but not defined</dt>
                <dd className="text-(--portal-standard-text) font-mono text-xs">
                  {crossReference.toolsUsedNotDefined.join(', ')}
                </dd>
              </div>
            )}
          </dl>
        </Section>
      )}

      {creditEstimate && (
        <Section
          id="credit"
          title="Copilot Credit estimate"
          count={`~${creditEstimate.totalCredits} CC`}
          open={openSections.credit}
          onToggle={() => toggleSection('credit')}
        >
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap gap-3">
              {Object.entries(creditEstimate.byKind).map(([kind, credits]) => (
                <div key={kind} className="px-3 py-2 rounded-lg border border-(--portal-standard-border)">
                  <div className="text-xs text-(--portal-standard-muted)">{kind.replace(/_/g, ' ')}</div>
                  <div className="text-base font-semibold text-(--portal-standard-text)">{credits} CC</div>
                </div>
              ))}
            </div>
            <details className="text-xs text-(--portal-standard-muted)">
              <summary className="cursor-pointer hover:text-(--portal-standard-text)">
                Line items ({creditEstimate.lineItems.length})
              </summary>
              <ul className="mt-2 space-y-0.5 max-h-64 overflow-y-auto">
                {creditEstimate.lineItems.map((it, i) => (
                  <li key={i} className="flex justify-between gap-4">
                    <span className="truncate">{it.label}</span>
                    <span className="font-mono shrink-0">{it.credits} CC</span>
                  </li>
                ))}
              </ul>
            </details>
            <ul className="text-xs text-(--portal-standard-muted) space-y-0.5">
              {creditEstimate.notes.map((n, i) => (
                <li key={i}>&bull; {n}</li>
              ))}
            </ul>
          </div>
        </Section>
      )}
    </div>
  )
}
