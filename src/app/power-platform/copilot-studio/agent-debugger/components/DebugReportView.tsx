'use client'

import { useCallback, useId, useMemo, useRef, useState } from 'react'
import { fetcher } from '@/lib/apiClient'
import { summarizeTurns } from '@/lib/copilot-studio/debugger/timeline'
import type { DebugReport } from '@/lib/copilot-studio/debugger/types'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import ConversationDebugger from './ConversationDebugger'
import ExecutionPath from './ExecutionPath'
import JsonBlock from './JsonBlock'
import MeasuredTelemetry, { type TelemetryScope } from './MeasuredTelemetry'
import PerformanceTimeline from './PerformanceTimeline'
import { formatDateTime, formatDuration, SEVERITY_LABELS, severityClass } from './format'

export interface DebugTarget {
  instanceUrl: string
  botId: string
  transcriptId: string
}

function firstTurnWithUser(report: DebugReport): number | null {
  const turn = report.turns.find((item) => item.userMessage) ?? report.turns[0]
  return turn ? turn.index : null
}

export default function DebugReportView({
  report,
  target,
  uploadedActivities,
  sourceLabel,
  telemetryScope,
}: {
  report: DebugReport
  /** Dataverse location of the transcript; null for an uploaded file. */
  target: DebugTarget | null
  /** Raw activities returned with an upload; null when they were too large to return. */
  uploadedActivities?: unknown[] | null
  sourceLabel?: string
  telemetryScope?: TelemetryScope | null
}) {
  const [selectedTurn, setSelectedTurn] = useState<number | null>(() => firstTurnWithUser(report))
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null)
  const [sessionFilter, setSessionFilter] = useState<'all' | number>('all')
  const [jsonOpen, setJsonOpen] = useState(false)
  const [jsonState, setJsonState] = useState<{ status: 'idle' | 'loading' | 'error' | 'unavailable' | 'ready'; activities?: unknown[] }>(() =>
    target
      ? { status: 'idle' }
      : uploadedActivities
        ? { status: 'ready', activities: uploadedActivities }
        : { status: 'unavailable' })
  const debugHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const sessionSelectId = useId()
  const visibleTurns = useMemo(
    () => (sessionFilter === 'all' ? report.turns : report.turns.filter((turn) => turn.sessionIndex === sessionFilter)),
    [report.turns, sessionFilter],
  )
  const timelineSummary = useMemo(
    () => (sessionFilter === 'all' ? report.timeline : summarizeTurns(visibleTurns)),
    [report.timeline, sessionFilter, visibleTurns],
  )

  const focusDebug = () => {
    requestAnimationFrame(() => {
      debugHeadingRef.current?.scrollIntoView({ block: 'start' })
      debugHeadingRef.current?.focus()
    })
  }

  const revealTurn = useCallback((turnIndex: number) => {
    setSessionFilter((current) =>
      current === 'all' || report.turns[turnIndex]?.sessionIndex === current ? current : 'all')
  }, [report.turns])

  const selectTurn = useCallback((turnIndex: number) => {
    revealTurn(turnIndex)
    setSelectedTurn(turnIndex)
    setSelectedStepId(null)
  }, [revealTurn])

  const selectStep = useCallback((turnIndex: number, stepId: string) => {
    revealTurn(turnIndex)
    setSelectedTurn(turnIndex)
    setSelectedStepId(stepId)
    focusDebug()
  }, [revealTurn])

  const openJson = async () => {
    setJsonOpen(true)
    if (!target || jsonState.status === 'ready' || jsonState.status === 'loading') return
    setJsonState({ status: 'loading' })
    try {
      const data = await fetcher<{ activities?: unknown[] }>('/api/power-platform/dataverse/transcripts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceUrl: target.instanceUrl, botId: target.botId, transcriptId: target.transcriptId }),
      })
      setJsonState({ status: 'ready', activities: data.activities ?? [] })
    } catch {
      setJsonState({ status: 'error' })
    }
  }

  const { conversation } = report
  const failedSteps = report.timeline.failedCount
  const tiles: Array<[string, string]> = [
    ['Sessions', String(report.sessions.length)],
    ['Turns', String(report.turns.filter((turn) => turn.userMessage).length)],
    ['Outcome', conversation.outcome ?? 'Not reported'],
    ['Duration', formatDuration(conversation.durationMs, 1000)],
    ['Start time', formatDateTime(conversation.startedAt)],
    ['Channel', conversation.channelId ?? 'Not recorded'],
    ['Model', conversation.model ?? 'Not recorded'],
    ['Failed steps', String(failedSteps)],
  ]

  return (
    <div className="space-y-6">
      <section aria-labelledby="debugger-general-heading" className="portal-card space-y-3 rounded-xl border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="debugger-general-heading" className="text-base font-semibold">General information</h2>
          <div className="flex flex-wrap items-center gap-2">
            {conversation.isDesignMode && (
              <span className="portal-standard-status portal-standard-status-info">Test pane conversation</span>
            )}
            <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" onClick={() => void openJson()}>
              View transcript JSON
            </button>
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {tiles.map(([label, value]) => (
            <div key={label} className="portal-tile p-3">
              <dt className="portal-standard-muted text-xs">{label}</dt>
              <dd className="font-semibold break-words">{value}</dd>
            </div>
          ))}
        </dl>
        <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
          <div className="flex gap-1"><dt className="portal-standard-muted">Conversation ID:</dt><dd className="font-mono break-all">{conversation.conversationId ?? 'Not recorded'}</dd></div>
          <div className="flex gap-1"><dt className="portal-standard-muted">Transcript ID:</dt><dd className="font-mono break-all">{report.transcriptId ?? 'Not applicable'}</dd></div>
          <div className="flex gap-1"><dt className="portal-standard-muted">Locale:</dt><dd>{conversation.locale ?? 'Not recorded'}</dd></div>
          {sourceLabel ? (
            <div className="flex gap-1"><dt className="portal-standard-muted">Source:</dt><dd className="break-all">{sourceLabel}</dd></div>
          ) : (
            <div className="flex gap-1"><dt className="portal-standard-muted">Transcript rows merged:</dt><dd>{report.batchCount}</dd></div>
          )}
        </dl>

        {report.sessions.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label htmlFor={sessionSelectId} className="font-medium">Session</label>
            <select
              id={sessionSelectId}
              className="portal-input"
              value={sessionFilter === 'all' ? 'all' : String(sessionFilter)}
              onChange={(event) => {
                const value = event.target.value === 'all' ? 'all' : Number(event.target.value)
                setSessionFilter(value)
                const first = report.turns.find((turn) => value === 'all' || turn.sessionIndex === value)
                setSelectedTurn(first ? first.index : null)
                setSelectedStepId(null)
              }}
            >
              <option value="all">All {report.sessions.length} sessions</option>
              {report.sessions.map((session) => (
                <option key={session.index} value={session.index}>
                  Session {session.index + 1}
                  {session.startedAt !== undefined ? ` · ${formatDateTime(session.startedAt)}` : ''}
                  {session.outcome ? ` · ${session.outcome}` : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        {(report.warnings.length > 0 || report.truncated) && (
          <ul className="space-y-1" aria-label="Report limitations">
            {report.warnings.map((warning) => (
              <li key={warning} className="portal-standard-status-warning block rounded-md px-3 py-2 text-sm">{warning}</li>
            ))}
            {report.truncated && (
              <li className="portal-standard-status-warning block rounded-md px-3 py-2 text-sm">
                Some long arguments, observations, or messages were shortened to keep the report a manageable size.
              </li>
            )}
          </ul>
        )}
        {report.unrecognizedEvents.length > 0 && (
          <details className="text-xs">
            <summary className="cursor-pointer underline underline-offset-2">
              {report.unrecognizedEvents.length} event {report.unrecognizedEvents.length === 1 ? 'type was' : 'types were'} not interpreted
            </summary>
            <p className="mt-1 break-words">{report.unrecognizedEvents.join(', ')}. View the transcript JSON to inspect them.</p>
          </details>
        )}
      </section>

      <section aria-labelledby="debugger-recommendations-heading" className="portal-card space-y-3 rounded-xl border p-4">
        <h2 id="debugger-recommendations-heading" className="text-base font-semibold">
          Recommendations ({report.recommendations.length})
        </h2>
        {report.recommendations.length === 0 ? (
          <p className="text-sm">No issues were detected in the recorded data.{report.limited ? ' This transcript has limited diagnostic data.' : ''}</p>
        ) : (
          <ul className="space-y-2">
            {report.recommendations.map((recommendation) => (
              <li key={recommendation.id} className="portal-tile space-y-1 rounded-lg border p-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className={`portal-standard-status ${severityClass(recommendation.severity)}`}>
                    {SEVERITY_LABELS[recommendation.severity]} severity
                  </span>
                  <span className="portal-badge portal-badge-neutral">{recommendation.category}</span>
                </div>
                <p className="font-semibold break-words">{recommendation.title}</p>
                <p className="text-sm break-words">{recommendation.detail}</p>
                <p className="portal-standard-muted text-sm">{recommendation.suggestion}</p>
                {recommendation.turnIndex !== undefined && (
                  <button
                    type="button"
                    className="portal-btn portal-btn-secondary portal-btn-xs"
                    onClick={() => {
                      const turnIndex = recommendation.turnIndex
                      if (turnIndex === undefined) return
                      if (recommendation.stepId) selectStep(turnIndex, recommendation.stepId)
                      else {
                        selectTurn(turnIndex)
                        focusDebug()
                      }
                    }}
                  >
                    Go to turn {recommendation.turnIndex + 1}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="debugger-timeline-heading" className="portal-card space-y-3 rounded-xl border p-4">
        <h2 id="debugger-timeline-heading" className="text-base font-semibold">Performance timeline</h2>
        <PerformanceTimeline turns={visibleTurns} summary={timelineSummary} onSelectStep={selectStep} />
      </section>

      <section aria-labelledby="debugger-path-heading" className="portal-card space-y-3 rounded-xl border p-4">
        <h2 id="debugger-path-heading" className="text-base font-semibold">Execution path</h2>
        <ExecutionPath
          turns={visibleTurns}
          selectedStepId={selectedStepId}
          onSelectTurn={(turnIndex) => {
            selectTurn(turnIndex)
            focusDebug()
          }}
          onSelectStep={selectStep}
        />
      </section>

      <section aria-labelledby="debugger-telemetry-heading" className="portal-card space-y-3 rounded-xl border p-4">
        <h2 id="debugger-telemetry-heading" className="text-base font-semibold">Measured telemetry (Application Insights)</h2>
        <MeasuredTelemetry report={report} scope={telemetryScope ?? null} onSelectStep={selectStep} />
      </section>

      <section aria-labelledby="debugger-conversation-section-heading" className="space-y-3">
        <h2 id="debugger-conversation-section-heading" className="text-base font-semibold">Conversation and debug information</h2>
        <ConversationDebugger
          turns={visibleTurns}
          selectedTurn={selectedTurn}
          selectedStepId={selectedStepId}
          onSelectTurn={selectTurn}
          onSelectStep={selectStep}
          debugHeadingRef={debugHeadingRef}
        />
      </section>

      <Dialog open={jsonOpen} onOpenChange={setJsonOpen}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>Transcript JSON</DialogTitle>
            <DialogDescription>Raw transcript activities. Long values may be shortened.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {jsonState.status === 'loading' && <p role="status">Loading transcript activities…</p>}
            {jsonState.status === 'error' && (
              <p role="alert">The transcript JSON could not be loaded. Close this dialog and try again.</p>
            )}
            {jsonState.status === 'ready' && <JsonBlock label="Activities" value={jsonState.activities} />}
            {jsonState.status === 'unavailable' && (
              <p>The uploaded transcript is too large to display here. The report above was built from the complete file.</p>
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  )
}
