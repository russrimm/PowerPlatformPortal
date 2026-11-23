'use client'

import { format } from 'date-fns'
import { useEffect, useState } from 'react'
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

export type DesktopFlowListItem = {
  name?: string
  workflowid?: string
  workflowId?: string
  createdon?: string
  modifiedon?: string
  statecode?: number
  statuscode?: number
}

interface DesktopFlowDetailsModalProps {
  flow: DesktopFlowListItem | null
  environmentId: string
  isOpen: boolean
  onClose: () => void
}

type FlowRunStatus = {
  statuscode?: number
  statecode?: number
  startedon?: string
  completedon?: string
}

export default function DesktopFlowDetailsModal({
  flow,
  environmentId,
  isOpen,
  onClose,
}: DesktopFlowDetailsModalProps) {
  const [schemaLoading, setSchemaLoading] = useState(false)
  const [schemaError, setSchemaError] = useState<string | null>(null)
  const [inputSchema, setInputSchema] = useState<unknown | null>(null)
  const [outputSchema, setOutputSchema] = useState<unknown | null>(null)

  const [connectionName, setConnectionName] = useState('')
  const [connectionType, setConnectionType] = useState<'connection' | 'reference'>('connection')
  const [runMode, setRunMode] = useState<'attended' | 'unattended'>('attended')
  const [runPriority, setRunPriority] = useState<'normal' | 'high'>('normal')
  const [timeoutSeconds, setTimeoutSeconds] = useState('7200')
  const [inputsJson, setInputsJson] = useState('')

  const [runSubmitting, setRunSubmitting] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [flowSessionId, setFlowSessionId] = useState('')

  const [statusLoading, setStatusLoading] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [statusData, setStatusData] = useState<FlowRunStatus | null>(null)
  const [outputData, setOutputData] = useState<unknown | null>(null)

  const [cancelLoading, setCancelLoading] = useState(false)
  const [cancelError, setCancelError] = useState<string | null>(null)

  const workflowId = flow?.workflowid || flow?.workflowId || ''

  useEffect(() => {
    if (!isOpen || !flow) return

    setSchemaError(null)
    setInputSchema(null)
    setOutputSchema(null)
    setRunError(null)
    setStatusError(null)
    setCancelError(null)
    setFlowSessionId('')
    setStatusData(null)
    setOutputData(null)

    if (!environmentId || !workflowId) {
      setSchemaError('Missing environment or workflow ID')
      return
    }

    let isActive = true
    setSchemaLoading(true)

    fetch(
      `/api/power-platform/desktop-flows/schema?environmentId=${encodeURIComponent(
        environmentId
      )}&workflowId=${encodeURIComponent(workflowId)}`
    )
      .then(async (res) => ({ res, data: await res.json() }))
      .then(({ res, data }) => {
        if (!isActive) return
        if (!res.ok) {
          setSchemaError(data?.message || data?.error || 'Failed to load schemas')
          return
        }
        setInputSchema(data?.inputs ?? null)
        setOutputSchema(data?.outputs ?? null)
        if (data?.errors?.inputs || data?.errors?.outputs) {
          setSchemaError('Some schemas could not be loaded')
        }
      })
      .catch((error) => {
        if (!isActive) return
        setSchemaError(error instanceof Error ? error.message : 'Failed to load schemas')
      })
      .finally(() => {
        if (!isActive) return
        setSchemaLoading(false)
      })

    return () => {
      isActive = false
    }
  }, [environmentId, flow, isOpen, workflowId])

  if (!isOpen || !flow) return null

  const created = flow.createdon ? safeFormatDate(flow.createdon) : null
  const modified = flow.modifiedon ? safeFormatDate(flow.modifiedon) : null

  const handleTriggerRun = async () => {
    setRunError(null)
    setStatusError(null)
    setCancelError(null)

    if (!environmentId || !workflowId) {
      setRunError('Missing environment or workflow ID')
      return
    }

    if (!connectionName.trim()) {
      setRunError('Connection name is required')
      return
    }

    let inputsPayload: unknown | undefined
    if (inputsJson.trim()) {
      try {
        inputsPayload = JSON.parse(inputsJson)
      } catch {
        setRunError('Inputs must be valid JSON')
        return
      }
    }

    const timeoutValue = Number(timeoutSeconds)
    const timeout = Number.isFinite(timeoutValue) && timeoutValue > 0 ? timeoutValue : undefined

    setRunSubmitting(true)
    try {
      const response = await fetch('/api/power-platform/desktop-flows/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          environmentId,
          workflowId,
          connectionName: connectionName.trim(),
          connectionType: connectionType === 'reference' ? 2 : 1,
          runMode,
          runPriority,
          timeout,
          inputs: inputsPayload,
        }),
      })

      const data = await response.json()
      if (!response.ok) {
        setRunError(data?.message || data?.error || 'Failed to trigger desktop flow')
        return
      }

      const newSessionId = data?.flowsessionId || data?.flowSessionId
      if (typeof newSessionId === 'string') {
        setFlowSessionId(newSessionId)
      } else {
        setRunError('Desktop flow run started, but no session ID was returned')
      }
    } catch (error) {
      setRunError(error instanceof Error ? error.message : 'Failed to trigger desktop flow')
    } finally {
      setRunSubmitting(false)
    }
  }

  const handleRefreshStatus = async () => {
    setStatusError(null)
    setOutputData(null)

    if (!environmentId || !workflowId) {
      setStatusError('Missing environment or workflow ID')
      return
    }

    if (!flowSessionId.trim()) {
      setStatusError('Flow session ID is required')
      return
    }

    setStatusLoading(true)
    try {
      const response = await fetch(
        `/api/power-platform/desktop-flows/runs?environmentId=${encodeURIComponent(
          environmentId
        )}&flowSessionId=${encodeURIComponent(flowSessionId)}&includeOutputs=true`
      )

      const data = await response.json()
      if (!response.ok) {
        setStatusError(data?.message || data?.error || 'Failed to load flow status')
        return
      }

      setStatusData(data?.status ?? null)
      setOutputData(data?.outputs ?? null)
      if (data?.outputsError) {
        setStatusError('Outputs could not be loaded')
      }
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : 'Failed to load flow status')
    } finally {
      setStatusLoading(false)
    }
  }

  const handleCancelRun = async () => {
    setCancelError(null)
    if (!environmentId || !workflowId) {
      setCancelError('Missing environment or workflow ID')
      return
    }

    if (!flowSessionId.trim()) {
      setCancelError('Flow session ID is required to cancel a run')
      return
    }

    setCancelLoading(true)
    try {
      const response = await fetch('/api/power-platform/desktop-flows/runs/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          environmentId,
          flowSessionId: flowSessionId.trim(),
        }),
      })

      const data = await response.json()
      if (!response.ok) {
        setCancelError(data?.message || data?.error || 'Failed to cancel desktop flow')
        return
      }
    } catch (error) {
      setCancelError(error instanceof Error ? error.message : 'Failed to cancel desktop flow')
    } finally {
      setCancelLoading(false)
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent size="2xl" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="break-words">{flow.name || 'Desktop Flow'}</DialogTitle>
        </DialogHeader>

        <DialogBody>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="font-medium text-(--portal-standard-text)">Workflow ID</dt>
                <dd className="mt-1 font-mono text-(--portal-standard-text) break-all">
                  {workflowId || 'N/A'}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-(--portal-standard-text)">Type</dt>
                <dd className="mt-1 text-(--portal-standard-text)">Desktop Flow</dd>
              </div>
              <div>
                <dt className="font-medium text-(--portal-standard-text)">Created</dt>
                <dd className="mt-1 text-(--portal-standard-text)">{created ?? 'N/A'}</dd>
              </div>
              <div>
                <dt className="font-medium text-(--portal-standard-text)">Modified</dt>
                <dd className="mt-1 text-(--portal-standard-text)">{modified ?? 'N/A'}</dd>
              </div>
            </dl>

            <div className="mt-6 border-t border-(--portal-standard-border) pt-4">
              <h3 className="text-sm font-semibold text-(--portal-standard-text) mb-2">Input Schema</h3>
              {schemaLoading ? (
                <p className="text-sm text-(--portal-standard-muted)">Loading schemas...</p>
              ) : schemaError ? (
                <p className="text-sm text-(--portal-standard-danger-text)">{schemaError}</p>
              ) : inputSchema ? (
                <pre className="text-xs bg-(--portal-standard-surface) border border-(--portal-standard-border) rounded-md p-3 overflow-x-auto">
                  {formatJson(inputSchema)}
                </pre>
              ) : (
                <p className="text-sm text-(--portal-standard-muted)">No input schema available.</p>
              )}
            </div>

            <div className="mt-4 border-t border-(--portal-standard-border) pt-4">
              <h3 className="text-sm font-semibold text-(--portal-standard-text) mb-2">Output Schema</h3>
              {schemaLoading ? (
                <p className="text-sm text-(--portal-standard-muted)">Loading schemas...</p>
              ) : schemaError ? (
                <p className="text-sm text-(--portal-standard-danger-text)">{schemaError}</p>
              ) : outputSchema ? (
                <pre className="text-xs bg-(--portal-standard-surface) border border-(--portal-standard-border) rounded-md p-3 overflow-x-auto">
                  {formatJson(outputSchema)}
                </pre>
              ) : (
                <p className="text-sm text-(--portal-standard-muted)">No output schema available.</p>
              )}
            </div>

            <div className="mt-6 border-t border-(--portal-standard-border) pt-4">
              <h3 className="text-sm font-semibold text-(--portal-standard-text) mb-3">Trigger Desktop Flow</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                <label className="flex flex-col gap-1">
                  <span className="text-(--portal-standard-text)">Connection name</span>
                  <input
                    value={connectionName}
                    onChange={(event) => setConnectionName(event.target.value)}
                    className="rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 text-(--portal-standard-text)"
                    placeholder="shared_uiflow"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-(--portal-standard-text)">Connection type</span>
                  <select
                    value={connectionType}
                    onChange={(event) => setConnectionType(event.target.value as 'connection' | 'reference')}
                    className="rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 text-(--portal-standard-text)"
                  >
                    <option value="connection">Connection name</option>
                    <option value="reference">Connection reference</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-(--portal-standard-text)">Run mode</span>
                  <select
                    value={runMode}
                    onChange={(event) => setRunMode(event.target.value as 'attended' | 'unattended')}
                    className="rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 text-(--portal-standard-text)"
                  >
                    <option value="attended">Attended</option>
                    <option value="unattended">Unattended</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-(--portal-standard-text)">Priority</span>
                  <select
                    value={runPriority}
                    onChange={(event) => setRunPriority(event.target.value as 'normal' | 'high')}
                    className="rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 text-(--portal-standard-text)"
                  >
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-(--portal-standard-text)">Timeout (seconds)</span>
                  <input
                    value={timeoutSeconds}
                    onChange={(event) => setTimeoutSeconds(event.target.value)}
                    className="rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 text-(--portal-standard-text)"
                    placeholder="7200"
                  />
                </label>
              </div>
              <label className="mt-3 flex flex-col gap-1 text-sm">
                <span className="text-(--portal-standard-text)">Inputs (JSON)</span>
                <textarea
                  value={inputsJson}
                  onChange={(event) => setInputsJson(event.target.value)}
                  rows={4}
                  className="rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 text-(--portal-standard-text) font-mono text-xs"
                  placeholder='{"Input1":"Value"}'
                />
              </label>
              {runError && <p className="mt-2 text-sm text-(--portal-standard-danger-text)">{runError}</p>}
              <div className="mt-3">
                <button
                  type="button"
                  onClick={handleTriggerRun}
                  disabled={runSubmitting}
                  className="inline-flex items-center justify-center rounded-md bg-(--portal-standard-action) px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-(--portal-standard-action-hover) disabled:opacity-60"
                >
                  {runSubmitting ? 'Starting...' : 'Trigger Run'}
                </button>
              </div>
            </div>

            <div className="mt-6 border-t border-(--portal-standard-border) pt-4">
              <h3 className="text-sm font-semibold text-(--portal-standard-text) mb-3">Run Status</h3>
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-(--portal-standard-text)">Flow session ID</span>
                <input
                  value={flowSessionId}
                  onChange={(event) => setFlowSessionId(event.target.value)}
                  className="rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 text-(--portal-standard-text) font-mono text-xs"
                  placeholder="Paste flow session ID"
                />
              </label>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleRefreshStatus}
                  disabled={statusLoading}
                  className="inline-flex items-center justify-center rounded-md border border-(--portal-standard-border) px-4 py-2 text-sm font-medium text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-60"
                >
                  {statusLoading ? 'Refreshing...' : 'Refresh Status'}
                </button>
                <button
                  type="button"
                  onClick={handleCancelRun}
                  disabled={cancelLoading}
                  className="inline-flex items-center justify-center rounded-md border border-(--portal-standard-danger-text)/30 px-4 py-2 text-sm font-medium text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg) disabled:opacity-60"
                >
                  {cancelLoading ? 'Canceling...' : 'Cancel Run'}
                </button>
              </div>
              {statusError && <p className="mt-2 text-sm text-(--portal-standard-danger-text)">{statusError}</p>}
              {cancelError && <p className="mt-2 text-sm text-(--portal-standard-danger-text)">{cancelError}</p>}
              {statusData && (
                <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                  <div>
                    <dt className="font-medium text-(--portal-standard-text)">State code</dt>
                    <dd className="mt-1 text-(--portal-standard-text)">{statusData.statecode ?? 'N/A'}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-(--portal-standard-text)">Status code</dt>
                    <dd className="mt-1 text-(--portal-standard-text)">{statusData.statuscode ?? 'N/A'}</dd>
                  </div>
                  <div>
                    <dt className="font-medium text-(--portal-standard-text)">Started</dt>
                    <dd className="mt-1 text-(--portal-standard-text)">
                      {statusData.startedon ? safeFormatDate(statusData.startedon) : 'N/A'}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium text-(--portal-standard-text)">Completed</dt>
                    <dd className="mt-1 text-(--portal-standard-text)">
                      {statusData.completedon ? safeFormatDate(statusData.completedon) : 'N/A'}
                    </dd>
                  </div>
                </dl>
              )}
              {outputData !== null && (
                <div className="mt-4">
                  <h4 className="text-sm font-semibold text-(--portal-standard-text) mb-2">Outputs</h4>
                  <pre className="text-xs bg-(--portal-standard-surface) border border-(--portal-standard-border) rounded-md p-3 overflow-x-auto">
                    {formatJson(outputData)}
                  </pre>
                </div>
              )}
            </div>
        </DialogBody>

        <DialogFooter>
          <DialogClose className="inline-flex justify-center rounded-md border border-(--portal-standard-border) shadow-sm px-4 py-2 bg-(--portal-standard-panel) text-sm font-medium text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-(--portal-standard-focus)">
            Close
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function safeFormatDate(value: string) {
  try {
    return format(new Date(value), 'PPp')
  } catch {
    return null
  }
}

function formatJson(value: unknown) {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}
