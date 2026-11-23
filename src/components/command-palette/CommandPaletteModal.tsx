'use client'

import { ChevronRightIcon, MagnifyingGlassIcon, SparklesIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { fetcher } from '@/lib/apiClient'
import { describeDataError } from '@/lib/dataStatus'
import { SearchAvailabilitySchema, SEARCH_SOURCE_LABELS, type SearchAvailability } from '@/lib/searchAvailability'
import { z } from 'zod'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'

type SearchItemType =
  | 'page'
  | 'command'
  | 'user'
  | 'group'
  | 'device'
  | 'alert'
  | 'role'
  | 'foundry'
  | 'license'
  | 'mailbox'
  | 'environment'

interface SearchItem {
  id: string
  type: SearchItemType
  title: string
  subtitle?: string
  href: string
  actionLabel?: string
  actionHref?: string
}

interface QuickAction {
  id: string
  label: string
  description: string
  href: string
}

interface SearchResponse {
  query: string
  results: SearchItem[]
  quickActions: QuickAction[]
  counts?: Record<string, number>
  availability?: SearchAvailability
}

const SearchResponseSchema = z.object({
  query: z.string(),
  results: z.array(z.object({
    id: z.string(), title: z.string(), href: z.string(),
    type: z.enum(['page', 'command', 'user', 'group', 'device', 'alert', 'role', 'foundry', 'license', 'mailbox', 'environment']),
    subtitle: z.string().optional(), actionLabel: z.string().optional(), actionHref: z.string().optional(),
  })),
  quickActions: z.array(z.object({ id: z.string(), label: z.string(), description: z.string(), href: z.string() })),
  availability: SearchAvailabilitySchema.optional(),
})

const TYPE_LABELS: Record<SearchItemType, string> = {
  command: 'Commands',
  page: 'Pages',
  user: 'User',
  group: 'Group',
  device: 'Device',
  alert: 'Alert',
  role: 'Role',
  foundry: 'Foundry',
  license: 'License',
  mailbox: 'Mailbox',
  environment: 'Environment',
}

export interface CommandPaletteModalProps {
  open: boolean
  onClose: () => void
  returnFocusTarget?: HTMLElement | null
}

export default function CommandPaletteModal({ open, onClose, returnFocusTarget }: CommandPaletteModalProps) {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [results, setResults] = useState<SearchItem[]>([])
  const [quickActions, setQuickActions] = useState<QuickAction[]>([])
  const [highlight, setHighlight] = useState(0)
  const [error, setError] = useState<unknown>(null)
  const [completedQuery, setCompletedQuery] = useState<string | null>(null)
  const [resultQuery, setResultQuery] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState(0)
  const [availability, setAvailability] = useState<SearchAvailability | null>(null)
  const [keyboardNavigation, setKeyboardNavigation] = useState(false)
  const keyboardHelpId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const activeResultRef = useRef<HTMLAnchorElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!open) {
      setQuery('')
      setHighlight(0)
      setKeyboardNavigation(false)
    }
  }, [open])

  useEffect(() => {
    if (!open) return

    const controller = new AbortController()
    setLoading(true)
    setError(null)
    const timeout = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: query })
        const response = await fetcher<SearchResponse>(`/api/search/global?${params.toString()}`, {
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        const parsed = SearchResponseSchema.safeParse(response)
        if (!parsed.success || parsed.data.query !== query.trim()) {
          throw new Error('Search returned no usable result collection')
        }
        const payload = parsed.data
        setAvailability(payload.availability ?? null)
        setResults(payload.results)
        setQuickActions(payload.quickActions)
        setResultQuery(query)
        setHighlight(0)
        setKeyboardNavigation(false)
      } catch (failure) {
        if (!controller.signal.aborted) {
          setError(failure)
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
          setCompletedQuery(query)
        }
      }
    }, 200)

    return () => {
      controller.abort()
      clearTimeout(timeout)
    }
  }, [query, open, retryKey])

  const hasQuery = query.trim().length >= 2
  const currentResults = resultQuery === query
  const currentError = completedQuery === query ? error : null
  const pending = loading || completedQuery !== query
  const failedSources = currentResults && availability
    ? Object.entries(availability.sources).filter(([, source]) => !source.available) : []
  const incomplete = currentResults && availability && !availability.complete

  const grouped = useMemo(() => {
    const map = new Map<SearchItemType, SearchItem[]>()
    if (!currentResults) return map
    for (const item of results) {
      const existing = map.get(item.type) || []
      existing.push(item)
      map.set(item.type, existing)
    }
    return map
  }, [results, currentResults])

  // Flat ordered list for keyboard navigation. Derived from `grouped` (the
  // rendered order) rather than `results`, so arrow-key order always matches
  // what is on screen even if the server changes result ordering.
  const navigable = useMemo<{ href: string; key: string; title: string }[]>(() => {
    if (hasQuery) {
      return Array.from(grouped.entries()).flatMap(([type, items]) =>
        items.map((item) => ({ href: item.href, key: `${type}-${item.id}`, title: item.title })),
      )
    }
    return currentResults ? quickActions.map((action) => ({ href: action.href, key: action.id, title: action.label })) : []
  }, [hasQuery, grouped, quickActions, currentResults])

  useEffect(() => {
    setHighlight((prev) => (navigable.length === 0 ? 0 : Math.min(prev, navigable.length - 1)))
  }, [navigable.length])

  useEffect(() => {
    if (!open || !keyboardNavigation) return
    // Scroll only the results, not the dialog or the page behind it.
    const list = listRef.current
    const active = activeResultRef.current
    if (!list || !active) return
    const bounds = list.getBoundingClientRect()
    const target = active.getBoundingClientRect()
    if (target.top < bounds.top) list.scrollTop += target.top - bounds.top
    else if (target.bottom > bounds.bottom) list.scrollTop += target.bottom - bounds.bottom
  }, [highlight, keyboardNavigation, navigable, open])

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setKeyboardNavigation(true)
      setHighlight((prev) => (navigable.length === 0 ? 0 : (prev + 1) % navigable.length))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setKeyboardNavigation(true)
      setHighlight((prev) =>
        navigable.length === 0 ? 0 : (prev - 1 + navigable.length) % navigable.length,
      )
    } else if (e.key === 'Enter') {
      const target = navigable[highlight]
      if (target) {
        e.preventDefault()
        onClose()
        if (/^https?:\/\//.test(target.href)) {
          window.location.assign(target.href)
        } else {
          router.push(target.href)
        }
      }
    }
  }

  if (!open) return null

  const highlightKey = navigable[highlight]?.key

  return (
    <Dialog open={open} onOpenChange={value => { if (!value) onClose() }}>
      <DialogContent
        size="lg"
        showClose={false}
        aria-describedby={undefined}
        onOpenAutoFocus={event => {
          event.preventDefault()
          returnFocusRef.current = returnFocusTarget
            ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
          inputRef.current?.focus()
          inputRef.current?.select()
        }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          const target = returnFocusRef.current
          if (target?.isConnected && target.getClientRects().length) target.focus()
          else document.getElementById('main-content')?.focus()
        }}
      >
          <div className="portal-header flex shrink-0 items-center justify-between gap-2 border-b p-3">
            <DialogTitle>Command palette</DialogTitle>
            <DialogClose className="portal-nav-link text-sm">Close search</DialogClose>
          </div>
          <div className="relative shrink-0 p-3">
            <MagnifyingGlassIcon className="portal-nav-muted pointer-events-none absolute left-6 top-1/2 -translate-y-1/2 h-4 w-4" aria-hidden="true" />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Search pages, users, devices, or commands…"
              className="portal-nav-search w-full rounded-lg border pl-9 pr-3 sm:pr-20 py-2.5 text-sm"
              aria-label="Search pages, users, devices, or commands"
              aria-describedby={keyboardHelpId}
              autoComplete="off"
              spellCheck={false}
            />
            <kbd aria-hidden="true" className="portal-card pointer-events-none absolute right-6 top-1/2 -translate-y-1/2 hidden sm:inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]">
              ESC
            </kbd>
          </div>

          <p id={keyboardHelpId} className="sr-only">Use the up and down arrow keys to select a result, Enter to open it, or Tab to browse result links.</p>
          <p aria-live="polite" aria-atomic="true" className="sr-only">
            {keyboardNavigation && navigable[highlight]
              ? `${highlight + 1} of ${navigable.length}: ${navigable[highlight].title}`
              : ''}
          </p>
          <div ref={listRef} className="min-h-0 flex-1 max-h-[60vh] overflow-y-auto overscroll-contain p-3 space-y-4">
            <p role="status" className="portal-card px-3 py-2 text-sm">
              {pending ? 'Searching...'
                : currentError ? `${currentResults ? 'Previously retrieved results; search failed. ' : ''}${describeDataError(currentError, 'Search')}`
                : hasQuery ? `${results.length} results returned. ${failedSources.length ? 'Some search sources are unavailable. Results are partial.' : incomplete ? 'Results are partial: a source or result limit was reached.' : availability ? 'Search completed within the queried, caller-visible sources.' : 'Provider completeness is not reported.'}`
                : 'Suggested commands'}
            </p>
            {hasQuery && !pending && currentResults && availability && (
              <ul className="portal-card px-3 py-2 text-sm space-y-1" aria-label="Search source availability">
                {Object.entries(availability.sources).filter(([, source]) => !source.available || !source.complete).map(([key, source]) => (
                  <li key={key}>{source.available
                    ? `${SEARCH_SOURCE_LABELS[key as keyof typeof SEARCH_SOURCE_LABELS]}: limited results; additional matches may exist.`
                    : describeDataError(source, SEARCH_SOURCE_LABELS[key as keyof typeof SEARCH_SOURCE_LABELS])}</li>
                ))}
              </ul>
            )}
            {(!!currentError || failedSources.length > 0) && <div className="portal-card inline-block rounded-lg p-1"><button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" disabled={pending} onClick={() => setRetryKey(key => key + 1)}>Retry search</button></div>}

            {!hasQuery && currentResults && quickActions.length > 0 && (
              <div>
                <div className="portal-nav-muted flex items-center gap-2 mb-2 px-2 text-[10px] uppercase tracking-widest">
                  <SparklesIcon className="h-3 w-3" aria-hidden="true" />
                  Suggested commands
                </div>
                <div className="space-y-1">
                  {quickActions.map((action) => {
                    const active = highlightKey === action.id
                    return (
                      <Link
                        key={action.id}
                        ref={active ? activeResultRef : undefined}
                        href={action.href}
                        onClick={onClose}
                        onFocus={() => { setHighlight(navigable.findIndex(item => item.key === action.id)); setKeyboardNavigation(false) }}
                        className={`portal-nav-link flex-col items-stretch ${active ? 'portal-nav-current' : ''}`}
                      >
                        <div className="flex items-start gap-1 text-sm font-medium [overflow-wrap:anywhere]">
                          {active && <ChevronRightIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
                          <span className="min-w-0">{action.label}</span>
                        </div>
                        <div className="portal-nav-muted text-xs [overflow-wrap:anywhere]">{action.description}</div>
                      </Link>
                    )
                  })}
                </div>
              </div>
            )}

            {hasQuery && currentResults && results.length === 0 && !pending && !currentError && !incomplete && (
              <div className="portal-nav-muted text-sm px-2 py-6 text-center [overflow-wrap:anywhere]">
                No results returned for &ldquo;{query}&rdquo;.
              </div>
            )}

            {hasQuery &&
              Array.from(grouped.entries()).map(([type, items]) => (
                <div key={type}>
                  <div className="portal-nav-muted mb-2 px-2 text-[10px] uppercase tracking-widest">
                    {TYPE_LABELS[type]}
                  </div>
                  <div className="space-y-1">
                    {items.map((item) => {
                      const key = `${type}-${item.id}`
                      const active = highlightKey === key
                      return (
                        <div
                          key={key}
                          className={`rounded-lg border p-2 ${active ? 'portal-nav-current' : 'portal-card'}`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <Link
                              ref={active ? activeResultRef : undefined}
                              href={item.href}
                              onClick={onClose}
                              onFocus={() => { setHighlight(navigable.findIndex(item => item.key === key)); setKeyboardNavigation(false) }}
                              className="portal-nav-link flex-1 min-w-0 flex-col items-stretch"
                            >
                              <div className="flex items-start gap-1 text-sm font-medium [overflow-wrap:anywhere]">
                                {active && <ChevronRightIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
                                <span className="min-w-0">{item.title}</span>
                              </div>
                              {item.subtitle && (
                                <div className="portal-nav-muted text-xs [overflow-wrap:anywhere]">
                                  {item.subtitle}
                                </div>
                              )}
                            </Link>
                            {item.actionHref && item.actionLabel && item.actionHref !== item.href && (
                              <Link
                                href={item.actionHref}
                                onClick={onClose}
                                className="portal-nav-link text-xs max-w-full [overflow-wrap:anywhere]"
                              >
                                {item.actionLabel}
                              </Link>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              ))}
          </div>

          <div className="portal-header shrink-0 border-t px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[10px]">
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex items-center gap-1">
                <kbd className="portal-card rounded border px-1.5 py-0.5">↑↓</kbd>
                Navigate
              </span>
              <span className="flex items-center gap-1">
                <kbd className="portal-card rounded border px-1.5 py-0.5">↵</kbd>
                Open
              </span>
              <span className="flex items-center gap-1">
                <kbd className="portal-card rounded border px-1.5 py-0.5">ESC</kbd>
                Close
              </span>
            </div>
            <span className="hidden sm:inline">Power Platform & Copilot Studio command palette</span>
          </div>
      </DialogContent>
    </Dialog>
  )
}
