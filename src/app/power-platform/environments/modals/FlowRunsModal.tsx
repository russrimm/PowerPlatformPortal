'use client'

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { ClientDataTable } from '@/components/ui/client-data-table'
import type { DataTableColumn } from '@/components/ui/data-table'

// Helper function to format relative time
function getRelativeTime(date: Date): string {
  const now = new Date()
  const diffInSeconds = Math.floor((now.getTime() - date.getTime()) / 1000)
  
  if (diffInSeconds < 60) return 'just now'
  if (diffInSeconds < 3600) {
    const mins = Math.floor(diffInSeconds / 60)
    return `${mins} min${mins > 1 ? 's' : ''} ago`
  }
  if (diffInSeconds < 86400) {
    const hours = Math.floor(diffInSeconds / 3600)
    return `${hours} hr${hours > 1 ? 's' : ''} ago`
  }
  if (diffInSeconds < 604800) {
    const days = Math.floor(diffInSeconds / 86400)
    return `${days} d ago`
  }
  if (diffInSeconds < 2592000) {
    const weeks = Math.floor(diffInSeconds / 604800)
    return `${weeks} wk${weeks > 1 ? 's' : ''} ago`
  }
  const months = Math.floor(diffInSeconds / 2592000)
  return `${months} mo ago`
}

// Helper function to format duration in HH:MM:SS
function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const secs = seconds % 60
  
  return `${String(hours).padStart(3, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

// Helper function to format status display text
function formatStatus(status: string): string {
  if (status === 'TestSucceeded' || status === 'Testsucceeded') return 'Test succeeded'
  if (status === 'Succeeded') return 'Succeeded'
  if (status === 'Failed') return 'Failed'
  if (status === 'Running') return 'Running'
  if (status === 'Cancelled') return 'Cancelled'
  if (status === 'Skipped') return 'Skipped'
  if (status === 'Suspended') return 'Suspended'
  if (status === 'Waiting') return 'Waiting'
  return status
}

interface FlowRun {
  name?: string
  flowRunId?: string
  status?: string
  startTime?: string
  endTime?: string
  durationMs?: number
  triggerType?: string
}

interface FlowRunsModalProps {
  isOpen: boolean
  onClose: () => void
  runs: FlowRun[]
  title: string
  loading: boolean
  error: string | null
}

function getRunId(run: FlowRun, idx: number): string {
  return run.name || run.flowRunId || `run-${idx}`
}

function formatStartTime(run: FlowRun): string {
  if (!run.startTime) return 'N/A'
  const startDate = new Date(run.startTime)
  const formattedDate = startDate.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  })
  return `${formattedDate} (${getRelativeTime(startDate)})`
}

function formatRunDuration(run: FlowRun): string {
  const start = run.startTime ? new Date(run.startTime) : null
  const end = run.endTime ? new Date(run.endTime) : null
  if (run.durationMs) return formatDuration(Math.round(run.durationMs / 1000))
  if (start && end) return formatDuration(Math.round((end.getTime() - start.getTime()) / 1000))
  if (start && !end && run.status === 'Running') return 'In progress'
  return 'N/A'
}

function statusBadgeClass(status: string): string {
  if (status === 'Succeeded' || status === 'TestSucceeded' || status === 'Testsucceeded') return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
  if (status === 'Failed') return 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)'
  if (status === 'Running') return 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
  if (status === 'Cancelled') return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
  return 'bg-(--portal-standard-surface) text-(--portal-standard-text)'
}

const FLOW_RUN_COLUMNS: DataTableColumn<FlowRun>[] = [
  {
    key: 'status',
    header: 'Status',
    sortable: true,
    sortValue: (run) => formatStatus(run.status || 'Unknown'),
    cell: (run) => {
      const status = run.status || 'Unknown'
      return (
        <span className={`px-2 py-1 text-xs font-medium rounded-full ${statusBadgeClass(status)}`}>
          {formatStatus(status)}
        </span>
      )
    },
  },
  {
    key: 'startTime',
    header: 'Start Time',
    sortable: true,
    sortValue: (run) => (run.startTime ? new Date(run.startTime).getTime() : null),
    exportValue: (run) => run.startTime ?? '',
    className: 'whitespace-nowrap',
    cell: formatStartTime,
  },
  { key: 'duration', header: 'Duration', className: 'whitespace-nowrap text-(--portal-standard-muted)', cell: formatRunDuration },
  { key: 'trigger', header: 'Trigger', sortable: true, sortValue: (run) => run.triggerType || 'Not reported', className: 'text-(--portal-standard-muted)', cell: (run) => run.triggerType || 'Not reported' },
  { key: 'runId', header: 'Run ID', sortable: true, sortValue: (run) => run.name || run.flowRunId || '', className: 'text-xs text-(--portal-standard-muted) font-mono wrap-anywhere', cell: getRunId },
]

export default function FlowRunsModal({ isOpen, onClose, runs, title, loading, error }: FlowRunsModalProps) {
  if (!isOpen) return null

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="w-full max-w-7xl h-[90vh] rounded-lg bg-(--portal-standard-panel) shadow-xl overflow-hidden flex flex-col"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-(--portal-standard-border) bg-gradient-to-r from-blue-50 to-portal-accent-teal-bg dark:from-gray-900 dark:to-gray-800">
          <DialogTitle className="text-xl font-semibold text-(--portal-standard-text)">
            {title}
          </DialogTitle>
          <button
            type="button"
            className="px-3 py-2 text-sm rounded border border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30 text-(--portal-standard-text) transition-colors"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-auto p-6">
          {loading && (
            <div className="flex items-center justify-center py-12">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-(--portal-standard-info-text)"></div>
            </div>
          )}

          {error && (
            <div className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-lg p-4">
              <div className="flex items-start">
                <svg className="w-5 h-5 text-(--portal-standard-danger-text) mr-3 mt-0.5" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                </svg>
                <div>
                  <h4 className="text-sm font-medium text-(--portal-standard-danger-text)">Error loading flow runs</h4>
                  <p className="text-sm text-(--portal-standard-danger-text) mt-1">{error}</p>
                </div>
              </div>
            </div>
          )}

          {!loading && !error && runs.length === 0 && (
            <div className="text-center py-12">
              <svg className="mx-auto h-12 w-12 text-(--portal-standard-muted)" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
              </svg>
              <h3 className="mt-2 text-sm font-medium text-(--portal-standard-text)">No run history</h3>
              <p className="mt-1 text-sm text-(--portal-standard-muted)">This flow has not been executed yet.</p>
            </div>
          )}

          {!loading && !error && runs.length > 0 && (
            <ClientDataTable<FlowRun>
              caption="Flow runs"
              columns={FLOW_RUN_COLUMNS}
              rows={runs}
              getRowKey={(run, idx) => getRunId(run, idx)}
              searchLabel="Search flow runs"
              searchPlaceholder="Search by status, trigger, or run ID..."
              searchValue={(run) => `${formatStatus(run.status || 'Unknown')} ${run.triggerType || ''} ${run.name || run.flowRunId || ''}`}
              exportFileName="flow-runs"
              emptyMessage="No flow runs match your search."
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
