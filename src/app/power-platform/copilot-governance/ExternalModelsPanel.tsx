'use client'

import { useCallback, useEffect, useState } from 'react'
import { ArrowPathIcon, CheckCircleIcon, ExclamationTriangleIcon, CpuChipIcon } from '@heroicons/react/24/outline'
import { AccessStateNotice } from '@/components/ui/access-state'
import type { AccessState } from '@/lib/accessState'
import { failureFromCaught, throwPanelFailure } from '@/lib/panelFailure'
import { formatAbsoluteDateTime } from '@/lib/time'

interface ExternalModelPolicy {
  policyId: string
  policyName: string
  enabled: boolean
  isExplicit: boolean
}

interface Payload {
  policies: ExternalModelPolicy[]
  retrievedAt?: string
}

const SUBJECT = 'rule-based policies'

export default function ExternalModelsPanel() {
  const [policies, setPolicies] = useState<ExternalModelPolicy[]>([])
  const [pending, setPending] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(true)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [access, setAccess] = useState<AccessState | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [retrievedAt, setRetrievedAt] = useState<string | null>(null)

  const showFailure = (err: unknown, fallback: string) => {
    const failure = failureFromCaught(err, fallback)
    setError(failure.access ? null : failure.message)
    setAccess(failure.access)
  }

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    setAccess(null)
    try {
      const res = await fetch('/api/power-platform/governance/external-models', { cache: 'no-store' })
      if (!res.ok) await throwPanelFailure(res, SUBJECT)
      const payload = (await res.json()) as Payload
      setPolicies(payload.policies ?? [])
      setRetrievedAt(payload.retrievedAt ?? null)
      setPending({})
    } catch (err) {
      const failure = failureFromCaught(err, 'Failed to load External Models rule')
      setError(failure.access ? null : failure.message)
      setAccess(failure.access)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const toggle = (p: ExternalModelPolicy) => {
    setNotice(null)
    setPending((prev) => {
      const next = { ...prev }
      const currentlyPending = p.policyId in next ? next[p.policyId] : p.enabled
      const newValue = !currentlyPending
      if (newValue === p.enabled) {
        delete next[p.policyId]
      } else {
        next[p.policyId] = newValue
      }
      return next
    })
  }

  const save = async (p: ExternalModelPolicy) => {
    if (!(p.policyId in pending)) return
    setSavingId(p.policyId)
    setError(null)
    setAccess(null)
    setNotice(null)
    try {
      const res = await fetch('/api/power-platform/governance/external-models', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ policyId: p.policyId, enabled: pending[p.policyId] }),
      })
      if (!res.ok) await throwPanelFailure(res, 'the External Models rule')
      setNotice(`Updated "${p.policyName}".`)
      await load()
    } catch (err) {
      showFailure(err, 'Failed to save change')
    } finally {
      setSavingId(null)
    }
  }

  return (
    <section className="portal-card p-5">
      <header className="flex items-start justify-between gap-3 mb-3">
        <div className="flex items-start gap-2 min-w-0">
          <CpuChipIcon className="w-5 h-5 text-(--portal-standard-info-text) mt-0.5 shrink-0" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-(--portal-standard-text) dark:text-white">
              External AI models in Copilot Studio
            </h2>
            <p className="text-xs text-(--portal-standard-muted) mt-0.5">
              Controls the <code className="font-mono">CopilotStudioExternalModels</code> rule in
              each rule-based policy. When disabled, makers cannot bring third-party models
              (Anthropic, xAI, etc.) into agents in environments the policy applies to.
            </p>
          </div>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading}
          className="portal-btn portal-btn-secondary portal-btn-xs shrink-0"
        >
          <ArrowPathIcon className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </header>

      {retrievedAt && (
        <p className="text-[11px] text-(--portal-standard-muted) mb-2">
          Read at {formatAbsoluteDateTime(retrievedAt)}
        </p>
      )}

      {access && <AccessStateNotice state={access} headingLevel={3} className="mb-3" onRetry={() => void load()} />}

      {error && (
        <div role="alert" className="rounded-md border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) px-3 py-2 text-xs flex items-start gap-2 mb-3">
          <ExclamationTriangleIcon className="w-4 h-4 mt-0.5 shrink-0" />
          <div className="break-words">{error}</div>
        </div>
      )}

      {notice && (
        <div className="rounded-md border border-(--portal-standard-success-text)/30 bg-(--portal-standard-success-bg) text-(--portal-standard-success-text) px-3 py-2 text-xs flex items-start gap-2 mb-3">
          <CheckCircleIcon className="w-4 h-4 mt-0.5 shrink-0" />
          <div>{notice}</div>
        </div>
      )}

      {loading && policies.length === 0 && (
        <div className="text-sm text-(--portal-standard-muted) flex items-center gap-2">
          <ArrowPathIcon className="w-4 h-4 animate-spin" />
          Loading rule-based policies…
        </div>
      )}

      {!loading && policies.length === 0 && !error && !access && (
        <p className="text-sm text-(--portal-standard-muted)">
          No rule-based policy in this tenant contains the External Models rule yet. Create one in
          the Power Platform admin center to govern external model access.
        </p>
      )}

      {policies.length > 0 && (
        <ul className="divide-y divide-(--portal-standard-border)">
          {policies.map((p) => {
            const effective = p.policyId in pending ? pending[p.policyId] : p.enabled
            const isPending = p.policyId in pending
            const isSaving = savingId === p.policyId
            return (
              <li key={p.policyId} className="py-3 flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium text-(--portal-standard-text) dark:text-white truncate">
                      {p.policyName}
                    </span>
                    {!p.isExplicit && (
                      <span className="text-[10px] uppercase tracking-wide text-(--portal-standard-muted) border border-(--portal-standard-border) rounded px-1.5 py-0.5">
                        Implicit default
                      </span>
                    )}
                    {isPending && (
                      <span className="text-[10px] uppercase tracking-wide text-(--portal-standard-warning-text) border border-(--portal-standard-warning-text)/30 rounded px-1.5 py-0.5">
                        Pending
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] text-(--portal-standard-muted) font-mono break-all">
                    {p.policyId}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => toggle(p)}
                    disabled={isSaving}
                    role="switch"
                    aria-checked={effective}
                    aria-label={p.policyName}
                    title={effective ? 'External models allowed' : 'External models blocked'}
                    className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-(--portal-standard-focus) dark:focus:ring-offset-slate-900 ${
                      effective ? 'bg-(--portal-standard-action)' : 'bg-(--portal-standard-border)/50'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                        effective ? 'translate-x-[1.125rem]' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                  {isPending && (
                    <button
                      onClick={() => void save(p)}
                      disabled={isSaving}
                      className="portal-btn portal-btn-primary portal-btn-xs"
                    >
                      {isSaving && <ArrowPathIcon className="w-3.5 h-3.5 animate-spin" />}
                      Apply
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
