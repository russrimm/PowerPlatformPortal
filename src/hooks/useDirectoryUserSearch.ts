'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  DIRECTORY_SEARCH_MIN_LENGTH,
  searchDirectoryUsers,
  type DirectoryUserSearchOutcome,
} from '@/lib/directoryUserSearch'

export type DirectoryUserSearchState =
  | { status: 'idle' }
  | { status: 'searching' }
  | DirectoryUserSearchOutcome

const DEBOUNCE_MS = 300

/**
 * Debounced directory search for people pickers. Each outcome is keyed to the
 * query and attempt that produced it, and a new query or retry aborts the
 * previous request, so an out-of-order response never replaces current state.
 */
export function useDirectoryUserSearch(query: string, enabled: boolean) {
  const [attempt, setAttempt] = useState(0)
  const [settled, setSettled] = useState<{ key: string; outcome: DirectoryUserSearchOutcome } | null>(null)
  const trimmed = query.trim()
  const active = enabled && trimmed.length >= DIRECTORY_SEARCH_MIN_LENGTH
  const key = `${attempt}:${trimmed}`

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      searchDirectoryUsers(trimmed, { signal: controller.signal })
        .then(outcome => {
          if (!controller.signal.aborted) setSettled({ key, outcome })
        })
        .catch(() => {
          // Only aborts reach here; the superseding search owns the state.
        })
    }, DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [active, trimmed, key])

  const state: DirectoryUserSearchState = !active
    ? { status: 'idle' }
    : settled?.key === key ? settled.outcome : { status: 'searching' }
  const retry = useCallback(() => setAttempt(value => value + 1), [])
  return { state, retry }
}
