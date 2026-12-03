'use client'

import { useEffect, useMemo, useState } from 'react'

import { describeCaughtClientError } from '@/lib/clientApiError'
import type { FlowNameEntry, FlowNamesPayload } from '@/lib/power-platform/environment-telemetry/types'

import { toFailure } from './failure'

const ENDPOINT = '/api/power-platform/environment-telemetry/flow-names'

export interface FlowNamesRequest {
  environmentId: string
  flowIds: readonly string[]
}

export interface FlowNamesState {
  /** Resolved and unresolved entries by flow ID. */
  names: ReadonlyMap<string, FlowNameEntry>
  loading: boolean
  /** One plain sentence about the whole lookup (consent, partial, or failed); null when nothing needs saying. */
  note: string | null
  /** True when the request itself failed, so no per-flow status exists to explain a missing name. */
  failed: boolean
}

interface Settled {
  request: FlowNamesRequest
  payload: FlowNamesPayload | null
  note: string | null
}

const IDLE: FlowNamesState = { names: new Map(), loading: false, note: null, failed: false }

export async function requestFlowNames(request: FlowNamesRequest, signal: AbortSignal): Promise<Pick<Settled, 'payload' | 'note'>> {
  try {
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal,
    })
    const body: unknown = await response.json().catch(() => null)
    if (!response.ok) return { payload: null, note: toFailure(response.status, body, 'flow names').message }
    const payload = body as FlowNamesPayload
    return { payload, note: payload.note }
  } catch (error) {
    return { payload: null, note: describeCaughtClientError(error, 'flow names').message }
  }
}

/**
 * Looks up flow names after the telemetry has rendered, so the page never waits
 * on them. State changes only in the response callback; `loading` is derived from
 * whether the latest request has settled.
 */
export function useFlowNames(request: FlowNamesRequest | null): FlowNamesState {
  const [settled, setSettled] = useState<Settled | null>(null)

  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    void requestFlowNames(request, controller.signal).then((result) => {
      if (!controller.signal.aborted) setSettled({ request, ...result })
    })
    return () => controller.abort()
  }, [request])

  return useMemo((): FlowNamesState => {
    if (!request) return IDLE
    if (!settled || settled.request !== request) return { ...IDLE, loading: true }
    return {
      names: new Map((settled.payload?.entries ?? []).map((entry) => [entry.flowId, entry])),
      loading: false,
      note: settled.note,
      failed: settled.payload === null,
    }
  }, [request, settled])
}
