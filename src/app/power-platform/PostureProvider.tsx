'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import {
  applyPostureResult,
  checkProblems,
  initialPostureEntries,
  postureChecks,
  postureSignals,
  retryableSignals,
  startPostureRefresh,
  type CheckProblem,
  type PostureChecks,
  type PostureEntries,
  type PostureFetchResult,
  type PostureSignal,
  type PostureSignals,
} from '@/lib/power-platform/posture'

import { loadPostureSignals } from './postureClient'

export interface PostureState {
  /** Tiles that have arrived, including any that say they could not run. */
  signals: PostureSignals
  /** Every check that has answered. A check still loading is absent. */
  checks: PostureChecks
  problems: CheckProblem[]
  /** At least one check is still waiting for its answer. */
  loading: boolean
  /** A refresh failed for a check whose earlier figures are still shown. */
  staleFigures: boolean
  /** When the newest answer was produced, or null before any arrived. */
  updatedAt: string | null
  /** Checks that a second request could fix. Empty when nothing failed or the cause needs a person to act. */
  retryable: readonly PostureSignal[]
  refresh: () => void
  /** Asks again for only the checks in `retryable`, leaving every figure that loaded as it is. */
  retry: () => void
}

const PostureContext = createContext<PostureState | null>(null)

export function usePosture(): PostureState {
  const state = useContext(PostureContext)
  if (!state) throw new Error('usePosture needs a PostureProvider above it.')
  return state
}

/**
 * Loads each tenant check on its own, so the home page shows a figure as soon as its
 * check answers instead of waiting for the slowest. Sections read the shared result
 * with `usePosture`; the checks run once per visit, again on Refresh, and the ones
 * that failed run again on Try again.
 */
export function PostureProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<PostureEntries>(initialPostureEntries)
  const controller = useRef<AbortController | null>(null)

  const onResult = useCallback(
    (signal: PostureSignal, result: PostureFetchResult) => setEntries(previous => applyPostureResult(previous, signal, result)),
    [],
  )

  const start = useCallback(() => {
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    void loadPostureSignals({ signal: current.signal, onResult })
  }, [onResult])

  useEffect(() => {
    start()
    return () => controller.current?.abort()
  }, [start])

  const refresh = useCallback(() => {
    setEntries(startPostureRefresh)
    start()
  }, [start])

  const retryable = useMemo(() => retryableSignals(entries), [entries])

  const retry = useCallback(() => {
    if (retryable.length === 0) return
    // Share the page's controller so a Refresh or leaving the page also cancels these requests.
    if (!controller.current || controller.current.signal.aborted) controller.current = new AbortController()
    setEntries(previous => startPostureRefresh(previous, retryable))
    void loadPostureSignals({ signal: controller.current.signal, signals: retryable, onResult })
  }, [retryable, onResult])

  const state = useMemo<PostureState>(() => {
    const values = Object.values(entries)
    const stamps = values.flatMap(entry => (entry.generatedAt ? [entry.generatedAt] : []))
    return {
      signals: postureSignals(entries),
      checks: postureChecks(entries),
      problems: checkProblems(entries),
      loading: values.some(entry => entry.loading),
      staleFigures: values.some(entry => entry.failed && entry.tile !== null),
      updatedAt: stamps.length > 0 ? stamps.reduce((latest, stamp) => (stamp > latest ? stamp : latest)) : null,
      retryable,
      refresh,
      retry,
    }
  }, [entries, retryable, refresh, retry])

  return <PostureContext.Provider value={state}>{children}</PostureContext.Provider>
}
