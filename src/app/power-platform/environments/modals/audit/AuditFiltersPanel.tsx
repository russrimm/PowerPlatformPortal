'use client'

import { useEffect, useId, useState } from 'react'
import { buildUserSearchParams, recentDaysRange } from '@/lib/dataverse/auditQuery'

export interface AuditFilterDraft {
  from: string
  to: string
  table: string
  userId: string
  userLabel: string
  categoryId: string
}

export const EMPTY_AUDIT_DRAFT: AuditFilterDraft = { from: '', to: '', table: '', userId: '', userLabel: '', categoryId: 'all' }

interface UserResult {
  systemuserid: string
  fullname?: string
  domainname?: string
}

interface Props {
  instanceUrl: string
  draft: AuditFilterDraft
  onChange: (next: AuditFilterDraft) => void
  onApply: () => void
  onReset: () => void
  busy: boolean
  error: string | null
  tableOptions: string[]
  categories: ReadonlyArray<{ id: string; label: string }>
}

const inputCls =
  'portal-input w-full text-sm rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-[color:var(--portal-standard-focus)]'
const labelCls = 'block text-xs font-medium portal-standard-muted mb-0.5'
const presetCls =
  'px-2 py-0.5 rounded-full text-xs border border-[color:var(--portal-standard-border)] bg-[color:var(--portal-standard-panel)] portal-standard-muted hover:border-[color:var(--portal-standard-accent)]'

export default function AuditFiltersPanel({ instanceUrl, draft, onChange, onApply, onReset, busy, error, tableOptions, categories }: Props) {
  const ids = useId()
  const [userTerm, setUserTerm] = useState('')
  const [userResults, setUserResults] = useState<UserResult[]>([])
  const [userSearching, setUserSearching] = useState(false)
  const [userSearchError, setUserSearchError] = useState<string | null>(null)

  // A reset or a new open clears the draft's user, so drop the stale search state with it.
  useEffect(() => {
    if (!draft.userId) {
      setUserTerm('')
      setUserResults([])
    }
  }, [draft.userId])

  useEffect(() => {
    const term = userTerm.trim()
    if (term.length < 2) {
      setUserResults([])
      setUserSearchError(null)
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setUserSearching(true)
      setUserSearchError(null)
      try {
        const res = await fetch(`/api/power-platform/dataverse/query?${buildUserSearchParams(instanceUrl, term)}`, {
          signal: controller.signal,
        })
        const json = await res.json()
        if (!res.ok) {
          setUserResults([])
          setUserSearchError(json.hint || json.error || `HTTP ${res.status}`)
        } else {
          setUserResults(Array.isArray(json?.value) ? json.value : [])
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          setUserResults([])
          setUserSearchError(e instanceof Error ? e.message : 'User search failed')
        }
      } finally {
        if (!controller.signal.aborted) setUserSearching(false)
      }
    }, 300)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [userTerm, instanceUrl])

  const set = (patch: Partial<AuditFilterDraft>) => onChange({ ...draft, ...patch })
  const preset = (days: number) => set(recentDaysRange(days))

  return (
    <form
      aria-label="Audit query filters"
      onSubmit={(e) => {
        e.preventDefault()
        onApply()
      }}
      className="space-y-2"
    >
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <div>
          <label htmlFor={`${ids}-from`} className={labelCls}>From</label>
          <input id={`${ids}-from`} type="date" value={draft.from} max={draft.to || undefined} onChange={(e) => set({ from: e.target.value })} className={inputCls} />
        </div>
        <div>
          <label htmlFor={`${ids}-to`} className={labelCls}>To</label>
          <input id={`${ids}-to`} type="date" value={draft.to} min={draft.from || undefined} onChange={(e) => set({ to: e.target.value })} className={inputCls} />
        </div>
        <div>
          <label htmlFor={`${ids}-table`} className={labelCls}>Table (logical name)</label>
          <input
            id={`${ids}-table`}
            type="text"
            list={`${ids}-tables`}
            value={draft.table}
            placeholder="account"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => set({ table: e.target.value })}
            className={inputCls}
          />
          <datalist id={`${ids}-tables`}>
            {tableOptions.map((t) => <option key={t} value={t} />)}
          </datalist>
        </div>
        <div>
          <label htmlFor={`${ids}-category`} className={labelCls}>Event type</label>
          <select id={`${ids}-category`} value={draft.categoryId} onChange={(e) => set({ categoryId: e.target.value })} className={inputCls}>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.id === 'all' ? 'All events' : c.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={`${ids}-user`} className={labelCls}>Changed by</label>
          {draft.userId ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[color:var(--portal-standard-warning-text)] bg-[color:var(--portal-standard-warning-bg)] px-2.5 py-1.5 text-sm">
              <span className="truncate text-[color:var(--portal-standard-text)]">{draft.userLabel || draft.userId}</span>
              <button
                type="button"
                onClick={() => set({ userId: '', userLabel: '' })}
                className="text-xs text-[color:var(--portal-standard-warning-text)] underline"
                aria-label={`Clear user filter ${draft.userLabel || ''}`.trim()}
              >
                Clear
              </button>
            </div>
          ) : (
            <input
              id={`${ids}-user`}
              type="search"
              value={userTerm}
              placeholder="Search users by name"
              autoComplete="off"
              onChange={(e) => setUserTerm(e.target.value)}
              className={inputCls}
            />
          )}
        </div>
      </div>

      {!draft.userId && userTerm.trim().length >= 2 && (
        <div role="status" aria-live="polite" className="rounded-lg border border-[color:var(--portal-standard-border)] bg-[color:var(--portal-standard-panel)] p-1.5 text-xs">
          {userSearching && <p className="px-1.5 py-1 portal-standard-muted">Searching users...</p>}
          {userSearchError && <p className="px-1.5 py-1 text-[color:var(--portal-standard-danger-text)]">{userSearchError}</p>}
          {!userSearching && !userSearchError && userResults.length === 0 && (
            <p className="px-1.5 py-1 portal-standard-muted">No matching users.</p>
          )}
          {userResults.length > 0 && (
            <ul className="flex flex-wrap gap-1.5">
              {userResults.map((u) => (
                <li key={u.systemuserid}>
                  <button
                    type="button"
                    onClick={() => {
                      set({ userId: u.systemuserid, userLabel: u.fullname || u.domainname || u.systemuserid })
                      setUserTerm('')
                      setUserResults([])
                    }}
                    className="px-2 py-1 rounded border border-[color:var(--portal-standard-border)] hover:border-[color:var(--portal-standard-accent)] text-[color:var(--portal-standard-text)]"
                  >
                    {u.fullname || u.domainname}
                    {u.domainname && u.fullname ? <span className="ml-1 portal-standard-muted">{u.domainname}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs portal-standard-muted">Quick range:</span>
        <button type="button" className={presetCls} onClick={() => preset(1)}>Today</button>
        <button type="button" className={presetCls} onClick={() => preset(7)}>Last 7 days</button>
        <button type="button" className={presetCls} onClick={() => preset(30)}>Last 30 days</button>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={onReset}
            disabled={busy}
            className="portal-btn portal-btn-secondary portal-btn-xs"
          >
            Reset
          </button>
          <button
            type="submit"
            disabled={busy}
            className="portal-btn portal-btn-primary portal-btn-xs"
          >
            {busy ? 'Querying...' : 'Apply filters'}
          </button>
        </div>
      </div>
      {error && <p role="alert" className="text-xs text-[color:var(--portal-standard-danger-text)]">{error}</p>}
    </form>
  )
}
