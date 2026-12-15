'use client'

import { AccessStateNotice } from '@/components/ui/access-state'
import type { AccessState } from '@/lib/accessState'
import { failureFromCaught, throwPanelFailure } from '@/lib/panelFailure'

/** A failed read: shown as the shared access state when it is an access problem, otherwise as one sentence. */
export interface LoadError {
  message: string
  access: AccessState | null
}

/** Reads a JSON route. A non-2xx response throws the shared panel failure, never an empty result. */
export async function loadJson<T>(url: string, subject: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: 'no-store' })
  if (!response.ok) await throwPanelFailure(response, subject)
  return (await response.json()) as T
}

export function describeLoadError(error: unknown, subject: string): LoadError {
  const failure = failureFromCaught(error, `Unable to load ${subject}.`)
  return { message: failure.message, access: failure.access }
}

/** One failure, never an empty table: the shared access state, or a sentence with a retry. */
export function LoadErrorNotice({
  error,
  onRetry,
  retrying = false,
  staleSince,
}: {
  error: LoadError
  onRetry: () => void
  retrying?: boolean
  /** When set, the notice says the data shown below it is older than the failed read. */
  staleSince?: string | null
}) {
  if (error.access) return <AccessStateNotice state={error.access} onRetry={onRetry} />
  return (
    <div role="alert" className="portal-severity-surface portal-severity-critical min-w-0 space-y-2 p-3 text-sm">
      <p className="font-bold wrap-anywhere">{error.message}</p>
      {staleSince !== undefined && (
        <p>
          {staleSince
            ? `The data below is from ${new Date(staleSince).toLocaleString('en-US')} and may be out of date.`
            : 'The data below is from an earlier load and may be out of date.'}
        </p>
      )}
      <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" onClick={onRetry} disabled={retrying}>
        {retrying ? 'Retrying…' : 'Try again'}
      </button>
    </div>
  )
}
