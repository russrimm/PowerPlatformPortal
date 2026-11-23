'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentOwner } from '@/lib/copilot-studio/agentOwner'

export type AgentOwnerState =
  | { status: 'loading'; owner: null; error: null }
  | { status: 'ready'; owner: AgentOwner; error: null }
  | { status: 'error'; owner: null; error: string }

const LOADING: AgentOwnerState = { status: 'loading', owner: null, error: null }

interface OwnerResponse {
  owner?: Partial<AgentOwner>
  error?: string
}

/**
 * Reads the agent's current owner live (uncached) and exposes a refresh that
 * resolves with the confirmed owner, or null when the read failed. Results are
 * bound to the agent and environment that requested them, so a slow response
 * for a previous scope can never replace the current one.
 */
export function useAgentOwner(botId: string, instanceUrl: string) {
  const [state, setState] = useState<AgentOwnerState>(LOADING)
  const controller = useRef<AbortController | null>(null)

  const load = useCallback(async (): Promise<AgentOwner | null> => {
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    setState(LOADING)
    try {
      const response = await fetch(
        `/api/power-platform/copilot-studio/agents/${encodeURIComponent(botId)}/owner?instanceUrl=${encodeURIComponent(instanceUrl)}`,
        { cache: 'no-store', signal: current.signal },
      )
      const data = (await response.json().catch(() => ({}))) as OwnerResponse
      if (current.signal.aborted) return null
      if (!response.ok || !data.owner) throw new Error(data.error ?? 'Unable to read the agent owner.')
      const owner: AgentOwner = {
        id: typeof data.owner.id === 'string' ? data.owner.id : null,
        displayName: typeof data.owner.displayName === 'string' ? data.owner.displayName : null,
        type: data.owner.type === 'user' || data.owner.type === 'team' ? data.owner.type : null,
      }
      setState({ status: 'ready', owner, error: null })
      return owner
    } catch (err) {
      if (current.signal.aborted) return null
      setState({ status: 'error', owner: null, error: err instanceof Error ? err.message : 'Unable to read the agent owner.' })
      return null
    }
  }, [botId, instanceUrl])

  useEffect(() => {
    if (!botId || !instanceUrl) return
    void load()
    return () => controller.current?.abort()
  }, [botId, instanceUrl, load])

  return { state, refresh: load }
}
