'use client'

import { useState } from 'react'
import { CheckCircleIcon, ExclamationTriangleIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

interface DeleteEnvironmentModalProps {
  isOpen: boolean
  onClose: () => void
  onDeleted: () => void
  environmentId: string | null
  environmentName: string | null
}

export default function DeleteEnvironmentModal({
  isOpen,
  onClose,
  onDeleted,
  environmentId,
  environmentName,
}: DeleteEnvironmentModalProps) {
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState('')
  const [submitted, setSubmitted] = useState(false)

  if (!isOpen || !environmentId) return null

  const displayLabel = environmentName || environmentId
  const confirmMatch = 'delete'
  const canSubmit = confirmed.toLowerCase() === confirmMatch && !deleting

  function handleClose() {
    if (deleting) return
    setError(null)
    setConfirmed('')
    setSubmitted(false)
    onClose()
  }

  async function handleDelete() {
    if (!canSubmit) return
    setDeleting(true)
    setError(null)
    try {
      const res = await fetch(`/api/power-platform/environments?id=${encodeURIComponent(environmentId!)}`, {
        method: 'DELETE',
      })

      if (res.status === 204 || res.status === 202) {
        setSubmitted(true)
        onDeleted()
        return
      }

      const data = await res.json().catch(() => ({}))
      const msg = data?.details
        ? (() => {
            try { return JSON.parse(data.details)?.error?.message || data.error }
            catch { return data.error }
          })()
        : data?.error || `Unexpected response (${res.status})`
      setError(msg)
    } catch (e: any) {
      setError(e?.message || 'An unexpected error occurred.')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <Dialog open={isOpen && !!environmentId} onOpenChange={(open) => { if (!open) handleClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="bg-(--portal-standard-panel) rounded-xl shadow-2xl w-full max-w-md border border-(--portal-standard-border)"
        onEscapeKeyDown={(event) => { if (deleting) event.preventDefault() }}
        onInteractOutside={(event) => { if (deleting) event.preventDefault() }}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-(--portal-standard-border)">
          <div className="flex items-center gap-2">
            <ExclamationTriangleIcon className="h-5 w-5 text-(--portal-standard-danger-text)" />
            <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">Delete Environment</DialogTitle>
          </div>
          <button
            onClick={handleClose}
            disabled={deleting}
            className="text-(--portal-standard-muted) hover:text-(--portal-standard-muted) disabled:opacity-50"
            aria-label="Close"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        {submitted ? (
          <div className="px-6 py-5 space-y-4">
            <div className="rounded-lg bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 p-4 flex gap-3">
              <CheckCircleIcon className="h-5 w-5 text-(--portal-standard-success-text) flex-shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-(--portal-standard-success-text)">
                  Deletion in progress
                </p>
                <DialogDescription className="text-sm text-(--portal-standard-success-text)">
                  Environment <span className="font-semibold">{displayLabel}</span> is being deleted. This runs asynchronously in Power Platform and may take several minutes to complete. The environment list will refresh automatically.
                </DialogDescription>
              </div>
            </div>
          </div>
        ) : (
          <div className="px-6 py-5 space-y-4">
            <div className="rounded-lg bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 p-4">
              <p className="text-sm text-(--portal-standard-danger-text) font-medium mb-1">This action is permanent and cannot be undone.</p>
              <DialogDescription className="text-sm text-(--portal-standard-danger-text)">
                Deleting <span className="font-semibold">{displayLabel}</span> will permanently remove all apps, flows, data, and connections in this environment.
              </DialogDescription>
            </div>

            <div>
              <label htmlFor="delete-environment-confirm" className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Type <span className="font-mono font-semibold text-(--portal-standard-text)">delete</span> to confirm
              </label>
              <input
                id="delete-environment-confirm"
                type="text"
                value={confirmed}
                onChange={e => setConfirmed(e.target.value)}
                disabled={deleting}
                placeholder="delete"
                autoComplete="off"
                className="w-full px-3 py-2 rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) text-sm focus:outline-none focus:ring-2 focus:ring-red-500 disabled:opacity-50"
              />
            </div>

            {error && (
              <p className="text-sm text-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-md px-3 py-2">
                {error}
              </p>
            )}
          </div>
        )}

        {/* Footer */}
        <div className="flex justify-end gap-3 px-6 py-4 border-t border-(--portal-standard-border)">
          {submitted ? (
            <button
              onClick={handleClose}
              className="portal-btn portal-btn-primary"
            >
              Close
            </button>
          ) : (
            <>
              <button
                onClick={handleClose}
                disabled={deleting}
                className="portal-btn portal-btn-secondary disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={handleDelete}
                disabled={!canSubmit}
                className="portal-btn portal-btn-danger disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
              >
                {deleting ? (
                  <>
                    <svg className="animate-spin h-4 w-4" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                    </svg>
                    Deleting…
                  </>
                ) : (
                  'Delete Environment'
                )}
              </button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
