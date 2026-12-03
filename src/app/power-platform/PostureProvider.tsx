'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import {
  applyPostureResult,
  checkProblems,
  initialPostureEntries,
  postureChecks,
  postureSignals,
  startPostureRefresh,
  type CheckProblem,
  type PostureChecks,
  type PostureEntries,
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
  refresh: () => void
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
 * with `usePosture`; the checks run once per visit and again on Refresh.
 */
export function PostureProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<PostureEntries>(initialPostureEntries)
  const controller = useRef<AbortController | null>(null)

  const start = useCallback(() => {
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    void loadPostureSignals({
      signal: current.signal,
      onResult: (signal, result) => setEntries(previous => applyPostureResult(previous, signal, result)),
    })
  }, [])

  useEffect(() => {
    start()
    return () => controller.current?.abort()
  }, [start])

  const refresh = useCallback(() => {
    setEntries(startPostureRefresh)
    start()
  }, [start])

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
      refresh,
    }
  }, [entries, refresh])

  return <PostureContext.Provider value={state}>{children}</PostureContext.Provider>
}
