'use client'

import type { ReactNode } from 'react'
import { formatAbsoluteDateTime } from '@/lib/time'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

type FlowLog = {
  flowlogid: string
  starttime: string
  endtime?: string
  status: string
  workflowname?: string
  cloudflowid?: string
  type?: string | number
  errorcode?: string
  errormessage?: string
  createdon?: string
  level?: number
  ttlinseconds?: number
  flowsessionid?: string
  cloudflowrunid?: string
  desktopflowid?: string
  flowmachineid?: string
  flowmachinegroupid?: string
  workqueueid?: string
  workqueueitemid?: string
  data?: Record<string, unknown>
}

type StatusDisplay = {
  icon: ReactNode
  color: string
  bgColor: string
  label: string
}

// Dataverse flowlog `level` choice values.
const FLOWLOG_LEVEL_LABELS: Record<number, string> = {
  100000000: 'Verbose',
  100000001: 'Debug',
  100000002: 'Information',
  100000003: 'Warning',
  100000004: 'Error',
}

type FlowLogDetailsModalProps = {
  showDetails: boolean
  selectedLog: FlowLog | null
  onClose: () => void
  getStatusDisplay: (status: string) => StatusDisplay
  getDuration: (starttime: string, endtime?: string) => string
}

export default function FlowLogDetailsModal({
  showDetails,
  selectedLog,
  onClose,
  getStatusDisplay,
  getDuration,
}: FlowLogDetailsModalProps) {
  if (!showDetails || !selectedLog) return null

  return (
    <Dialog open={showDetails && !!selectedLog} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        size="full"
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="bg-(--portal-standard-panel) rounded-lg shadow-xl overflow-hidden"
      >
          <div className="border-b border-(--portal-standard-border) bg-(--portal-standard-surface) px-6 py-4">
            <div className="flex justify-between items-start">
              <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">Execution details</DialogTitle>
              <button type="button" onClick={onClose} className="rounded-md p-1 text-(--portal-standard-muted) hover:text-(--portal-standard-text) hover:bg-(--portal-standard-border)/40 transition-colors" aria-label="Close">
                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          <div className="px-6 py-4 overflow-y-auto max-h-[calc(80vh-120px)]">
            <dl className="space-y-4">
              <div>
                <dt className="text-sm font-medium text-(--portal-standard-muted)">Status</dt>
                <dd className="mt-1">
                  <span className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-sm font-medium ${getStatusDisplay(selectedLog.status).bgColor} ${getStatusDisplay(selectedLog.status).color}`}>
                    {getStatusDisplay(selectedLog.status).icon}
                    {getStatusDisplay(selectedLog.status).label}
                  </span>
                </dd>
              </div>

              {selectedLog.workflowname && (
                <div>
                  <dt className="text-sm font-medium text-(--portal-standard-muted)">Workflow name</dt>
                  <dd className="mt-1 text-sm text-(--portal-standard-text)">{selectedLog.workflowname}</dd>
                </div>
              )}

              {selectedLog.cloudflowid && (
                <div>
                  <dt className="text-sm font-medium text-(--portal-standard-muted)">Cloud flow ID</dt>
                  <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.cloudflowid}</dd>
                </div>
              )}

              <div>
                <dt className="text-sm font-medium text-(--portal-standard-muted)">Log ID</dt>
                <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.flowlogid}</dd>
              </div>

              <div>
                <dt className="text-sm font-medium text-(--portal-standard-muted)">Start Time</dt>
                <dd className="mt-1 text-sm text-(--portal-standard-text)">{formatAbsoluteDateTime(selectedLog.starttime)}</dd>
              </div>

              {selectedLog.endtime && (
                <div>
                  <dt className="text-sm font-medium text-(--portal-standard-muted)">End time</dt>
                  <dd className="mt-1 text-sm text-(--portal-standard-text)">{formatAbsoluteDateTime(selectedLog.endtime)}</dd>
                </div>
              )}

              <div>
                <dt className="text-sm font-medium text-(--portal-standard-muted)">Duration</dt>
                <dd className="mt-1 text-sm text-(--portal-standard-text)">{getDuration(selectedLog.starttime, selectedLog.endtime)}</dd>
              </div>

              {selectedLog.type && (
                <div>
                  <dt className="text-sm font-medium text-(--portal-standard-muted)">Type</dt>
                  <dd className="mt-1 text-sm text-(--portal-standard-text)">{selectedLog.type}</dd>
                </div>
              )}

              {selectedLog.errorcode && (
                <div>
                  <dt className="text-sm font-medium text-(--portal-standard-muted)">Error Code</dt>
                  <dd className="mt-1">
                    <code className="text-sm px-2 py-1 bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) rounded">{selectedLog.errorcode}</code>
                  </dd>
                </div>
              )}

              {selectedLog.errormessage && (
                <div>
                  <dt className="text-sm font-medium text-(--portal-standard-muted)">Error Message</dt>
                  <dd className="mt-1">
                    <div className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-lg p-3">
                      <pre className="text-sm text-(--portal-standard-danger-text) whitespace-pre-wrap break-words">{selectedLog.errormessage}</pre>
                    </div>
                  </dd>
                </div>
              )}

              {selectedLog.createdon && (
                <div>
                  <dt className="text-sm font-medium text-(--portal-standard-muted)">Created on</dt>
                  <dd className="mt-1 text-sm text-(--portal-standard-text)">{formatAbsoluteDateTime(selectedLog.createdon)}</dd>
                </div>
              )}
            </dl>

            <div className="pt-6 border-t border-(--portal-standard-border)">
              <h4 className="text-base font-semibold text-(--portal-standard-text) mb-4">Technical details</h4>
              <dl className="space-y-3">
                {selectedLog.level !== undefined && (
                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Level code</dt>
                    <dd className="mt-1">
                      <code className="text-sm px-2 py-1 bg-(--portal-standard-surface) text-(--portal-standard-text) rounded">{selectedLog.level}</code>
                      <span className="ml-2 text-xs text-(--portal-standard-muted)">
                        ({FLOWLOG_LEVEL_LABELS[selectedLog.level] ?? 'Unknown'})
                      </span>
                    </dd>
                  </div>
                )}

                {selectedLog.ttlinseconds !== undefined && (
                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Time to live</dt>
                    <dd className="mt-1 text-sm text-(--portal-standard-text)">
                      {selectedLog.ttlinseconds <= 0 ? 'Forever' : `${selectedLog.ttlinseconds} seconds (${Math.round(selectedLog.ttlinseconds / 60 / 60 / 24)} days)`}
                    </dd>
                  </div>
                )}

                {selectedLog.flowsessionid && (
                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Flow session ID</dt>
                    <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.flowsessionid}</dd>
                  </div>
                )}

                {selectedLog.cloudflowid && (
                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Cloud flow ID</dt>
                    <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.cloudflowid}</dd>
                  </div>
                )}

                {selectedLog.cloudflowrunid && (
                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Cloud flow run ID</dt>
                    <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.cloudflowrunid}</dd>
                  </div>
                )}

                {selectedLog.desktopflowid && (
                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Desktop flow ID</dt>
                    <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.desktopflowid}</dd>
                  </div>
                )}

                {selectedLog.flowmachineid && (
                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Flow machine ID</dt>
                    <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.flowmachineid}</dd>
                  </div>
                )}

                {selectedLog.flowmachinegroupid && (
                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Flow machine group ID</dt>
                    <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.flowmachinegroupid}</dd>
                  </div>
                )}

                {selectedLog.workqueueid && (
                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Work queue ID</dt>
                    <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.workqueueid}</dd>
                  </div>
                )}

                {selectedLog.workqueueitemid && (
                  <div>
                    <dt className="text-sm font-medium text-(--portal-standard-muted)">Work queue item ID</dt>
                    <dd className="mt-1 text-sm font-mono text-(--portal-standard-text) break-all">{selectedLog.workqueueitemid}</dd>
                  </div>
                )}
              </dl>
            </div>

            {selectedLog.data && Object.keys(selectedLog.data).length > 0 && (
              <div className="pt-6 border-t border-(--portal-standard-border)">
                <h4 className="text-base font-semibold text-(--portal-standard-text) mb-4">Action output</h4>
                <div className="space-y-3">
                  {Object.entries(selectedLog.data).map(([key, value]) => {
                    if (['startTime', 'endTime', 'status', 'workflowName', 'errorMessage', 'errorCode'].includes(key)) {
                      return null
                    }

                    if (value && typeof value === 'object' && !Array.isArray(value)) {
                      return (
                        <div key={key} className="bg-(--portal-standard-surface) rounded-lg p-3">
                          <div className="text-sm font-medium text-(--portal-standard-text) mb-2">{key}</div>
                          <div className="ml-4 space-y-1">
                            {Object.entries(value as Record<string, unknown>).map(([subKey, subValue]) => (
                              <div key={subKey} className="text-sm">
                                <span className="text-(--portal-standard-muted)">{subKey}:</span>{' '}
                                <span className="text-(--portal-standard-text) font-mono">
                                  {typeof subValue === 'object' ? JSON.stringify(subValue) : String(subValue)}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )
                    }

                    if (Array.isArray(value)) {
                      return (
                        <div key={key}>
                          <div className="text-sm font-medium text-(--portal-standard-muted)">{key}</div>
                          <div className="mt-1 text-sm text-(--portal-standard-text)">
                            <pre className="bg-(--portal-standard-surface) rounded p-2 overflow-x-auto text-xs">{JSON.stringify(value, null, 2)}</pre>
                          </div>
                        </div>
                      )
                    }

                    return (
                      <div key={key}>
                        <div className="text-sm font-medium text-(--portal-standard-muted)">{key}</div>
                        <div className="mt-1 text-sm text-(--portal-standard-text) font-mono">{String(value)}</div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {selectedLog.data && (
              <div className="pt-6 border-t border-(--portal-standard-border)">
                <details className="group">
                  <summary className="cursor-pointer list-none">
                    <div className="flex items-center justify-between">
                      <h4 className="text-base font-semibold text-(--portal-standard-text)">Raw data (JSON)</h4>
                      <svg className="w-5 h-5 text-(--portal-standard-muted) transition-transform group-open:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                    </div>
                  </summary>
                  <div className="mt-4">
                    <div className="bg-(--portal-standard-surface) border border-(--portal-standard-border) rounded-lg p-4 overflow-x-auto">
                      <pre className="text-xs text-(--portal-standard-text)">{JSON.stringify(selectedLog.data, null, 2)}</pre>
                    </div>
                  </div>
                </details>
              </div>
            )}
          </div>

          <div className="bg-(--portal-standard-surface) px-6 py-3 border-t border-(--portal-standard-border)">
            <div className="flex justify-end">
              <button
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-(--portal-standard-text) bg-white dark:bg-(--portal-standard-border)/60 border border-(--portal-standard-border) rounded-md hover:bg-(--portal-standard-border)/30 transition-colors"
              >
                Close
              </button>
            </div>
          </div>
      </DialogContent>
    </Dialog>
  )
}
