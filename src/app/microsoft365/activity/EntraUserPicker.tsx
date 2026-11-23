'use client'

import { useEffect, useId, useMemo, useRef, useState, type AriaAttributes, type KeyboardEvent } from 'react'
import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { useApiData } from '@/lib/apiClient'
import UserNameWithPresence from '@/components/UserNameWithPresence'

export interface EntraUser {
  id: string
  displayName?: string | null
  userPrincipalName?: string | null
  mail?: string | null
  jobTitle?: string | null
  department?: string | null
}

interface EntraUserPickerProps {
  id?: string
  'aria-describedby'?: string
  'aria-invalid'?: AriaAttributes['aria-invalid']
  value: EntraUser | null
  onChange: (user: EntraUser | null) => void
  label?: string
  placeholder?: string
  className?: string
}

const MIN_QUERY_LENGTH = 3
const RESULT_LIMIT = 8

/**
 * Type-ahead picker that searches Microsoft Entra ID via `/api/graph/users`.
 *
 * That route runs a delegated Graph query (`startswith` on displayName and
 * userPrincipalName) and is the same endpoint the Users people picker uses,
 * so behavior and permissions stay consistent across the portal. Tokens never
 * reach the browser — the route handler owns the Graph call.
 */
export default function EntraUserPicker({
  id,
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
  value,
  onChange,
  label = 'User',
  placeholder = 'Start typing a name or UPN (3+ characters)…',
  className = '',
}: EntraUserPickerProps) {
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const generatedInputId = useId()
  const inputId = id ?? generatedInputId
  const listboxId = useId()

  // Debounce keystrokes so we don't issue a Graph search per character.
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 300)
    return () => clearTimeout(t)
  }, [query])

  const searchUrl =
    debounced.length >= MIN_QUERY_LENGTH
      ? `/api/graph/users?search=${encodeURIComponent(debounced)}&$top=${RESULT_LIMIT}&$select=id,displayName,userPrincipalName,mail,jobTitle,department`
      : null

  const { data, error, isLoading } = useApiData<{ value?: EntraUser[] }>(searchUrl, {
    dedupingInterval: 30000,
    keepPreviousData: false,
  })

  const results = useMemo(() => (data?.value ?? []).slice(0, RESULT_LIMIT), [data])
  // Results belong to the debounced query; while newer text is pending or loading they
  // are stale and must not be selectable from the keyboard.
  const resultsCurrent = query.trim() === debounced && !isLoading && !error
  const selectable = resultsCurrent ? results : []

  useEffect(() => setHighlight(0), [results])

  // Close the dropdown on outside click.
  useEffect(() => {
    if (!open) return
    function onPointerDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [open])

  function select(user: EntraUser) {
    onChange(user)
    setQuery('')
    setDebounced('')
    setOpen(false)
  }

  function clear() {
    onChange(null)
    setQuery('')
    setDebounced('')
    setOpen(false)
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      setOpen(false)
      return
    }
    if (!selectable.length) {
      // Typed text is not a selection; keep Enter from submitting the parent form
      // or selecting a stale match while the search is debounced, loading, or empty.
      if (e.key === 'Enter' && query.trim()) e.preventDefault()
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      setHighlight((h) => (h + 1) % selectable.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setOpen(true)
      setHighlight((h) => (h - 1 + selectable.length) % selectable.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      select(selectable[Math.min(highlight, selectable.length - 1)])
    }
  }

  const showDropdown = open && debounced.length >= MIN_QUERY_LENGTH

  return (
    <div className={`flex flex-col gap-1 ${className}`} ref={containerRef}>
      {value ? (
        <span className="text-xs text-[color:var(--portal-standard-muted)] font-medium">{label}</span>
      ) : (
        <label htmlFor={inputId} className="text-xs text-[color:var(--portal-standard-muted)] font-medium">
          {label}
        </label>
      )}

      {value ? (
        <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm bg-white dark:bg-[color:var(--portal-standard-panel)] border border-[color:var(--portal-standard-info-fg)]/60">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[color:var(--portal-standard-action)] text-[10px] font-semibold text-white">
            {initials(value)}
          </span>
          <span className="flex min-w-0 flex-col leading-tight">
            <UserNameWithPresence inline userId={value.id}>
              <span className="block truncate text-xs font-medium text-[color:var(--portal-standard-text)]">
                {value.displayName || value.userPrincipalName}
              </span>
            </UserNameWithPresence>
            <span className="truncate text-[11px] text-[color:var(--portal-standard-muted)]">{value.userPrincipalName ?? value.mail}</span>
          </span>
          <button
            id={inputId}
            aria-describedby={describedBy}
            type="button"
            onClick={clear}
            className="ml-1 rounded p-0.5 text-[color:var(--portal-standard-muted)] hover:bg-[color:var(--portal-standard-surface)] hover:text-[color:var(--portal-standard-muted)] dark:hover:bg-[color:var(--portal-standard-border)]"
            title="Clear selected user"
            aria-label={id ? `${label}: Clear selected user` : 'Clear selected user'}
          >
            <XMarkIcon className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <div className="relative">
          <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[color:var(--portal-standard-muted)]" />
          <input
            type="text"
            id={inputId}
            aria-describedby={describedBy}
            aria-invalid={invalid}
            role="combobox"
            aria-expanded={showDropdown}
            aria-controls={listboxId}
            aria-autocomplete="list"
            value={query}
            placeholder={placeholder}
            onChange={(e) => {
              setQuery(e.target.value)
              setOpen(true)
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={onKeyDown}
            className="w-full rounded-lg border border-[color:var(--portal-standard-border)] bg-white py-1.5 pl-9 pr-3 text-sm text-[color:var(--portal-standard-muted)] focus:outline-none focus:ring-2 focus:ring-[color:var(--portal-standard-focus)] dark:bg-[color:var(--portal-standard-panel)] dark:text-[color:var(--portal-standard-text)]"
          />

          {showDropdown && (
            <ul
              id={listboxId}
              role="listbox"
              className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border border-[color:var(--portal-standard-border)] bg-white py-1 shadow-lg dark:bg-[color:var(--portal-standard-panel)]"
            >
              {isLoading && <li className="px-3 py-2 text-xs text-[color:var(--portal-standard-muted)]">Searching Entra ID…</li>}
              {!isLoading && error && (
                <li className="px-3 py-2 text-xs text-[color:var(--portal-standard-danger-fg)]">
                  {String((error as Error)?.message ?? 'Search failed')}
                </li>
              )}
              {!isLoading && !error && results.length === 0 && (
                <li className="px-3 py-2 text-xs text-[color:var(--portal-standard-muted)]">No users match “{debounced}”.</li>
              )}
              {!isLoading &&
                !error &&
                results.map((u, i) => (
                  <li key={u.id} role="option" aria-selected={i === highlight}>
                    <button
                      type="button"
                      onMouseEnter={() => setHighlight(i)}
                      onClick={() => select(u)}
                      className={`flex w-full items-center gap-2 px-3 py-2 text-left ${
                        i === highlight ? 'bg-[color:var(--portal-standard-surface)] dark:bg-[color:var(--portal-standard-border)]/60' : ''
                      }`}
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[color:var(--portal-standard-surface)] text-[10px] font-semibold text-[color:var(--portal-standard-muted)] dark:bg-[color:var(--portal-standard-border)] dark:text-[color:var(--portal-standard-text)]">
                        {initials(u)}
                      </span>
                      <span className="flex min-w-0 flex-col leading-tight">
                        <UserNameWithPresence inline userId={u.id}>
                          <span className="block truncate text-xs font-medium text-[color:var(--portal-standard-text)]">
                            {u.displayName || u.userPrincipalName}
                          </span>
                        </UserNameWithPresence>
                        <span className="truncate text-[11px] text-[color:var(--portal-standard-muted)]">
                          {u.userPrincipalName ?? u.mail}
                          {u.jobTitle ? ` · ${u.jobTitle}` : ''}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

function initials(user: EntraUser): string {
  const source = user.displayName || user.userPrincipalName || user.mail || '?'
  const parts = source.split(/[\s.@_-]+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}
