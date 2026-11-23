'use client'

import { useId, useState, useRef, useEffect } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { SolutionDetails, StagedUpgradeSummary } from '@/lib/power-platform/solution-metadata'

interface Solution {
  solutionid?: string
  uniquename: string
  friendlyname?: string
  version?: string
  ismanaged?: boolean
}

type ImportMode = 'import' | 'stage' | 'upgrade'

type OperationStatus = 'idle' | 'running' | 'succeeded' | 'failed' | 'polling'

interface Toast {
  id: number
  message: string
  type: 'success' | 'error' | 'info'
}

interface SolutionALMModalProps {
  open: boolean
  instanceUrl: string
  solution: Solution | null
  onClose: () => void
  onRefresh: () => void
}

interface FailureBody {
  error?: string
  errorKind?: string
  errorCode?: string
  connectionReferences?: string[]
  outcomeUnknown?: boolean
}

/** Turn a failed ALM response into guidance that names the actual cause. */
function describeFailure(data: FailureBody | null | undefined, fallback: string): string {
  if (!data) return fallback
  if (data.outcomeUnknown) {
    return `${fallback}: the request timed out and the outcome is unknown. Check the solution history before trying again.`
  }
  switch (data.errorKind) {
    case 'target_access_denied':
      return 'Your account is not a member of this environment. Ask an administrator to add you with a security role that can manage solutions.'
    case 'missing_dependencies':
      return `${fallback}: required components are missing. Import the solutions this one depends on first.`
    case 'missing_connection_references': {
      const names = data.connectionReferences?.length ? ` (${data.connectionReferences.join(', ')})` : ''
      return `${fallback}: the target is missing connection references${names}. Create them in the target environment, then try again.`
    }
    case 'conflict':
      return `${fallback}: a solution with that name or version already exists.`
    default:
      return data.errorCode ? `${data.error || fallback} (${data.errorCode})` : data.error || fallback
  }
}

