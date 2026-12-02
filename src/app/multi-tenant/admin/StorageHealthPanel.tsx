'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  ArrowPathIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  XCircleIcon,
} from '@heroicons/react/24/outline'

import { REASON_TEXT } from '@/lib/storageHealth/reasons'
import type { StorageComponent, StorageHealthReport, StoreHealth } from '@/lib/storageHealth/types'

type Tone = 'success' | 'info' | 'warning' | 'danger'

const COMPONENT_LABEL: Record<StorageComponent, string> = {
  sessions: 'Sessions',
  'rate-limits': 'Rate limits',
  'response-cache': 'Response cache',
  audit: 'Audit trail',
}

const TONE_ICON = {
  success: CheckCircleIcon,
  info: InformationCircleIcon,
  warning: ExclamationTriangleIcon,
  danger: XCircleIcon,
} as const

/** The pill always carries a text label, so state is never conveyed by color alone. */
export function storeVerdict(store: StoreHealth): { label: string; tone: Tone } {
  if (store.id === 'caches') return { label: 'By design', tone: 'info' }
  if (store.status === 'unreachable' || store.status === 'unauthorized' || store.status === 'misconfigured') {
    return { label: store.durability === 'unavailable' ? 'Unavailable' : 'Needs action', tone: 'danger' }
  }
  switch (store.durability) {
    case 'durable':
      return store.status === 'ok' ? { label: 'Durable', tone: 'success' } : { label: 'Durable, slow', tone: 'warning' }
    case 'single-writer-file':
      return { label: 'Single instance only', tone: 'info' }
    case 'ephemeral-file':
      return { label: 'May be cleared', tone: 'warning' }
    case 'memory-only':
      return { label: 'Lost on restart', tone: 'warning' }
    case 'unavailable':
      return { label: 'Unavailable', tone: store.status === 'not-configured' ? 'warning' : 'danger' }
  }
}

function overallTone(status: StorageHealthReport['overall']['status']): { label: string; tone: Tone } {
  if (status === 'ok') return { label: 'Healthy', tone: 'success' }
  if (status === 'attention') return { label: 'Needs attention', tone: 'warning' }
  return { label: 'Action needed', tone: 'danger' }
}

function Pill({ label, tone }: { label: string; tone: Tone }) {
  const Icon = TONE_ICON[tone]
  return (
    <span className={`portal-standard-status portal-standard-status-${tone} shrink-0`}>
      <Icon className="portal-standard-status-icon" aria-hidden="true" />
      {label}
    </span>
  )
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? 'unknown time' : date.toLocaleString()
}

export interface StorageHealthViewProps {
  report: StorageHealthReport | null
  loading: boolean
  error: string | null
  onRefresh: () => void
}

