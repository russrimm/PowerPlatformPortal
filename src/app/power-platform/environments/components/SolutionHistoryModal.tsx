'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { formatAbsoluteDateTime } from '@/lib/time'
import type { SolutionHistoryEntry } from '@/lib/power-platform/solution-metadata'
import { Callout, Pending, SeverityBadge } from '../../readiness/components/Severity'

interface SolutionHistoryModalProps {
  open: boolean
  solutionName: string
  solutionId: string
  instanceUrl: string
  onClose: () => void
}

interface HistoryResponse {
  entries?: SolutionHistoryEntry[]
  truncated?: boolean
  error?: string
}

const MUTED = 'text-[color:var(--portal-standard-muted)]'

function durationLabel(entry: SolutionHistoryEntry): string {
  if (entry.totalTimeSeconds !== undefined) {
    const seconds = entry.totalTimeSeconds
    if (seconds < 60) return `${seconds}s`
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) return `${minutes}m ${seconds % 60}s`
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${seconds % 60}s`
  }
  if (!entry.startedOn || !entry.endedOn) return '—'
  const diffMs = new Date(entry.endedOn).getTime() - new Date(entry.startedOn).getTime()
  if (!Number.isFinite(diffMs) || diffMs < 0) return '—'
  const seconds = Math.floor(diffMs / 1000)
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

function OutcomeBadge({ entry }: { entry: SolutionHistoryEntry }) {
  if (entry.outcome === 'success') return <SeverityBadge severity="ok" label="Succeeded" />
  if (entry.outcome === 'failure') return <SeverityBadge severity="critical" label="Failed" />
  return <SeverityBadge severity="unknown" label="Unknown" />
}

export default function SolutionHistoryModal({
  open,
  solutionName,
  solutionId,
  instanceUrl,
  onClose,
}: SolutionHistoryModalProps) {
  const [loading, setLoading] = useState(false)
  const [history, setHistory] = useState<SolutionHistoryEntry[]>([])
  const [truncated, setTruncated] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestRef = useRef(0)

  const loadHistory = useCallback(async () => {
    const requestId = ++requestRef.current
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams({ instanceUrl, solutionId })
      const response = await fetch(`/api/power-platform/dataverse/solution-history?${params.toString()}`)
      const json = (await response.json().catch(() => ({}))) as HistoryResponse
      if (requestRef.current !== requestId) return
      if (!response.ok) throw new Error(json.error || 'Failed to fetch solution history')
      setHistory(Array.isArray(json.entries) ? json.entries : [])
      setTruncated(Boolean(json.truncated))
    } catch (e) {
      if (requestRef.current !== requestId) return
      setHistory([])
      setTruncated(false)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (requestRef.current === requestId) setLoading(false)
    }
  }, [instanceUrl, solutionId])

  useEffect(() => {
    if (open && solutionId && instanceUrl) {
      void loadHistory()
    } else {
      requestRef.current++
      setHistory([])
      setTruncated(false)
      setError(null)
      setLoading(false)
    }
  }, [open, solutionId, instanceUrl, loadHistory])

  if (!open) return null

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="portal-card w-full max-w-6xl h-[85vh] flex flex-col rounded-lg shadow-xl"
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-[color:var(--portal-standard-border)]">
          <div className="min-w-0">
            <DialogTitle className="text-lg font-semibold">Solution History</DialogTitle>
            <DialogDescription className={`mt-0.5 text-sm break-words ${MUTED}`}>{solutionName}</DialogDescription>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" className="portal-btn portal-btn-secondary" onClick={() => void loadHistory()} disabled={loading}>
              {loading ? 'Loading…' : 'Refresh'}
            </button>
            <button type="button" className="portal-btn portal-btn-secondary" onClick={onClose} aria-label="Close">
              Close
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {loading && history.length === 0 ? (
            <Pending>Loading history…</Pending>
          ) : error ? (
            <Callout severity="critical" role="alert" prefix="History could not be loaded.">{error}</Callout>
          ) : history.length === 0 ? (
            <p className={`text-sm ${MUTED}`}>No history is recorded for this solution.</p>
          ) : (
            <>
              {truncated && (
                <Callout severity="info" role="status" prefix="Showing the most recent entries only.">
                  Older history exists for this solution.
                </Callout>
              )}
              <ul className="space-y-3" aria-label="Solution history entries">
                {history.map((entry) => (
                  <li key={entry.id} className="rounded-lg border border-[color:var(--portal-standard-border)] p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="portal-pill text-sm font-medium">{entry.operation?.label ?? 'Operation unknown'}</span>
                          {entry.suboperation && entry.suboperation.code !== 0 && (
                            <span className="portal-pill text-xs">{entry.suboperation.label}</span>
                          )}
                          <OutcomeBadge entry={entry} />
                          {entry.isManaged && <span className="portal-pill text-xs">Managed</span>}
                          {entry.isPatch && <span className="portal-pill text-xs">Patch</span>}
                        </div>
                        {(entry.packageName || entry.solutionName) && (
                          <p className="text-sm font-medium break-words">
                            {entry.packageName ?? entry.solutionName}
                            {entry.packageVersion && <span className={`ml-2 font-normal ${MUTED}`}>v{entry.packageVersion}</span>}
                          </p>
                        )}
                      </div>
                      <div className={`text-right text-sm ${MUTED}`}>
                        <div>{formatAbsoluteDateTime(entry.startedOn, '—')}</div>
                        <div className="text-xs">Duration: {durationLabel(entry)}</div>
                      </div>
                    </div>

                    <dl className="mt-3 grid grid-cols-2 gap-3 text-sm md:grid-cols-3">
                      {entry.publisherName && (
                        <div><dt className={MUTED}>Publisher</dt><dd className="break-words">{entry.publisherName}</dd></div>
                      )}
                      {entry.solutionVersion && (
                        <div><dt className={MUTED}>Solution version</dt><dd>{entry.solutionVersion}</dd></div>
                      )}
                      {entry.status && (
                        <div><dt className={MUTED}>Status</dt><dd>{entry.status.label}</dd></div>
                      )}
                      {entry.overwroteCustomizations !== undefined && (
                        <div><dt className={MUTED}>Overwrote customizations</dt><dd>{entry.overwroteCustomizations ? 'Yes' : 'No'}</dd></div>
                      )}
                      {entry.retryCount !== undefined && entry.retryCount > 0 && (
                        <div><dt className={MUTED}>Retries</dt><dd>{entry.retryCount}</dd></div>
                      )}
                      {entry.activityId && (
                        <div className="col-span-2 md:col-span-3">
                          <dt className={MUTED}>Activity ID</dt>
                          <dd className="font-mono text-xs break-all">{entry.activityId}</dd>
                        </div>
                      )}
                    </dl>

                    {entry.description && (
                      <p className="mt-3 text-sm whitespace-pre-wrap break-words">{entry.description}</p>
                    )}

                    {(entry.exceptionMessage || (entry.outcome === 'failure' && entry.errorCode)) && (
                      <div className="mt-3">
                        <Callout severity="critical" prefix="Error details.">
                          <span className="whitespace-pre-wrap font-mono text-xs">{entry.exceptionMessage}</span>
                          {entry.errorCode && <span className="mt-1 block text-xs">Error code: {entry.errorCode}</span>}
                        </Callout>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