export default function SolutionALMModal({
  open,
  instanceUrl,
  solution,
  onClose,
  onRefresh,
}: SolutionALMModalProps) {
  const fieldId = useId()
  const [activeTab, setActiveTab] = useState<'import' | 'actions'>('actions')

  // Import state
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importMode, setImportMode] = useState<ImportMode>('import')
  const [overwriteUnmanaged, setOverwriteUnmanaged] = useState(false)
  const [publishWorkflows, setPublishWorkflows] = useState(true)
  const [skipDeps, setSkipDeps] = useState(false)

  // Clone patch state
  const [clonePatchDisplayName, setClonePatchDisplayName] = useState('')
  const [clonePatchVersion, setClonePatchVersion] = useState('')

  // Clone solution state
  const [cloneSolutionDisplayName, setCloneSolutionDisplayName] = useState('')
  const [cloneSolutionVersion, setCloneSolutionVersion] = useState('')

  // A staged upgrade is a holding solution named <uniquename>_Upgrade; only then can it be applied.
  // The state is keyed by solution so a previous solution's result is never shown for another.
  const solutionId = solution?.solutionid
  const [stagedResult, setStagedResult] = useState<{ solutionId?: string; status: 'loading' | 'known' | 'unknown'; data: StagedUpgradeSummary | null }>({
    status: 'loading',
    data: null,
  })
  const [stagedReloads, setStagedReloads] = useState(0)
  const forceFreshStagedRef = useRef(false)
  const staged: { status: 'loading' | 'known' | 'unknown'; data: StagedUpgradeSummary | null } =
    stagedResult.solutionId === solutionId ? stagedResult : { status: 'loading', data: null }

  // Operation tracking
  const [opStatus, setOpStatus] = useState<OperationStatus>('idle')
  const [opMessage, setOpMessage] = useState('')
  const [toasts, setToasts] = useState<Toast[]>([])
  const pollRef = useRef<NodeJS.Timeout | null>(null)
  const toastIdRef = useRef(0)

  useEffect(() => {
    if (!open || !solutionId) return
    let active = true
    const refresh = forceFreshStagedRef.current
    forceFreshStagedRef.current = false
    fetch(
      `/api/power-platform/dataverse/solutions/${encodeURIComponent(solutionId)}/details?instanceUrl=${encodeURIComponent(instanceUrl)}${refresh ? '&refresh=true' : ''}`,
    )
      .then(async (res) => ({ ok: res.ok, json: (await res.json().catch(() => null)) as SolutionDetails | null }))
      .then(({ ok, json }) => {
        if (!active) return
        if (!ok || !json || json.stagedUpgrade.status === 'failed') {
          setStagedResult({ solutionId, status: 'unknown', data: null })
          return
        }
        setStagedResult({ solutionId, status: 'known', data: json.stagedUpgrade.data ?? null })
      })
      .catch(() => {
        if (active) setStagedResult({ solutionId, status: 'unknown', data: null })
      })
    return () => {
      active = false
    }
  }, [open, solutionId, instanceUrl, stagedReloads])

  // Stop any in-flight status polling when the modal closes or unmounts, so it
  // doesn't keep firing fetch/setState calls in the background indefinitely.
  useEffect(() => {
    if (!open && pollRef.current) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current)
        pollRef.current = null
      }
    }
  }, [open])

  if (!open) return null

  function addToast(message: string, type: Toast['type'] = 'info') {
    const id = ++toastIdRef.current
    setToasts((prev) => [...prev, { id, message, type }])
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 5000)
  }

  /** Re-read the parent list and this solution's staged-upgrade state after a change. */
  function refreshAfterChange() {
    onRefresh()
    forceFreshStagedRef.current = true
    setStagedResult({ solutionId, status: 'loading', data: null })
    setStagedReloads((count) => count + 1)
  }

  function stopPolling() {
    if (pollRef.current) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
  }

  async function pollOperationStatus(asyncOperationId: string, description: string) {
    setOpStatus('polling')
    setOpMessage(`${description} — checking status...`)

    const poll = async () => {
      try {
        const res = await fetch(
          `/api/power-platform/dataverse/solutions/operation-status?instanceUrl=${encodeURIComponent(instanceUrl)}&asyncOperationId=${encodeURIComponent(asyncOperationId)}`,
        )
        const data = await res.json()
        if (!res.ok) {
          stopPolling()
          setOpStatus('failed')
          setOpMessage(data.error || 'Failed to check operation status')
          addToast(data.error || 'Operation status check failed', 'error')
          return
        }

        if (data.isComplete) {
          stopPolling()
          if (data.isSuccessful) {
            setOpStatus('succeeded')
            setOpMessage(`${description} completed successfully`)
            addToast(`${description} completed successfully`, 'success')
            refreshAfterChange()
          } else {
            setOpStatus('failed')
            setOpMessage(data.message || `${description} failed`)
            addToast(data.message || `${description} failed`, 'error')
          }
        } else {
          setOpMessage(`${description} — ${data.status || 'In Progress'}...`)
        }
      } catch {
        stopPolling()
        setOpStatus('failed')
        setOpMessage('Failed to check operation status')
        addToast('Failed to check operation status', 'error')
      }
    }

    await poll()
    pollRef.current = setInterval(poll, 5000)
  }

  async function handlePublishAll() {
    setOpStatus('running')
    setOpMessage('Publishing all customizations...')
    try {
      const res = await fetch('/api/power-platform/dataverse/solutions/publish-all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceUrl }),
      })
      const data = await res.json()
      if (!res.ok) {
        setOpStatus('failed')
        setOpMessage(data.error || 'Publish all failed')
        addToast(data.error || 'Publish all failed', 'error')
        return
      }
      setOpStatus('succeeded')
      setOpMessage(data.message)
      addToast(data.message, 'success')
      refreshAfterChange()
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Publish all failed'
      setOpStatus('failed')
      setOpMessage(msg)
      addToast(msg, 'error')
    }
  }

  async function handleDeleteAndPromote() {
    if (!solution) return
    setOpStatus('running')
    setOpMessage(`Applying the staged upgrade to ${solution.friendlyname || solution.uniquename}...`)
    try {
      const res = await fetch('/api/power-platform/dataverse/solutions/delete-promote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceUrl, solutionName: solution.uniquename }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        const message = describeFailure(data, 'Applying the staged upgrade failed')
        setOpStatus('failed')
        setOpMessage(message)
        addToast(message, 'error')
        return
      }
      setOpStatus('succeeded')
      setOpMessage(data.message)
      addToast(data.message, 'success')
      refreshAfterChange()
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Applying the staged upgrade failed'
      setOpStatus('failed')
      setOpMessage(msg)
      addToast(msg, 'error')
    }
  }

  async function handleClonePatch() {
    if (!solution) return
    if (!clonePatchDisplayName || !clonePatchVersion) {
      addToast('Display name and version are required', 'error')
      return
    }
    setOpStatus('running')
    setOpMessage(`Cloning ${solution.friendlyname || solution.uniquename} as patch...`)
    try {
      const res = await fetch('/api/power-platform/dataverse/solutions/clone-patch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          displayName: clonePatchDisplayName,
          parentSolutionUniqueName: solution.uniquename,
          versionNumber: clonePatchVersion,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setOpStatus('failed')
        setOpMessage(data.error || 'Clone as patch failed')
        addToast(data.error || 'Clone as patch failed', 'error')
        return
      }
      setOpStatus('succeeded')
      setOpMessage(data.message)
      addToast(data.message, 'success')
      setClonePatchDisplayName('')
      setClonePatchVersion('')
      refreshAfterChange()
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Clone as patch failed'
      setOpStatus('failed')
      setOpMessage(msg)
      addToast(msg, 'error')
    }
  }

  async function handleCloneSolution() {
    if (!solution) return
    if (!cloneSolutionDisplayName || !cloneSolutionVersion) {
      addToast('Display name and version are required', 'error')
      return
    }
    setOpStatus('running')
    setOpMessage(`Cloning ${solution.friendlyname || solution.uniquename} as a new solution...`)
    try {
      const res = await fetch('/api/power-platform/dataverse/solutions/clone-solution', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          displayName: cloneSolutionDisplayName,
          parentSolutionUniqueName: solution.uniquename,
          versionNumber: cloneSolutionVersion,
        }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        const message = describeFailure(data, 'Clone solution failed')
        setOpStatus('failed')
        setOpMessage(message)
        addToast(message, 'error')
        return
      }
      setOpStatus('succeeded')
      setOpMessage(data.message)
      addToast(data.message, 'success')
      setCloneSolutionDisplayName('')
      setCloneSolutionVersion('')
      refreshAfterChange()
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Clone solution failed'
      setOpStatus('failed')
      setOpMessage(msg)
      addToast(msg, 'error')
    }
  }

  async function handleImport() {
    if (!importFile) {
      addToast('Please select a solution file', 'error')
      return
    }
    setOpStatus('running')
    setOpMessage('Reading solution file...')

    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => {
          const result = reader.result as string
          // Strip data:...;base64, prefix
          resolve(result.split(',')[1] ?? result)
        }
        reader.onerror = () => reject(new Error('Failed to read file'))
        reader.readAsDataURL(importFile)
      })

      setOpMessage('Uploading solution...')
      const importJobId = crypto.randomUUID()
      const isUpgradeNow = importMode === 'upgrade'
      const res = await fetch(
        isUpgradeNow
          ? '/api/power-platform/dataverse/solutions/stage-upgrade'
          : '/api/power-platform/dataverse/solutions/import',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            instanceUrl,
            customizationFile: base64,
            importJobId,
            overwriteUnmanagedCustomizations: overwriteUnmanaged,
            publishWorkflows,
            skipProductUpdateDependencies: skipDeps,
            ...(isUpgradeNow ? {} : { holdingSolution: importMode === 'stage' }),
          }),
        },
      )
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        const message = describeFailure(data, 'Solution import failed')
        setOpStatus('failed')
        setOpMessage(message)
        addToast(message, 'error')
        return
      }
      if (data.asyncOperationId) {
        await pollOperationStatus(
          data.asyncOperationId,
          importMode === 'stage' ? 'Staging solution for upgrade' : 'Solution Import',
        )
      } else {
        setOpStatus('succeeded')
        setOpMessage(data.message)
        addToast(data.message, 'success')
        refreshAfterChange()
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Solution import failed'
      setOpStatus('failed')
      setOpMessage(msg)
      addToast(msg, 'error')
    }
  }

  const isOperating = opStatus === 'running' || opStatus === 'polling'

  function resetOp() {
    stopPolling()
    setOpStatus('idle')
    setOpMessage('')
  }

  function handleClose() {
    stopPolling()
    resetOp()
    setImportFile(null)
    setImportMode('import')
    setClonePatchDisplayName('')
    setClonePatchVersion('')
    setCloneSolutionDisplayName('')
    setCloneSolutionVersion('')
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !isOperating) handleClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="w-full max-w-5xl flex flex-col rounded-lg bg-(--portal-standard-panel) shadow-xl max-h-[90vh]"
        onEscapeKeyDown={(event) => { if (isOperating) event.preventDefault() }}
        onInteractOutside={(event) => { if (isOperating) event.preventDefault() }}
      >
      {/* Toast notifications */}
      <div className="fixed top-4 right-4 z-[70] flex flex-col gap-2 pointer-events-none">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`px-4 py-3 rounded-lg shadow-lg text-sm text-white max-w-sm ${
              toast.type === 'success'
                ? 'bg-green-600'
                : toast.type === 'error'
                ? 'bg-red-600'
                : 'bg-(--portal-standard-action)'
            }`}
          >
            {toast.message}
          </div>
        ))}
      </div>

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-(--portal-standard-border)">
          <div>
            <DialogTitle className="text-base font-semibold text-(--portal-standard-text)">
              Solution Lifecycle Management
            </DialogTitle>
            {solution && (
              <DialogDescription className="text-xs text-(--portal-standard-muted) mt-0.5">
                {solution.friendlyname || solution.uniquename}
                {solution.version && <span className="ml-2 font-mono">v{solution.version}</span>}
              </DialogDescription>
            )}
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={isOperating}
            className="p-1.5 rounded text-(--portal-standard-muted) hover:text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50"
            aria-label="Close"
          >
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-(--portal-standard-border) px-5">
          <button
            type="button"
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors ${
              activeTab === 'actions'
                ? 'border-(--portal-standard-info-text) text-(--portal-standard-info-text)'
                : 'border-transparent text-(--portal-standard-muted) hover:text-(--portal-standard-text)'
            }`}
            onClick={() => setActiveTab('actions')}
          >
            Actions
          </button>
          <button
            type="button"
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors ${
              activeTab === 'import'
                ? 'border-(--portal-standard-info-text) text-(--portal-standard-info-text)'
                : 'border-transparent text-(--portal-standard-muted) hover:text-(--portal-standard-text)'
            }`}
            onClick={() => setActiveTab('import')}
          >
            Import Solution
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Status bar */}
          {opStatus !== 'idle' && (
            <div
              className={`px-4 py-3 rounded-lg text-sm flex items-center gap-3 ${
                opStatus === 'succeeded'
                  ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text) border border-(--portal-standard-success-text)/30'
                  : opStatus === 'failed'
                  ? 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) border border-(--portal-standard-danger-text)/30'
                  : 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text) border border-(--portal-standard-info-text)/30'
              }`}
            >
              {isOperating && (
                <svg className="animate-spin h-4 w-4 shrink-0" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                </svg>
              )}
              <span className="flex-1">{opMessage}</span>
              {!isOperating && (
                <button type="button" onClick={resetOp} className="text-xs underline opacity-70 hover:opacity-100">
                  Dismiss
                </button>
              )}
            </div>
          )}

          {activeTab === 'actions' && (
            <div className="space-y-4">
              {/* Environment-level actions */}
              <section>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-(--portal-standard-muted) mb-3">
                  Environment Actions
                </h4>
                <div className="grid grid-cols-1 gap-2">
                  <ActionCard
                    title="Publish All Customizations"
                    description="Publishes all pending unpublished customizations in this environment."
                    buttonLabel="Publish All"
                    buttonColor="blue"
                    disabled={isOperating}
                    onAction={handlePublishAll}
                  />
                </div>
              </section>

              {/* Solution-level actions */}
              {solution && (
                <section>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-(--portal-standard-muted) mb-3">
                    Solution Actions — {solution.friendlyname || solution.uniquename}
                  </h4>
                  <div className="grid grid-cols-1 gap-3">
                    <p role="status" className="text-xs text-[color:var(--portal-standard-muted)]">
                      {staged.status === 'loading'
                        ? 'Checking for a staged upgrade…'
                        : staged.status === 'unknown'
                          ? 'Could not check for a staged upgrade. To stage one, import the new version as a holding solution on the Import Solution tab.'
                          : staged.data
                            ? `Staged upgrade ready: ${staged.data.uniqueName}${staged.data.version ? ` (v${staged.data.version})` : ''}.`
                            : 'No staged upgrade is waiting. Import the new version as a holding solution on the Import Solution tab to stage one.'}
                    </p>
                    <ActionCard
                      title="Apply staged upgrade"
                      description="Replaces this managed solution, and all of its patches, with the staged holding solution. Irreversible."
                      buttonLabel="Apply upgrade"
                      buttonColor="red"
                      disabled={isOperating || staged.status !== 'known' || !staged.data}
                      onAction={handleDeleteAndPromote}
                      confirmLabel={`Type "DELETE" to confirm replacing ${solution.uniquename} with the staged upgrade`}
                      confirmValue="DELETE"
                    />
                  </div>
                </section>
              )}

              {/* Clone actions */}
              {solution && (
                <section>
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-(--portal-standard-muted) mb-3">
                    Clone Actions
                  </h4>
                  <div className="space-y-4">
                    {/* Clone as Patch */}
                    <div className="rounded-lg border border-(--portal-standard-border) p-4">
                      <div className="font-medium text-sm text-(--portal-standard-text) mb-1">Clone as Patch</div>
                      <p className="text-xs text-(--portal-standard-muted) mb-3">
                        Creates a patch solution derived from this solution for minor updates.
                      </p>
                      <div className="grid grid-cols-2 gap-3 mb-3">
                        <div>
                          <label htmlFor={`${fieldId}-clone-patch-display-name`} className="block text-xs font-medium text-(--portal-standard-text) mb-1">
                            Patch Display Name
                          </label>
                          <input
                            id={`${fieldId}-clone-patch-display-name`}
                            type="text"
                            value={clonePatchDisplayName}
                            onChange={(e) => setClonePatchDisplayName(e.target.value)}
                            placeholder="e.g. My Solution Patch"
                            className="w-full px-2.5 py-1.5 text-sm border border-(--portal-standard-border) rounded bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text)"
                            disabled={isOperating}
                          />
                        </div>
                        <div>
                          <label htmlFor={`${fieldId}-clone-patch-version`} className="block text-xs font-medium text-(--portal-standard-text) mb-1">
                            Version
                          </label>
                          <input
                            id={`${fieldId}-clone-patch-version`}
                            type="text"
                            value={clonePatchVersion}
                            onChange={(e) => setClonePatchVersion(e.target.value)}
                            placeholder="e.g. 1.0.0.1"
                            className="w-full px-2.5 py-1.5 text-sm border border-(--portal-standard-border) rounded bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text)"
                            disabled={isOperating}
                          />
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleClonePatch}
                        disabled={isOperating || !clonePatchDisplayName || !clonePatchVersion}
                        className="px-3 py-1.5 text-xs rounded border border-portal-accent-indigo-border text-portal-accent-indigo-fg hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        Clone as Patch
                      </button>
                    </div>

                    {/* Clone as Solution */}
                    <div className="rounded-lg border border-(--portal-standard-border) p-4">
                      <div className="font-medium text-sm text-(--portal-standard-text) mb-1">Clone as Solution</div>
                      <p className="text-xs text-(--portal-standard-muted) mb-3">
                        Rolls this unmanaged solution and all of its patches into a new solution. The new version must be higher than {solution.version ? `v${solution.version}` : 'the current version'} in its major and minor numbers.
                      </p>
                      <div className="grid grid-cols-2 gap-3 mb-3">
                        <div>
                          <label htmlFor={`${fieldId}-clone-solution-display-name`} className="block text-xs font-medium text-(--portal-standard-text) mb-1">
                            New Solution Name
                          </label>
                          <input
                            id={`${fieldId}-clone-solution-display-name`}
                            type="text"
                            value={cloneSolutionDisplayName}
                            onChange={(e) => setCloneSolutionDisplayName(e.target.value)}
                            placeholder="e.g. My New Solution"
                            className="w-full px-2.5 py-1.5 text-sm border border-(--portal-standard-border) rounded bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text)"
                            disabled={isOperating}
                          />
                        </div>
                        <div>
                          <label htmlFor={`${fieldId}-clone-solution-version`} className="block text-xs font-medium text-(--portal-standard-text) mb-1">
                            Version
                          </label>
                          <input
                            id={`${fieldId}-clone-solution-version`}
                            type="text"
                            value={cloneSolutionVersion}
                            onChange={(e) => setCloneSolutionVersion(e.target.value)}
                            placeholder="e.g. 1.0.0.0"
                            className="w-full px-2.5 py-1.5 text-sm border border-(--portal-standard-border) rounded bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text)"
                            disabled={isOperating}
                          />
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleCloneSolution}
                        disabled={isOperating || !cloneSolutionDisplayName || !cloneSolutionVersion || solution.ismanaged === true}
                        title={solution.ismanaged === true ? 'Only an unmanaged solution can be cloned as a solution.' : undefined}
                        className="px-3 py-1.5 text-xs rounded border border-portal-accent-purple-border text-portal-accent-purple-fg hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      >
                        Clone as Solution
                      </button>
                    </div>
                  </div>
                </section>
              )}
            </div>
          )}

          {activeTab === 'import' && (
            <div className="space-y-4">
              <p className="text-sm text-(--portal-standard-muted)">
                Select a solution <code className="text-xs bg-(--portal-standard-surface) px-1 py-0.5 rounded">.zip</code> file to import into this environment.
              </p>

              {/* File picker */}
              <div>
                <label htmlFor={`${fieldId}-import-file`} className="block text-xs font-medium text-(--portal-standard-text) mb-1">
                  Solution File (.zip)
                </label>
                <input
                  id={`${fieldId}-import-file`}
                  type="file"
                  accept=".zip,application/zip"
                  disabled={isOperating}
                  onChange={(e) => setImportFile(e.target.files?.[0] ?? null)}
                  className="block w-full text-sm text-(--portal-standard-text) file:mr-3 file:py-1.5 file:px-3 file:rounded file:border file:border-(--portal-standard-border) file:text-xs file:bg-white dark:file:bg-(--portal-standard-border)/60 file:text-(--portal-standard-text) hover:file:bg-(--portal-standard-border)/30 disabled:opacity-50"
                />
                {importFile && (
                  <p className="text-xs text-(--portal-standard-muted) mt-1">
                    {importFile.name} — {(importFile.size / 1024).toFixed(0)} KB
                  </p>
                )}
              </div>

              {/* Import mode */}
              <fieldset className="space-y-2 border border-[color:var(--portal-standard-border)] rounded-lg p-4" disabled={isOperating}>
                <legend className="px-1 text-xs font-semibold text-[color:var(--portal-standard-muted)] uppercase tracking-wider">Import mode</legend>
                {([
                  ['import', 'Import (new install or update)', 'Installs the solution, or updates the installed version in place.'],
                  ['stage', 'Stage for upgrade (holding solution)', 'Imports the new managed version next to the installed one. Apply it later from Actions to replace the installed solution and its patches.'],
                  ['upgrade', 'Upgrade now (stage and upgrade)', 'Imports and applies the upgrade in one step. The request stays open until it finishes, so use staging for large solutions.'],
                ] as const).map(([value, label, description]) => (
                  <label key={value} htmlFor={`${fieldId}-mode-${value}`} className="flex items-start gap-3 cursor-pointer">
                    <input
                      id={`${fieldId}-mode-${value}`}
                      type="radio"
                      name={`${fieldId}-import-mode`}
                      value={value}
                      checked={importMode === value}
                      onChange={() => setImportMode(value)}
                      className="mt-0.5 accent-[color:var(--portal-standard-accent)]"
                    />
                    <div>
                      <span className="text-sm">{label}</span>
                      <p className="text-xs text-[color:var(--portal-standard-muted)]">{description}</p>
                    </div>
                  </label>
                ))}
              </fieldset>

              {/* Import options */}
              <div className="space-y-2 border border-(--portal-standard-border) rounded-lg p-4">
                <p className="text-xs font-semibold text-(--portal-standard-muted) uppercase tracking-wider mb-3">Import Options</p>
                <CheckboxOption
                  id="overwriteUnmanaged"
                  label="Overwrite unmanaged customizations"
                  description="Replace existing unmanaged customizations with those from the solution."
                  checked={overwriteUnmanaged}
                  onChange={setOverwriteUnmanaged}
                  disabled={isOperating}
                />
                <CheckboxOption
                  id="publishWorkflows"
                  label="Activate workflows (enabled by default)"
                  description="Publish any workflows included in the solution after import."
                  checked={publishWorkflows}
                  onChange={setPublishWorkflows}
                  disabled={isOperating}
                />
                <CheckboxOption
                  id="skipDeps"
                  label="Skip product update dependencies"
                  description="Skip dependency checks for product updates."
                  checked={skipDeps}
                  onChange={setSkipDeps}
                  disabled={isOperating}
                />
              </div>

              <button
                type="button"
                onClick={handleImport}
                disabled={isOperating || !importFile}
                className="px-4 py-2 text-sm rounded border border-(--portal-standard-info-text) text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg) disabled:opacity-50 disabled:cursor-not-allowed transition-colors font-medium"
              >
                {isOperating ? (
                  <span className="flex items-center gap-2">
                    <svg className="animate-spin h-4 w-4" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                    </svg>
                    {opMessage || 'Importing...'}
                  </span>
                ) : (
                  importMode === 'stage' ? 'Stage for upgrade' : importMode === 'upgrade' ? 'Import and upgrade' : 'Import Solution'
                )}
              </button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

// Sub-components

interface ActionCardProps {
  title: string
  description: string
  buttonLabel: string
  buttonColor: 'blue' | 'indigo' | 'red' | 'green' | 'purple'
  disabled: boolean
  onAction: () => void
  confirmLabel?: string
  confirmValue?: string
}

function ActionCard({ title, description, buttonLabel, buttonColor, disabled, onAction, confirmLabel, confirmValue }: ActionCardProps) {
  const [confirmInput, setConfirmInput] = useState('')
  const [showConfirm, setShowConfirm] = useState(false)

  const colorMap: Record<string, string> = {
    blue: 'border-(--portal-standard-info-text) text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg)',
    indigo: 'border-portal-accent-indigo-border text-portal-accent-indigo-fg hover:bg-black/5 dark:hover:bg-white/10',
    red: 'border-(--portal-standard-danger-text) text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg)',
    green: 'border-(--portal-standard-success-text) text-(--portal-standard-success-text) hover:bg-(--portal-standard-success-bg)',
    purple: 'border-portal-accent-purple-border text-portal-accent-purple-fg hover:bg-black/5 dark:hover:bg-white/10',
  }

  function handleClick() {
    if (confirmValue && !showConfirm) {
      setShowConfirm(true)
      return
    }
    if (confirmValue && confirmInput !== confirmValue) return
    setShowConfirm(false)
    setConfirmInput('')
    onAction()
  }

  return (
    <div className="rounded-lg border border-(--portal-standard-border) p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="flex-1 min-w-0">
          <div className="font-medium text-sm text-(--portal-standard-text)">{title}</div>
          <p className="text-xs text-(--portal-standard-muted) mt-0.5">{description}</p>
          {showConfirm && confirmLabel && (
            <div className="mt-3 space-y-2">
              <p className="text-xs text-(--portal-standard-danger-text)">{confirmLabel}</p>
              <input
                type="text"
                aria-label={confirmLabel}
                value={confirmInput}
                onChange={(e) => setConfirmInput(e.target.value)}
                className="w-full px-2.5 py-1.5 text-sm border border-(--portal-standard-danger-text)/30 rounded bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text) focus:ring-red-500"
                placeholder={confirmValue}
                autoFocus
              />
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={handleClick}
          disabled={disabled || (showConfirm && confirmInput !== confirmValue)}
          className={`shrink-0 px-3 py-1.5 text-xs rounded border disabled:opacity-50 disabled:cursor-not-allowed transition-colors ${colorMap[buttonColor]}`}
        >
          {showConfirm ? 'Confirm' : buttonLabel}
        </button>
      </div>
      {showConfirm && (
        <button
          type="button"
          className="mt-2 text-xs text-(--portal-standard-muted) hover:text-(--portal-standard-text)"
          onClick={() => { setShowConfirm(false); setConfirmInput('') }}
        >
          Cancel
        </button>
      )}
    </div>
  )
}

interface CheckboxOptionProps {
  id: string
  label: string
  description: string
  checked: boolean
  onChange: (v: boolean) => void
  disabled: boolean
}

function CheckboxOption({ id, label, description, checked, onChange, disabled }: CheckboxOptionProps) {
  return (
    <label htmlFor={id} className="flex items-start gap-3 cursor-pointer">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        className="mt-0.5 rounded border-(--portal-standard-border) text-(--portal-standard-info-text) focus:ring-(--portal-standard-focus) disabled:opacity-50"
      />
      <div>
        <span className="text-sm text-(--portal-standard-text)">{label}</span>
        <p className="text-xs text-(--portal-standard-muted)">{description}</p>
      </div>
    </label>
  )
}