/** Presentational, so it renders the same on the server in tests and in the browser. */
export function StorageHealthView({ report, loading, error, onRefresh }: StorageHealthViewProps) {
  const overall = report ? overallTone(report.overall.status) : null
  return (
    <section
      aria-labelledby="storage-health-heading"
      aria-busy={loading}
      className="portal-card rounded-2xl p-4 mb-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="storage-health-heading" className="text-sm font-semibold text-(--portal-standard-text)">
            Storage and durability
          </h2>
          <p className="mt-1 text-xs text-(--portal-standard-muted) break-words">
            What the portal keeps, where, and whether it survives a restart. Checks are read-only and cached briefly.
          </p>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="portal-btn portal-btn-sm portal-btn-secondary"
        >
          <ArrowPathIcon className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          {loading ? 'Checking…' : 'Check again'}
        </button>
      </div>

      {error && (
        <p role="alert" className="mt-3 text-sm text-(--portal-standard-danger-fg) break-words">
          {error}
        </p>
      )}

      {!report && !error && (
        <p role="status" className="mt-3 text-sm text-(--portal-standard-muted)">Checking storage…</p>
      )}

      {report && overall && (
        <>
          <div role="status" aria-live="polite" className="mt-3 flex flex-wrap items-center gap-2">
            <Pill label={overall.label} tone={overall.tone} />
            <span className="text-sm text-(--portal-standard-text) break-words">{report.overall.summary}</span>
          </div>
          <p className="mt-1 text-xs text-(--portal-standard-muted)">
            Checked {formatTime(report.checkedAt)}
            {report.cached ? ` (reused from ${report.ageSeconds} s ago)` : ''}
          </p>

          <ul className="mt-3 divide-y divide-(--portal-standard-border)" aria-label="Stores">
            {report.stores.map(store => {
              const verdict = storeVerdict(store)
              return (
                <li key={store.id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-start sm:gap-4">
                  <div className="flex items-start justify-between gap-2 sm:w-64 sm:shrink-0">
                    <span className="text-sm font-medium text-(--portal-standard-text) break-words">{store.name}</span>
                    <Pill label={verdict.label} tone={verdict.tone} />
                  </div>
                  <div className="min-w-0 text-sm">
                    <p className="text-(--portal-standard-text) break-words">{store.headline}</p>
                    <p className="text-xs text-(--portal-standard-muted) break-words">{store.consequence}</p>
                  </div>
                </li>
              )
            })}
          </ul>

          {report.observed.some(entry => entry.mode === 'fallback' || entry.failing) && (
            <div role="note" className="mt-3 text-xs text-(--portal-standard-warning-fg) break-words">
              <p className="font-medium">Seen since this process started:</p>
              <ul className="mt-1 list-disc space-y-1 pl-4">
                {report.observed
                  .filter(entry => entry.mode === 'fallback' || entry.failing)
                  .map(entry => (
                    <li key={entry.component}>
                      {COMPONENT_LABEL[entry.component]}: {entry.failing ? 'a write failed' : 'running on its local fallback'}.{' '}
                      {REASON_TEXT[entry.failing ? (entry.lastFailureReason ?? entry.reason) : entry.reason]}
                    </li>
                  ))}
              </ul>
            </div>
          )}

          <details className="mt-3 text-xs text-(--portal-standard-muted)">
            <summary className="cursor-pointer font-medium text-(--portal-standard-text)">Backend checks and limits</summary>
            <ul className="mt-2 space-y-2" aria-label="Backend checks">
              {report.backends.map(backend => (
                <li key={backend.id} className="break-words">
                  <span className="font-medium text-(--portal-standard-text)">{backend.label}</span>: {backend.status}
                  {' · '}
                  {REASON_TEXT[backend.reason]}
                  {backend.latencyMs !== null ? ` · ${Math.round(backend.latencyMs)} ms` : ''}
                </li>
              ))}
            </ul>
            <ul className="mt-2 list-disc space-y-1 pl-4" aria-label="What these checks cannot prove">
              {report.limits.map(limit => (
                <li key={limit} className="break-words">{limit}</li>
              ))}
            </ul>
          </details>
        </>
      )}
    </section>
  )
}

export default function StorageHealthPanel() {
  const [report, setReport] = useState<StorageHealthReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (refresh: boolean) => {
    setLoading(true)
    try {
      const response = await fetch(`/api/admin/storage-health${refresh ? '?refresh=1' : ''}`, { cache: 'no-store' })
      if (response.status === 401) {
        setError('Your portal session has ended. Reload the page to sign in again.')
      } else if (response.status === 403) {
        setError('Only a portal administrator can view storage health.')
      } else if (!response.ok) {
        setError(`Storage health could not be loaded (HTTP ${response.status}).`)
      } else {
        setReport((await response.json()) as StorageHealthReport)
        setError(null)
      }
    } catch {
      setError('Storage health could not be loaded. Check the connection and try again.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(false)
  }, [load])

  return <StorageHealthView report={report} loading={loading} error={error} onRefresh={() => void load(true)} />
}
