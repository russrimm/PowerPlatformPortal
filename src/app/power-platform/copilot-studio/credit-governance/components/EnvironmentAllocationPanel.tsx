'use client'

import { ArrowPathIcon, InformationCircleIcon } from '@heroicons/react/24/outline'
import { useEffect, useState } from 'react'

import { getClientCsrfToken } from '@/lib/clientCsrf'

import { creditFormatter, editableRules, environmentIdFor, readError, type Allocation, type Environment } from '../governance'
import EnforcementFields, { RulesSummary } from './EnforcementFields'
import ReviewChangesDialog from './ReviewChangesDialog'

export default function EnvironmentAllocationPanel({ environment, onDirtyChange, onSavingChange }: {
  environment: Environment
  onDirtyChange: (dirty: boolean) => void
  onSavingChange: (saving: boolean) => void
}) {
  const id = environmentIdFor(environment)
  const name = environment.properties?.displayName ?? id
  const [saved, setSaved] = useState<Allocation | null>(null)
  const [draft, setDraft] = useState<Allocation | null>(null)
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [review, setReview] = useState<Allocation | null>(null)
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved)
  const url = `/api/power-platform/licensing/copilot-governance/allocations/${encodeURIComponent(id)}`

  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setStatus(null)
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal })
        if (!response.ok) throw new Error(await readError(response))
        const body = await response.json() as Allocation
        if (controller.signal.aborted) return
        const allocation = { ...body, enforcementRules: editableRules(body.enforcementRules) }
        setSaved(allocation)
        setDraft(allocation)
      } catch (cause) {
        if (controller.signal.aborted) return
        setSaved(null)
        setDraft(null)
        setError(cause instanceof Error ? cause.message : 'Unable to load allocation. Retry the request.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [url, revision])

  async function save() {
    if (!review || saving) return
    setSaving(true)
    onSavingChange(true)
    setError(null)
    setStatus(null)
    try {
      const csrfToken = await getClientCsrfToken()
      if (!csrfToken) throw new Error('Your security token is unavailable. Reload the page and try again.')
      const response = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ quantity: review.allocated, enforcementRules: review.enforcementRules }),
      })
      if (!response.ok) throw new Error(await readError(response))
      const body = await response.json() as Allocation
      const allocation = { ...body, enforcementRules: editableRules(body.enforcementRules) }
      setSaved(allocation)
      setDraft(allocation)
      setStatus(body.readBackFailed
        ? `Environment controls were saved for ${name}, but the updated allocation could not be read back. Use Refresh allocation to confirm the current values. Do not submit again.`
        : `Environment controls saved for ${name}.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save environment controls.')
    } finally {
      setReview(null)
      setSaving(false)
      onSavingChange(false)
    }
  }

  return (
    <section className="portal-card rounded-xl border p-4 sm:p-6" aria-labelledby="environment-controls">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="environment-controls" className="text-xl font-semibold">Environment funding & enforcement</h2>
          <p className="mt-1 max-w-2xl text-sm leading-6">Reserve credits for this environment, then choose its overage rules. An allocation is not a measurement of consumption.</p>
        </div>
        <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm"
          disabled={loading || saving || dirty} onClick={() => setRevision((value) => value + 1)}>
          <ArrowPathIcon className={`size-4 ${loading ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" />
          Refresh allocation
        </button>
      </div>
      {loading && <p role="status" className="py-8 text-sm">Loading the current allocation…</p>}
      {error && <p role="alert" className="mt-4 text-sm">{error}</p>}
      {status && <p role="status" className="mt-4 text-sm">{status}</p>}

      {!loading && draft && saved && (
        <form className="mt-6" onSubmit={(event) => { event.preventDefault(); setReview(structuredClone(draft)) }}>
          <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
            <div className="min-w-0 space-y-6">
              <dl className="space-y-4 border-b border-[var(--portal-standard-border)] pb-6">
                <div>
                  <dt className="text-sm">Current environment allocation</dt>
                  <dd className="mt-1 text-3xl font-semibold tabular-nums">{creditFormatter.format(saved.allocated)} <span className="text-sm font-normal">credits</span></dd>
                </div>
                <div>
                  <dt className="text-sm">Tenant capacity available to allocate</dt>
                  <dd className="mt-1 text-lg font-semibold tabular-nums">{saved.available === null ? 'Not reported' : creditFormatter.format(saved.available)}</dd>
                </div>
                {saved.autoAllocated != null && (
                  <div>
                    <dt className="text-sm">Drawn automatically from tenant capacity</dt>
                    <dd className="mt-1 text-lg font-semibold tabular-nums">{creditFormatter.format(saved.autoAllocated)} <span className="text-sm font-normal">credits</span></dd>
                  </div>
                )}
              </dl>
              <label className="block text-sm font-medium">
                New allocation (Copilot Credits)
                <input className="portal-input mt-2 min-h-11 w-full px-3 py-2 tabular-nums" name="allocation"
                  type="number" required min="0" max="1000000000" step="1" disabled={saving}
                  value={Number.isNaN(draft.allocated) ? '' : draft.allocated}
                  onChange={(event) => setDraft({ ...draft, allocated: event.target.valueAsNumber })} />
              </label>
              <p className="text-sm leading-6">Saving replaces the allocation and submits the tenant capacity and notification settings for <strong className="break-words">{name}</strong>.</p>
              {draft.enforcementRulesFromUpstream !== true && (
                <div className="flex items-start gap-2 text-sm leading-6">
                  <InformationCircleIcon className="mt-1 size-5 shrink-0" aria-hidden="true" />
                  <p><strong>Rules are not reported.</strong> These are portal defaults, not verified current settings. Review every rule before saving.</p>
                </div>
              )}
            </div>
            <EnforcementFields rules={draft.enforcementRules} disabled={saving}
              onChange={(rules) => setDraft({ ...draft, enforcementRules: rules })} />
          </div>
          <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--portal-standard-border)] pt-5">
            <p className="text-sm">{dirty ? 'Unsaved changes' : 'Changes apply only after review and confirmation.'}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="portal-btn portal-btn-secondary" disabled={!dirty || saving}
                onClick={() => { setDraft(saved); setError(null) }}>Discard changes</button>
              <button className="portal-btn portal-btn-primary" type="submit" disabled={saving}>Review environment changes</button>
            </div>
          </div>
        </form>
      )}
      <ReviewChangesDialog open={review !== null} title="Review environment changes"
        description="This replaces the environment's allocation and submits the tenant capacity and notification settings. Disabling tenant capacity draw caps the environment at its allocation."
        saving={saving} onCancel={() => setReview(null)} onSave={() => void save()}>
        {review && <>
          <p className="font-semibold">{name}</p>
          <p className="break-all text-sm">{id}</p>
          <p className="text-sm tabular-nums">Allocation: {creditFormatter.format(saved?.allocated ?? 0)} → <strong>{creditFormatter.format(review.allocated)} credits</strong></p>
          <RulesSummary rules={review.enforcementRules} />
        </>}
      </ReviewChangesDialog>
    </section>
  )
}
