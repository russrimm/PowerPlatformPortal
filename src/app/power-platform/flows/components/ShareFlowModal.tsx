'use client'
import UserNameWithPresence from '@/components/UserNameWithPresence'

import { useEffect, useState } from 'react'
import { XMarkIcon, TrashIcon } from '@heroicons/react/24/outline'
import DirectoryUserSearchResults from '@/components/DirectoryUserSearchResults'
import { useDirectoryUserSearch } from '@/hooks/useDirectoryUserSearch'
import { getCsrfCookieCandidates } from '@/lib/authCookies'
import type { DirectoryUser } from '@/lib/directoryUserSearch'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'

interface SelectedPrincipal {
  id: string
  displayName: string
  email: string
  type: 'User'
}

interface ShareFlowModalProps {
  isOpen: boolean
  onClose: () => void
  environmentId: string
  /** The flow GUID (resource id / workflow id) used in the share URL */
  flowId: string
  /** Display name for the header */
  flowName?: string
}

function getCsrfToken(): string | null {
  if (typeof document === 'undefined') return null
  const cookieNames = getCsrfCookieCandidates()
  for (const name of cookieNames) {
    const cookie = document.cookie.split('; ').find((e) => e.startsWith(`${name}=`))
    if (cookie) {
      const value = decodeURIComponent(cookie.split('=')[1] ?? '')
      const token = value.split('|')[0] || null
      if (token) return token
    }
  }
  return null
}

export default function ShareFlowModal({
  isOpen,
  onClose,
  environmentId,
  flowId,
  flowName,
}: ShareFlowModalProps) {
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<SelectedPrincipal[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const userSearch = useDirectoryUserSearch(search, isOpen)

  useEffect(() => {
    if (!isOpen) {
      setSearch('')
      setSelected([])
      setError(null)
      setSuccess(null)
      setSubmitting(false)
    }
  }, [isOpen])

  const addUser = (u: DirectoryUser) => {
    if (!u.id) return
    if (selected.some((s) => s.id === u.id)) return
    setSelected((prev) => [
      ...prev,
      {
        id: u.id,
        displayName: u.displayName || u.userPrincipalName || u.mail || u.id,
        email: u.mail || u.userPrincipalName || '',
        type: 'User',
      },
    ])
    setSearch('')
  }

  const removeSelected = (id: string) => {
    setSelected((prev) => prev.filter((p) => p.id !== id))
  }

  const handleShare = async () => {
    if (selected.length === 0) {
      setError('Add at least one user to share with.')
      return
    }
    setError(null)
    setSuccess(null)
    setSubmitting(true)
    try {
      const csrf = getCsrfToken()
      const res = await fetch('/api/power-platform/flows/share', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(csrf ? { 'x-csrf-token': csrf } : {}),
        },
        body: JSON.stringify({
          environmentId,
          flowId,
          add: selected.map((s) => ({
            id: s.id,
            displayName: s.displayName,
            email: s.email,
            type: s.type,
          })),
        }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error || `Failed to share flow (${res.status})`)
        return
      }
      setSuccess(`Shared with ${selected.length} co-owner${selected.length === 1 ? '' : 's'}.`)
      setSelected([])
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Share failed')
    } finally {
      setSubmitting(false)
    }
  }

  if (!isOpen) return null

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !submitting) onClose() }}>
      <DialogContent
        size="full"
        showClose={false}
        unstyled
        className="bg-(--portal-standard-panel) rounded-lg shadow-xl flex flex-col"
        onEscapeKeyDown={(event) => { if (submitting) event.preventDefault() }}
        onInteractOutside={(event) => { if (submitting) event.preventDefault() }}
      >
        {/* Header */}
        <div className="flex items-start justify-between px-6 py-4 border-b border-(--portal-standard-border)">
          <div className="pr-4">
            <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">
              Share flow
            </DialogTitle>
            {flowName && (
              <p className="text-sm text-(--portal-standard-muted) mt-0.5 truncate">
                {flowName}
              </p>
            )}
            <DialogDescription className="text-xs text-(--portal-standard-muted) mt-1">
              Added users become co-owners and can edit, run, and manage the flow.
            </DialogDescription>
          </div>
          <button
            onClick={onClose}
            disabled={submitting}
            className="text-(--portal-standard-muted) hover:text-(--portal-standard-muted) shrink-0"
            aria-label="Close share flow dialog"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto flex-1 p-6 space-y-4">
          {/* User search */}
          <div>
            <label htmlFor="share-flow-user-search" className="block text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted) mb-1.5">
              Add co-owner
            </label>
            <div className="relative">
              <input
                id="share-flow-user-search"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by name or email…"
                className="w-full px-3 py-2 text-sm border border-(--portal-standard-border) rounded-md bg-(--portal-standard-panel) text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
              />
              <DirectoryUserSearchResults state={userSearch.state} onSelect={addUser} onRetry={userSearch.retry} />
            </div>
          </div>

          {/* Selected list */}
          {selected.length > 0 && (
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted) mb-1.5">
                To add ({selected.length})
              </p>
              <ul className="space-y-1.5">
                {selected.map((p) => (
                  <li
                    key={p.id}
                    className="flex items-center gap-2 px-3 py-2 rounded-md bg-(--portal-standard-surface) border border-(--portal-standard-border)"
                  >
                    <div className="flex-1 min-w-0">
                      <UserNameWithPresence userId={p.id}>
                        <div className="text-sm text-(--portal-standard-text) truncate">
                          {p.displayName}
                        </div>
                      </UserNameWithPresence>
                      {p.email && (
                        <div className="text-xs text-(--portal-standard-muted) truncate">
                          {p.email}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => removeSelected(p.id)}
                      className="text-(--portal-standard-muted) hover:text-(--portal-standard-danger-text)"
                      aria-label={`Remove ${p.displayName}`}
                    >
                      <TrashIcon className="w-4 h-4" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {error && (
            <div className="px-3 py-2 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 text-(--portal-standard-danger-text) text-sm rounded">
              {error}
            </div>
          )}
          {success && (
            <div className="px-3 py-2 bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 text-(--portal-standard-success-text) text-sm rounded">
              {success}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t border-(--portal-standard-border) px-6 py-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 text-sm font-medium text-(--portal-standard-text) bg-(--portal-standard-surface) hover:bg-(--portal-standard-border)/30 rounded-md transition-colors disabled:opacity-60"
          >
            Close
          </button>
          <button
            type="button"
            onClick={handleShare}
            disabled={submitting || selected.length === 0}
            className="px-4 py-2 text-sm font-medium text-white bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) rounded-md transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {submitting ? 'Sharing…' : 'Share'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
