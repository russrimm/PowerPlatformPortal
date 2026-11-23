'use client'

import { useEffect, useState } from 'react'
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import { getCsrfCookieCandidates } from '@/lib/authCookies'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'

interface DeleteFlowModalProps {
  isOpen: boolean
  onClose: () => void
  environmentId: string
  /** The flow GUID (workflow id / resource name) */
  flowId: string
  /** Display name shown in the confirmation prompt */
  flowName?: string
  /** Called after a successful delete so the caller can refresh its list */
  onDeleted?: () => void
}

function getCsrfToken(): string | null {
  if (typeof document === 'undefined') return null
  for (const name of getCsrfCookieCandidates()) {
    const cookie = document.cookie.split('; ').find((e) => e.startsWith(`${name}=`))
    if (cookie) {
      const value = decodeURIComponent(cookie.split('=')[1] ?? '')
      const token = value.split('|')[0] || null
      if (token) return token
    }
  }
  return null
}

export default function DeleteFlowModal({
  isOpen,
  onClose,
  environmentId,
  flowId,
  flowName,
  onDeleted,
}: DeleteFlowModalProps) {
  const [confirmText, setConfirmText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen) {
      setConfirmText('')
      setError(null)
      setSubmitting(false)
    }
  }, [isOpen])

  const handleDelete = async () => {
    if (submitting) return
    setError(null)
    setSubmitting(true)
    try {
      const csrf = getCsrfToken()
      const res = await fetch('/api/power-platform/flows/delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(csrf ? { 'x-csrf-token': csrf } : {}),
        },
        body: JSON.stringify({ environmentId, flowId, flowName }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error || `Failed to delete flow (${res.status})`)
        return
      }
      onDeleted?.()
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Delete failed')
    } finally {
      setSubmitting(false)
    }
  }

  const canDelete = confirmText.trim().toUpperCase() === 'DELETE' && !submitting

  return (
    <AlertDialog open={isOpen} onOpenChange={(open) => { if (!open && !submitting) onClose() }}>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-3">
            <ExclamationTriangleIcon className="h-6 w-6 text-(--portal-standard-danger-text) flex-shrink-0" aria-hidden="true" />
            Delete flow
          </AlertDialogTitle>
          <AlertDialogDescription>
            This permanently deletes{' '}
            <span className="font-semibold text-(--portal-standard-text)">
              {flowName || flowId}
            </span>{' '}
            and its run history. This action cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="px-6 pt-4 space-y-4">
          <p className="text-xs text-(--portal-standard-muted) font-mono break-all">{flowId}</p>
          <div>
            <label
              htmlFor="delete-flow-confirm"
              className="block text-sm font-medium text-(--portal-standard-text) mb-1"
            >
              Type <span className="font-mono font-semibold">DELETE</span> to confirm
            </label>
            <input
              id="delete-flow-confirm"
              type="text"
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
              disabled={submitting}
              autoComplete="off"
              className="w-full px-3 py-2 border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-danger-text)"
            />
          </div>
          {error && (
            <div role="alert" className="p-3 rounded-md border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) text-sm text-(--portal-standard-danger-text)">
              {error}
            </div>
          )}
        </div>

        <AlertDialogFooter>
          <AlertDialogAction
            className="portal-btn portal-btn-danger"
            disabled={!canDelete}
            onClick={(event) => {
              // Keep the dialog open until the deletion settles.
              event.preventDefault()
              void handleDelete()
            }}
          >
            {submitting ? 'Deleting…' : 'Delete flow'}
          </AlertDialogAction>
          <AlertDialogCancel disabled={submitting}>Cancel</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
