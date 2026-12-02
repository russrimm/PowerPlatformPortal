import { describeCaughtClientError } from '@/lib/clientApiError'
import type {
  AccountsPayload,
  LineageDirection,
  LineagePayload,
  PurviewSectionId,
  SearchFilters,
  SearchPayload,
  SectionPayload,
} from '@/lib/power-platform/purview/types'

import { toFailure, type ClientFailure } from './failure'

const BASE = '/api/power-platform/purview'

export type FetchResult<T> = { ok: true; data: T } | { ok: false; failure: ClientFailure }

async function request<T>(url: string, init: RequestInit, subject: string): Promise<FetchResult<T> | null> {
  try {
    const response = await fetch(url, init)
    const body: unknown = await response.json().catch(() => null)
    if (init.signal?.aborted) return null
    if (!response.ok) return { ok: false, failure: toFailure(response.status, body, subject) }
    return { ok: true, data: body as T }
  } catch (error) {
    if (init.signal?.aborted) return null
    return { ok: false, failure: { kind: 'failed', message: describeCaughtClientError(error, subject).message } }
  }
}

function query(params: Record<string, string | number | undefined | false>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== false && value !== '') search.set(key, String(value))
  }
  return search.toString()
}

/** `null` means the request was aborted and the caller should ignore it. */
export const fetchAccounts = (refresh: boolean, signal: AbortSignal) =>
  request<AccountsPayload>(`${BASE}/accounts?${query({ refresh: refresh && 'true' })}`, { signal }, 'Purview accounts')

export const fetchSection = (account: string, section: PurviewSectionId, refresh: boolean, signal: AbortSignal) =>
  request<SectionPayload>(`${BASE}/section?${query({ account, section, refresh: refresh && 'true' })}`, { signal }, 'Microsoft Purview')

/** Ordered, bounded fan-out over Purview sections; `onResult` is called as each one answers. Returns true when a consent or session gap stopped the rest. */
export async function loadSections(options: {
  ids: readonly PurviewSectionId[]
  account: string
  refresh: boolean
  signal: AbortSignal
  limit: number
  onResult: (id: PurviewSectionId, result: FetchResult<SectionPayload>) => void
}): Promise<boolean> {
  const { ids, account, refresh, signal, limit, onResult } = options
  let halted = false
  let cursor = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, ids.length) }, async () => {
      while (cursor < ids.length && !halted && !signal.aborted) {
        const id = ids[cursor]
        cursor += 1
        const result = await fetchSection(account, id, refresh, signal)
        if (!result || signal.aborted) return
        // Consent and session gaps affect every section, so stop asking.
        if (!result.ok && result.failure.kind !== 'failed') halted = true
        onResult(id, result)
      }
    }),
  )
  return halted
}

export const fetchLineage = (account: string, guid: string, direction: LineageDirection, depth: number, signal: AbortSignal) =>
  request<LineagePayload>(`${BASE}/lineage?${query({ account, guid, direction, depth })}`, { signal }, 'Purview lineage')

export const postSearch = (
  account: string,
  body: { keywords: string; filters: SearchFilters; offset: number; limit: number },
  signal: AbortSignal,
) =>
  request<SearchPayload>(
    `${BASE}/search`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ account, ...body }), signal },
    'Purview search',
  )
