'use client'
import UserNameWithPresence from '@/components/UserNameWithPresence'

import { useState, useCallback, useRef, useEffect } from 'react'
import { XMarkIcon, ArrowsRightLeftIcon, MagnifyingGlassIcon, UserIcon } from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

interface EntraUser {
  id: string
  displayName: string
  userPrincipalName: string
  mail?: string
}

// ── User Search Picker ────────────────────────────────────────────────────────

function UserPicker({
  value,
  onSelect,
  disabled,
}: {
  value: EntraUser | null
  onSelect: (user: EntraUser | null) => void
  disabled?: boolean
}) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<EntraUser[]>([])
  const [open, setOpen] = useState(false)
  const [searching, setSearching] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  // Close dropdown on outside click
  useEffect(() => {
    function onPointerDown(e: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [])

  const search = useCallback((q: string) => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    if (q.trim().length < 2) {
      setResults([])
      setOpen(false)
      return
    }
    debounceRef.current = setTimeout(async () => {
      setSearching(true)
      try {
        const res = await fetch(
          `/api/graph/users?search=${encodeURIComponent(q)}&$select=id,displayName,userPrincipalName,mail&$top=10`
        )
        if (res.ok) {
          const data = await res.json() as { value?: EntraUser[] }
          setResults(data.value ?? [])
          setOpen(true)
        }
      } finally {
        setSearching(false)
      }
    }, 300)
  }, [])

  function handleInput(e: React.ChangeEvent<HTMLInputElement>) {
    const q = e.target.value
    setQuery(q)
    onSelect(null) // clear selection when typing
    if (!q.trim()) {
      setResults([])
      setOpen(false)
    } else {
      search(q)
    }
  }

  function handleSelect(user: EntraUser) {
    setQuery(user.displayName)
    onSelect(user)
    setResults([])
    setOpen(false)
  }

  function handleClear() {
    setQuery('')
    onSelect(null)
    setResults([])
    setOpen(false)
  }

  return (
    <div ref={containerRef} className="relative">
      {/* Selected user pill */}
      {value && (
        <div className="mb-2 flex items-center gap-2 px-3 py-2 rounded-lg bg-(--portal-standard-info-bg) border border-(--portal-standard-info-text)/30 text-sm">
          <UserIcon className="w-4 h-4 text-(--portal-standard-info-text) shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="font-medium text-(--portal-standard-text) dark:text-white truncate">{value.displayName}</p>
            <p className="text-xs text-(--portal-standard-muted) truncate">{value.mail ?? value.userPrincipalName}</p>
            <p className="text-xs font-mono text-(--portal-standard-muted) truncate">{value.id}</p>
          </div>
          {!disabled && (
            <button
              type="button"
              onClick={handleClear}
              className="shrink-0 p-0.5 rounded text-(--portal-standard-muted) hover:text-(--portal-standard-muted)"
              aria-label="Clear selection"
            >
              <XMarkIcon className="w-4 h-4" />
            </button>
          )}
        </div>
      )}

      {/* Search input */}
      {!value && (
        <div className="relative">
          <UserIcon className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-(--portal-standard-muted) pointer-events-none" />
          <input
            aria-label="Search by name or email"
            type="text"
            value={query}
            onChange={handleInput}
            onFocus={() => { if (results.length > 0) setOpen(true) }}
            placeholder="Search by name or email…"
            autoComplete="off"
            disabled={disabled}
            className="w-full pl-9 pr-8 py-2 rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white text-sm placeholder:text-(--portal-standard-muted) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) disabled:opacity-50"
          />
          {searching && (
            <MagnifyingGlassIcon className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-(--portal-standard-muted) animate-pulse" />
          )}
          {!searching && query && (
            <button
              type="button"
              onClick={handleClear}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-(--portal-standard-muted) hover:text-(--portal-standard-muted)"
              aria-label="Clear"
            >
              <XMarkIcon className="w-4 h-4" />
            </button>
          )}
        </div>
      )}

      {/* Dropdown results */}
      {open && results.length > 0 && (
        <ul className="absolute z-50 mt-1 w-full bg-(--portal-standard-panel) border border-(--portal-standard-border) rounded-lg shadow-lg max-h-52 overflow-y-auto">
          {results.map((user) => (
            <li key={user.id}>
              <button
                type="button"
                onPointerDown={(e) => { e.preventDefault(); handleSelect(user) }}
                className="w-full text-left px-3 py-2.5 hover:bg-(--portal-standard-info-bg) transition-colors"
              >
                <UserNameWithPresence userId={user.id}>
                  <p className="text-sm font-medium text-(--portal-standard-text) dark:text-white">{user.displayName}</p>
                </UserNameWithPresence>
                <p className="text-xs text-(--portal-standard-muted)">{user.mail ?? user.userPrincipalName}</p>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

interface ReassignOwnerModalProps {
  isOpen: boolean
  agentName: string
  botId: string
  environmentId: string
  onClose: () => void
  onSuccess: () => void
}

export default function ReassignOwnerModal({
  isOpen,
  agentName,
  botId,
  environmentId,
  onClose,
  onSuccess,
}: ReassignOwnerModalProps) {
  const [selectedUser, setSelectedUser] = useState<EntraUser | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!selectedUser) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/power-platform/copilot-studio/reassign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          environmentId,
          botId,
          newOwnerAadUserId: selectedUser.id,
        }),
      })
      if (!res.ok) {
        const data = await res.json() as { error?: string }
        throw new Error(data.error ?? `HTTP ${res.status}`)
      }
      setSuccess(true)
      setTimeout(() => {
        setSuccess(false)
        setSelectedUser(null)
        onSuccess()
        onClose()
      }, 1500)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reassignment failed')
    } finally {
      setLoading(false)
    }
  }

  function handleClose() {
    if (loading) return
    setSelectedUser(null)
    setError(null)
    setSuccess(false)
    onClose()
  }

  if (!isOpen) return null

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) handleClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="portal-card border rounded-2xl shadow-xl w-full max-w-md"
        onEscapeKeyDown={(event) => { if (loading) event.preventDefault() }}
        onInteractOutside={(event) => { if (loading) event.preventDefault() }}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-(--portal-standard-border)">
          <div className="flex items-center gap-2">
            <ArrowsRightLeftIcon className="w-5 h-5 text-(--portal-standard-info-text)" />
            <DialogTitle className="text-base font-semibold text-(--portal-standard-text) dark:text-white">Reassign agent owner</DialogTitle>
          </div>
          <button
            onClick={handleClose}
            disabled={loading}
            className="p-1 rounded-lg hover:bg-(--portal-standard-border)/30 transition text-(--portal-standard-muted) hover:text-(--portal-standard-muted) disabled:opacity-50"
            aria-label="Close"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={(e) => { void handleSubmit(e) }} className="p-5 flex flex-col gap-4">
          <DialogDescription className="text-sm text-(--portal-standard-muted)">
            Transfer ownership of <span className="font-semibold text-(--portal-standard-text) dark:text-white">{agentName}</span> to a new Microsoft Entra user.
          </DialogDescription>

          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-medium text-(--portal-standard-text)">
              New Owner
            </label>
            <UserPicker
              value={selectedUser}
              onSelect={(u) => { setSelectedUser(u); setError(null) }}
              disabled={loading || success}
            />
          </div>

          {error && (
            <div className="rounded-lg bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 px-3 py-2 text-sm text-(--portal-standard-danger-text)">
              {error}
            </div>
          )}

          {success && (
            <div className="rounded-lg bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 px-3 py-2 text-sm text-(--portal-standard-success-text)">
              Agent owner reassigned successfully.
            </div>
          )}

          {/* Footer buttons */}
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={handleClose}
              disabled={loading}
              className="portal-btn portal-btn-secondary disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!selectedUser || loading || success}
              className="portal-btn portal-btn-primary disabled:opacity-40 flex items-center gap-1.5"
            >
              {loading ? (
                <>
                  <span className="inline-block w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                  Reassigning…
                </>
              ) : (
                'Reassign Owner'
              )}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
