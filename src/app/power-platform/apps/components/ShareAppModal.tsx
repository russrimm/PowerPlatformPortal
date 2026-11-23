'use client'
import UserNameWithPresence from '@/components/UserNameWithPresence'

import { useEffect, useState } from 'react'
import { XMarkIcon, TrashIcon } from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import DirectoryUserSearchResults from '@/components/DirectoryUserSearchResults'
import { useDirectoryUserSearch } from '@/hooks/useDirectoryUserSearch'
import { getCsrfCookieCandidates } from '@/lib/authCookies'
import type { DirectoryUser } from '@/lib/directoryUserSearch'

type RoleName = 'CanView' | 'CanEdit' | 'CanShare'

interface SelectedPrincipal {
  id: string
  displayName: string
  email: string
  type: 'User'
  roleName: RoleName
}

interface ShareAppModalProps {
  isOpen: boolean
  onClose: () => void
  environmentId: string
  /** The app GUID (canvas app name) used in the share URL */
  appName: string
  /** Display name for the header */
  appDisplayName?: string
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

export default function ShareAppModal({
  isOpen,
  onClose,
  environmentId,
  appName,
  appDisplayName,
}: ShareAppModalProps) {
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<SelectedPrincipal[]>([])
  const [defaultRole, setDefaultRole] = useState<RoleName>('CanView')
  const [notify, setNotify] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const userSearch = useDirectoryUserSearch(search, isOpen)

  useEffect(() => {
    if (!isOpen) {
      setSearch('')
      setSelected([])
      setDefaultRole('CanView')
      setNotify(false)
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
        roleName: defaultRole,
      },
    ])
    setSearch('')
  }

  const updateRole = (id: string, roleName: RoleName) => {
    setSelected((prev) => prev.map((p) => (p.id === id ? { ...p, roleName } : p)))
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
      const res = await fetch('/api/power-platform/apps/share', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(csrf ? { 'x-csrf-token': csrf } : {}),
        },
        body: JSON.stringify({
          environmentId,
          appName,
          notify,
          add: selected.map((s) => ({
            id: s.id,
            email: s.email,
            type: s.type,
            roleName: s.roleName,
          })),
        }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error || `Failed to share app (${res.status})`)
        return
      }
      setSuccess(`Shared with ${selected.length} user${selected.length === 1 ? '' : 's'}.`)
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
        unstyled
        showClose={false}
        className="bg-(--portal-standard-panel) rounded-lg shadow-xl flex flex-col"
        onEscapeKeyDown={(event) => { if (submitting) event.preventDefault() }}
        onInteractOutside={(event) => { if (submitting) event.preventDefault() }}
    >
        {/* Header */}
        <div className="flex items-start justify-between px-6 py-4 border-b border-(--portal-standard-border)">
          <div className="pr-4">
            <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">
              Share app
            </DialogTitle>
            {appDisplayName && (
              <p className="text-sm text-(--portal-standard-muted) mt-0.5 truncate">
                {appDisplayName}
              </p>
            )}
            <DialogDescription className="text-xs text-(--portal-standard-muted) mt-1">
              Grant Microsoft Entra users access to this canvas app.
            </DialogDescription>
          </div>
          <button
            onClick={onClose}
            disabled={submitting}
            className="text-(--portal-standard-muted) hover:text-(--portal-standard-muted) shrink-0"
            aria-label="Close"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto flex-1 p-6 space-y-4">
          {/* Default role + notify */}
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <label htmlFor="defaultRole" className="text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted)">
                Default permission
              </label>
              <select
                id="defaultRole"
                value={defaultRole}
                onChange={(e) => setDefaultRole(e.target.value as RoleName)}
                className="px-2 py-1 text-sm border border-(--portal-standard-border) rounded bg-(--portal-standard-panel) text-(--portal-standard-text)"
              >
                <option value="CanView">Can view</option>
                <option value="CanEdit">Can edit</option>
                <option value="CanShare">Co-owner (can share)</option>
              </select>
            </div>
            <label className="flex items-center gap-1.5 text-sm text-(--portal-standard-text)">
              <input
                type="checkbox"
                checked={notify}
                onChange={(e) => setNotify(e.target.checked)}
                className="rounded"
              />
              Email notification
            </label>
          </div>

          {/* User search */}
          <div>
            <label htmlFor="share-app-user-search" className="block text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted) mb-1.5">
              Add user
            </label>
            <div className="relative">
              <input
                id="share-app-user-search"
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
                    <select
                      aria-label={`Role for ${p.displayName}`}
                      value={p.roleName}
                      onChange={(e) => updateRole(p.id, e.target.value as RoleName)}
                      className="px-2 py-1 text-xs border border-(--portal-standard-border) rounded bg-(--portal-standard-panel) text-(--portal-standard-text)"
                    >
                      <option value="CanView">Can view</option>
                      <option value="CanEdit">Can edit</option>
                      <option value="CanShare">Co-owner</option>
                    </select>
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
            className="portal-btn portal-btn-secondary disabled:opacity-60"
          >
            Close
          </button>
          <button
            type="button"
            onClick={handleShare}
            disabled={submitting || selected.length === 0}
            className="portal-btn portal-btn-primary disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {submitting ? 'Sharing…' : 'Share'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
