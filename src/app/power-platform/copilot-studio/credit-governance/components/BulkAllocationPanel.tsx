'use client'

import { useEffect, useMemo, useState } from 'react'

import { useConfirm } from '@/components/ui/use-confirm'
import { getClientCsrfToken } from '@/lib/clientCsrf'

import { creditFormatter, defaultRules, environmentIdFor, readError, type EnforcementRules, type Environment } from '../governance'
import EnforcementFields, { RulesSummary } from './EnforcementFields'
import ReviewChangesDialog from './ReviewChangesDialog'

interface BulkAllocationResult {
  environmentId: string
  status: 'success' | 'error' | 'unknown'
  error?: string
  allocation?: { readBackFailed?: boolean }
}

interface BulkDraft {
  environmentIds: string[]
  quantity: number
  enforcementRules: EnforcementRules
}

const MAX_ENVIRONMENTS = 25

export default function BulkAllocationPanel({ environments, loading, onDirtyChange, onSavingChange }: {
  environments: Environment[]
  loading: boolean
  onDirtyChange: (dirty: boolean) => void
  onSavingChange: (saving: boolean) => void
}) {
  const confirm = useConfirm()
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState('')
  const [quantity, setQuantity] = useState(0)
  const [rules, setRules] = useState<EnforcementRules>(defaultRules)
  const [submitting, setSubmitting] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<BulkAllocationResult[] | null>(null)
  const [review, setReview] = useState<BulkDraft | null>(null)
  const options = useMemo(() => environments.map((environment) => ({
    id: environmentIdFor(environment),
    label: environment.properties?.displayName ?? environmentIdFor(environment),
  })), [environments])
  const filtered = options.filter((option) => `${option.label} ${option.id}`.toLowerCase().includes(search.toLowerCase()))
  const labelFor = (id: string) => options.find((option) => option.id === id)?.label ?? id
  const failedIds = results?.filter((result) => result.status === 'error').map((result) => result.environmentId) ?? []
  const knownSuccesses = new Set(results?.filter((result) => result.status === 'success').map((result) => result.environmentId))

  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])

  async function submit() {
    if (!review || submitting) return
    setSubmitting(true)
    onSavingChange(true)
    setError(null)
    try {
      const csrfToken = await getClientCsrfToken()
      if (!csrfToken) throw new Error('Your security token is unavailable. Reload the page and try again.')
      const response = await fetch('/api/power-platform/licensing/copilot-governance/allocations/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify(review),
      })
      if (!response.ok) throw new Error(await readError(response))
      const body = await response.json() as { results: BulkAllocationResult[] }
      if (!Array.isArray(body.results)) throw new Error('The response did not include per-environment outcomes.')
      const outcomes = review.environmentIds.map((id): BulkAllocationResult => {
        const matches = body.results.filter((result) => result.environmentId === id)
        return matches.length === 1 && ['success', 'error'].includes(matches[0].status)
          ? matches[0] : { environmentId: id, status: 'unknown' }
      })
      setResults((previous) => [...(previous ?? []).filter((item) => !review.environmentIds.includes(item.environmentId)), ...outcomes])
      setSelectedIds(new Set())
      setDirty(false)
    } catch (cause) {
      setError(`${cause instanceof Error ? cause.message : 'Unable to update selected environments.'} If the request was sent, check the current allocations before retrying; some changes may have completed.`)
    } finally {
      setReview(null)
      setSubmitting(false)
      onSavingChange(false)
    }
  }

  return (
    <section className="portal-card rounded-xl border p-4 sm:p-6" aria-labelledby="bulk-allocation-controls">
      <h2 id="bulk-allocation-controls" className="text-xl font-semibold">Bulk environment allocation</h2>
      <p className="mt-1 max-w-3xl text-sm leading-6">Apply one allocation and rule set to up to {MAX_ENVIRONMENTS} environments. This replaces each selected environment&apos;s settings; it does not divide credits between them.</p>
      <form className="mt-6" onSubmit={(event) => {
        event.preventDefault()
        if (!selectedIds.size) { setError('Select at least one environment to review.'); return }
        setReview({ environmentIds: [...selectedIds], quantity, enforcementRules: { ...rules } })
      }}>
        <fieldset disabled={submitting || loading} className="grid min-w-0 items-start gap-8 lg:grid-cols-2">
          <legend className="sr-only">Bulk allocation settings</legend>
          <div className="min-w-0">
            <h3 className="font-semibold">Choose environments</h3>
            <label className="mt-3 block text-sm">
              Search environments
              <input type="search" name="environmentSearch" autoComplete="off"
                className="portal-input mt-2 min-h-11 w-full px-3 py-2" value={search}
                onChange={(event) => setSearch(event.target.value)} />
            </label>
            <div className="my-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm tabular-nums" role="status">{selectedIds.size} of {MAX_ENVIRONMENTS} selected</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm"
                  disabled={filtered.length === 0 || selectedIds.size === MAX_ENVIRONMENTS}
                  onClick={() => {
                    setSelectedIds(new Set([...selectedIds, ...filtered.filter((option) => !knownSuccesses.has(option.id)).map((option) => option.id)].slice(0, MAX_ENVIRONMENTS)))
                    setDirty(true)
                  }}>Select matching (up to 25)</button>
                <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" disabled={!selectedIds.size}
                  onClick={() => { setSelectedIds(new Set()); setDirty(true) }}>Clear selection</button>
              </div>
            </div>
            <fieldset className="max-h-80 space-y-2 overflow-y-auto overscroll-contain p-1">
              <legend className="sr-only">Environments to update</legend>
              {filtered.map((option) => (
                <label key={option.id} className="portal-choice-row flex items-start gap-3 rounded-lg p-3 text-sm">
                  <input className="mt-1 size-4 shrink-0" type="checkbox" checked={selectedIds.has(option.id)}
                    disabled={knownSuccesses.has(option.id) || (!selectedIds.has(option.id) && selectedIds.size >= MAX_ENVIRONMENTS)}
                    onChange={(event) => {
                      const next = new Set(selectedIds)
                      if (event.target.checked) next.add(option.id)
                      else next.delete(option.id)
                      setSelectedIds(next)
                      setDirty(true)
                    }} />
                  <span className="min-w-0 break-words">
                    <span className="block font-medium">{option.label}{knownSuccesses.has(option.id) ? ' (updated)' : ''}</span>
                    <span className="mt-1 block break-all text-xs">{option.id}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {!filtered.length && <p className="py-5 text-sm">{loading ? 'Loading environments…' : 'No matching environments. Change your search or reload the environment list.'}</p>}
            <p className="mt-3 text-sm">{selectedIds.size === MAX_ENVIRONMENTS ? 'Selection limit reached. Clear an environment to choose another.' : 'Selections stay selected when you search. Review shows the complete target list.'}</p>
          </div>
          <div className="min-w-0 space-y-6">
            <label className="block text-sm font-medium">
              Copilot Credits per environment
              <input className="portal-input mt-2 min-h-11 w-full px-3 py-2" type="number" name="bulkQuantity"
                required min="0" max="1000000000" step="1" value={Number.isNaN(quantity) ? '' : quantity}
                onChange={(event) => { setQuantity(event.target.valueAsNumber); setDirty(true) }} />
            </label>
            <EnforcementFields rules={rules} onChange={(value) => { setRules(value); setDirty(true) }} />
          </div>
        </fieldset>
        {error && <p className="mt-4 text-sm" role="alert">{error}</p>}
        <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--portal-standard-border)] pt-5">
          <p className="text-sm tabular-nums">
            {selectedIds.size} environments × {Number.isFinite(quantity) ? creditFormatter.format(quantity) : '—'} credits each.
            {' '}<strong>{Number.isFinite(quantity) ? creditFormatter.format(selectedIds.size * quantity) : '—'} credits in target allocations.</strong>
            <span className="mt-1 block">This is the resulting allocation total, not additional credits or measured spend.</span>
          </p>
          <button type="submit" className="portal-btn portal-btn-primary" disabled={submitting || loading || !selectedIds.size}>Review bulk changes</button>
        </div>
      </form>

      {results && (
        <section className="mt-6 border-t border-[var(--portal-standard-border)] pt-5" aria-labelledby="bulk-results">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 id="bulk-results" className="font-semibold">
              Bulk update results
            </h3>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" disabled={submitting || failedIds.length === 0}
                onClick={() => { setSelectedIds(new Set(failedIds)); setDirty(true) }}>Select failed environments</button>
              <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" disabled={submitting}
                onClick={async () => {
                  if (dirty && !await confirm({
                    title: 'Start a new batch?',
                    description: 'This clears your unsaved bulk draft and the displayed results. Previously saved allocations are not changed.',
                    confirmText: 'Start new batch',
                  })) return
                  setResults(null)
                  setSelectedIds(new Set())
                  setQuantity(0)
                  setRules(defaultRules)
                  setError(null)
                  setDirty(false)
                }}>Start new batch</button>
            </div>
          </div>
          <p className="mt-2 text-sm font-medium" role="status">{results.filter((item) => item.status === 'success').length} updated · {failedIds.length} failed · {results.filter((item) => item.status === 'unknown').length} unknown</p>
          <p className="mt-2 text-sm">Successful targets are excluded from this batch&apos;s next submission. Reconcile unknown outcomes in the admin center before retrying.</p>
          <ul className="mt-3 space-y-3 text-sm">
            {results.map((result) => (
              <li key={result.environmentId} className="break-words">
                <strong>{labelFor(result.environmentId)}</strong>: {result.status === 'success' ? (result.allocation?.readBackFailed ? 'Updated; the new allocation could not be read back to confirm' : 'Updated') : result.status === 'unknown' ? 'Outcome unknown' : result.error ?? 'Failed'}
              </li>
            ))}
          </ul>
        </section>
      )}
      <ReviewChangesDialog open={review !== null} title="Review bulk allocation"
        description="Every listed environment will receive the same allocation, tenant capacity, and notification settings. Disabling tenant capacity draw caps each environment at its allocation."
        saving={submitting} onCancel={() => setReview(null)} onSave={() => void submit()}>
        {review && <>
          <p className="text-sm"><strong>{review.environmentIds.length} environments · {creditFormatter.format(review.quantity)} credits each</strong></p>
          <ul className="max-h-40 space-y-2 overflow-y-auto overscroll-contain text-sm">
            {review.environmentIds.map((id) => <li key={id}><strong>{labelFor(id)}</strong><span className="block break-all">{id}</span></li>)}
          </ul>
          <RulesSummary rules={review.enforcementRules} />
        </>}
      </ReviewChangesDialog>
    </section>
  )
}
