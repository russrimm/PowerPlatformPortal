'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'

import { useConfirm } from '@/components/ui/use-confirm'
import { AccessStateNotice } from '@/components/ui/access-state'
import type { AccessState } from '@/lib/accessState'
import { getClientCsrfToken } from '@/lib/clientCsrf'
import { failureFromCaught, throwPanelFailure } from '@/lib/panelFailure'

interface InventoryEnvironment {
  name: string
  properties?: { displayName?: string }
}

interface LimitState {
  allocated: number | null
  payGoOverage: boolean | null
  tenantPool: boolean | null
  alert: boolean | null
}

type ResultStatus = 'preview' | 'unchanged' | 'verified' | 'mismatch' | 'skipped' | 'failed'

interface LimitResult {
  environmentId: string
  environmentName?: string
  status: ResultStatus
  before: LimitState | null
  desired: LimitState | null
  after: LimitState | null
  reason?: string
}

interface LimitPlan {
  token: string
  expiresAt: string
  /** The exact environments the preview reported as `Would change`. */
  environmentIds: string[]
}

interface LimitSummary {
  dryRun: boolean
  total: number
  counts: Record<ResultStatus, number>
  results: LimitResult[]
  plan?: LimitPlan
}

interface Draft {
  scope: 'selected' | 'all'
  environmentIds: string[]
  limit: string
  payGoOverage: boolean
  tenantPool: boolean
  alert: boolean
}

const STATUS_LABEL: Record<ResultStatus, string> = {
  preview: 'Would change',
  unchanged: 'Already set',
  verified: 'Set and confirmed by the API',
  mismatch: 'Not confirmed',
  skipped: 'Skipped',
  failed: 'Failed',
}

const formatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 })
const onOff = (value: boolean | null) => (value === null ? 'Not reported' : value ? 'On' : 'Off')
const credits = (value: number | null) => (value === null ? 'None' : formatter.format(value))

function describeState(state: LimitState | null): string {
  if (!state) return 'Not read'
  return `${credits(state.allocated)} credits · pay-as-you-go overage ${onOff(state.payGoOverage)} · tenant capacity ${onOff(state.tenantPool)} · alerts ${onOff(state.alert)}`
}

/** What happens after an environment uses its allocation, for each overage combination. */
function overageConsequence(payGoOverage: boolean, tenantPool: boolean): string {
  if (payGoOverage && tenantPool) {
    return 'Both overage sources are on, so these environments may keep billing the linked Azure subscription and may keep drawing unallocated tenant capacity after their allocation. The allocation is not a hard limit.'
  }
  if (payGoOverage) {
    return 'Pay-as-you-go overage is on, so these environments may keep billing the linked Azure subscription after their allocation. The allocation is not a hard limit.'
  }
  if (tenantPool) {
    return 'Tenant capacity is on, so these environments may keep drawing unallocated tenant capacity after their allocation. The allocation is not a hard limit.'
  }
  return 'Pay-as-you-go overage and tenant capacity are both off, so each environment is limited to its allocation and agents stop when it is used up.'
}

const SUBJECT = 'environment credit limits'

/**
 * Sets each environment's Copilot Credit limit and pay-as-you-go overage rule
 * through the Power Platform API. Every row shows the value the API read back
 * after the write, not the value that was submitted.
 */
export default function EnvironmentLimitsPanel() {
  const confirm = useConfirm()
  const [draft, setDraft] = useState<Draft>({
    scope: 'selected',
    environmentIds: [],
    limit: '',
    payGoOverage: false,
    tenantPool: false,
    alert: true,
  })
  const [inventory, setInventory] = useState<InventoryEnvironment[] | null>(null)
  const [inventoryError, setInventoryError] = useState<string | null>(null)
  const [inventoryAccess, setInventoryAccess] = useState<AccessState | null>(null)
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [errorAccess, setErrorAccess] = useState<AccessState | null>(null)
  const [preview, setPreview] = useState<{ draft: Draft; summary: LimitSummary } | null>(null)
  const [applied, setApplied] = useState<LimitSummary | null>(null)

  const clearError = () => {
    setError(null)
    setErrorAccess(null)
  }

  const loadInventory = useCallback(async () => {
    setInventoryError(null)
    setInventoryAccess(null)
    try {
      const response = await fetch('/api/power-platform/environments')
      if (!response.ok) await throwPanelFailure(response, 'environments')
      const body = (await response.json()) as { value?: InventoryEnvironment[] }
      setInventory(Array.isArray(body.value) ? body.value : [])
    } catch (cause) {
      const failure = failureFromCaught(cause, 'Could not load environments.')
      setInventory([])
      setInventoryError(failure.access ? null : failure.message)
      setInventoryAccess(failure.access)
    }
  }, [])

  useEffect(() => {
    void loadInventory()
  }, [loadInventory])

  const options = useMemo(
    () =>
      (inventory ?? []).map((env) => {
        const id = env.name.split('/').pop() ?? env.name
        return { id, label: env.properties?.displayName ?? id }
      }),
    [inventory]
  )
  const labelFor = (result: LimitResult) =>
    result.environmentName ?? options.find((option) => option.id === result.environmentId)?.label ?? result.environmentId
  const filtered = options.filter((option) => `${option.label} ${option.id}`.toLowerCase().includes(search.toLowerCase()))

  const limitValue = draft.limit.trim() === '' ? undefined : Number(draft.limit)
  const limitInvalid = limitValue !== undefined && (!Number.isInteger(limitValue) || limitValue < 0)
  const draftKey = JSON.stringify(draft)
  const previewIsCurrent = preview !== null && JSON.stringify(preview.draft) === draftKey
  const changeCount = preview?.summary.plan?.environmentIds.length ?? 0

  function update(next: Partial<Draft>) {
    setDraft({ ...draft, ...next })
    setApplied(null)
    clearError()
  }

  async function submit(dryRun: boolean, plan?: LimitPlan): Promise<LimitSummary> {
    const csrfToken = await getClientCsrfToken()
    if (!csrfToken) throw new Error('Your security token is unavailable. Reload the page and try again.')
    const response = await fetch('/api/power-platform/licensing/payg-guardrails/environment-limits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
      body: JSON.stringify({
        scope: draft.scope === 'all' ? { type: 'all' } : { type: 'selected', environmentIds: draft.environmentIds },
        // Only the previewed change targets are sent; skipped, failed and unchanged rows are never written.
        ...(plan ? { plan: { token: plan.token, environmentIds: plan.environmentIds } } : {}),
        ...(limitValue !== undefined ? { limitCredits: limitValue } : {}),
        payGoOverage: draft.payGoOverage,
        tenantPool: draft.tenantPool,
        alert: draft.alert,
        dryRun,
      }),
    })
    if (!response.ok) await throwPanelFailure(response, SUBJECT)
    return (await response.json()) as LimitSummary
  }

  async function runPreview() {
    if (busy) return
    setBusy('preview')
    clearError()
    setApplied(null)
    try {
      setPreview({ draft, summary: await submit(true) })
    } catch (cause) {
      const failure = failureFromCaught(cause, 'The preview failed.')
      setPreview(null)
      setError(failure.access ? null : failure.message)
      setErrorAccess(failure.access)
    } finally {
      setBusy(null)
    }
  }

  async function runApply() {
    const plan = preview?.summary.plan
    if (!preview || !plan || !previewIsCurrent || busy) return
    const ok = await confirm({
      title: `Set limits on ${changeCount} environment${changeCount === 1 ? '' : 's'}?`,
      description: overageConsequence(draft.payGoOverage, draft.tenantPool),
      confirmText: 'Apply limits',
    })
    if (!ok) return
    setBusy('apply')
    clearError()
    try {
      setApplied(await submit(false, plan))
      setPreview(null)
    } catch (cause) {
      const failure = failureFromCaught(cause, 'The update failed.')
      const recheck = 'If the request was sent, preview again to see what the API now reports before retrying.'
      setError(failure.access ? recheck : `${failure.message} ${recheck}`)
      setErrorAccess(failure.access)
    } finally {
      setBusy(null)
    }
  }

  const shown = applied ?? preview?.summary ?? null
  const noEnvironmentsSelected = draft.scope === 'selected' && draft.environmentIds.length === 0

  return (
    <section className="portal-card rounded-2xl border p-4 sm:p-6" aria-labelledby="environment-limits-heading">
      <h2 id="environment-limits-heading" className="text-lg font-semibold">
        Environment credit limits
      </h2>
      <p className="mt-1 max-w-3xl text-sm leading-6">
        Set an environment&apos;s Copilot Credit limit and pay-as-you-go overage rule in the Power Platform itself. With
        pay-as-you-go overage and tenant capacity both off, the platform stops the environment at its allocation. Each
        result below is the value the API reported after the write. Budget guardrails above remain the backstop.
      </p>

      <form
        className="mt-5 grid min-w-0 items-start gap-8 lg:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault()
          void runPreview()
        }}
      >
        <fieldset className="min-w-0 space-y-3" disabled={busy !== null}>
          <legend className="font-semibold">Environments</legend>
          <label className="portal-choice-row flex items-start gap-3 rounded-lg p-3 text-sm">
            <input
              className="mt-1 size-4 shrink-0"
              type="radio"
              name="limit-scope"
              checked={draft.scope === 'selected'}
              onChange={() => update({ scope: 'selected' })}
            />
            Selected environments
          </label>
          <label className="portal-choice-row flex items-start gap-3 rounded-lg p-3 text-sm">
            <input
              className="mt-1 size-4 shrink-0"
              type="radio"
              name="limit-scope"
              checked={draft.scope === 'all'}
              onChange={() => update({ scope: 'all' })}
            />
            Every environment I can administer
          </label>
          {draft.scope === 'selected' && (
            <div>
              <label className="block text-sm">
                Search environments
                <input
                  type="search"
                  className="portal-input mt-2 min-h-11 w-full px-3 py-2"
                  value={search}
                  autoComplete="off"
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
              <p className="mt-2 text-sm tabular-nums" role="status">
                {draft.environmentIds.length} selected
              </p>
              {inventoryAccess && (
                <AccessStateNotice state={inventoryAccess} headingLevel={4} onRetry={() => void loadInventory()} />
              )}
              {inventoryError && (
                <p className="text-sm" role="alert">
                  {inventoryError}
                </p>
              )}
              <fieldset className="mt-2 max-h-64 space-y-2 overflow-y-auto overscroll-contain p-1">
                <legend className="sr-only">Environments to update</legend>
                {inventory === null && <p className="text-sm">Loading environments…</p>}
                {filtered.map((option) => (
                  <label key={option.id} className="portal-choice-row flex items-start gap-3 rounded-lg p-3 text-sm">
                    <input
                      className="mt-1 size-4 shrink-0"
                      type="checkbox"
                      checked={draft.environmentIds.includes(option.id)}
                      onChange={(event) =>
                        update({
                          environmentIds: event.target.checked
                            ? [...draft.environmentIds, option.id]
                            : draft.environmentIds.filter((id) => id !== option.id),
                        })
                      }
                    />
                    <span className="min-w-0 break-words">
                      <span className="block font-medium">{option.label}</span>
                      <span className="mt-1 block break-all text-xs">{option.id}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </div>
          )}
        </fieldset>

        <fieldset className="min-w-0 space-y-4" disabled={busy !== null}>
          <legend className="font-semibold">Limit</legend>
          <label className="block text-sm font-medium">
            Copilot Credit limit per environment
            <input
              className="portal-input mt-2 min-h-11 w-full px-3 py-2 tabular-nums"
              type="number"
              min="0"
              max="1000000000"
              step="1"
              inputMode="numeric"
              value={draft.limit}
              aria-describedby="environment-limit-help"
              onChange={(event) => update({ limit: event.target.value })}
            />
          </label>
          <p id="environment-limit-help" className="text-sm">
            Leave blank to keep each environment&apos;s current allocation. This sets the allocation to the number you
            enter in each environment; it does not divide credits between them.
          </p>
          <label className="portal-choice-row flex items-start gap-3 rounded-lg p-3 text-sm">
            <input
              className="mt-1 size-4 shrink-0"
              type="checkbox"
              checked={draft.payGoOverage}
              onChange={(event) => update({ payGoOverage: event.target.checked })}
            />
            Allow pay-as-you-go overage after the allocation is used (bills the linked Azure subscription)
          </label>
          <label className="portal-choice-row flex items-start gap-3 rounded-lg p-3 text-sm">
            <input
              className="mt-1 size-4 shrink-0"
              type="checkbox"
              checked={draft.tenantPool}
              onChange={(event) => update({ tenantPool: event.target.checked })}
            />
            Allow drawing unallocated tenant capacity after the allocation is used
          </label>
          {(draft.payGoOverage || draft.tenantPool) && (
            <p className="portal-card rounded-lg border p-3 text-sm" role="note">
              <strong>Warning:</strong> {overageConsequence(draft.payGoOverage, draft.tenantPool)} Turn both
              overage options off to stop an environment at its allocation.
            </p>
          )}
          <label className="portal-choice-row flex items-start gap-3 rounded-lg p-3 text-sm">
            <input
              className="mt-1 size-4 shrink-0"
              type="checkbox"
              checked={draft.alert}
              onChange={(event) => update({ alert: event.target.checked })}
            />
            Notify administrators as capacity is used
          </label>
          {limitInvalid && (
            <p className="text-sm" role="alert">
              Enter a whole number of credits, or leave the field blank.
            </p>
          )}
          <button
            type="submit"
            className="portal-btn portal-btn-primary"
            disabled={busy !== null || limitInvalid || noEnvironmentsSelected}
          >
            {busy === 'preview' ? 'Reading current values…' : 'Preview changes'}
          </button>
        </fieldset>
      </form>

      {errorAccess && (
        <AccessStateNotice
          state={errorAccess}
          headingLevel={3}
          className="mt-4"
          onRetry={() => void runPreview()}
        />
      )}
      {error && (
        <p className="mt-4 text-sm" role="alert">
          {error}
        </p>
      )}

      {shown && (
        <div className="mt-6 border-t border-[var(--portal-standard-border)] pt-5">
          <h3 className="font-semibold">{shown.dryRun ? 'Preview (nothing has been changed)' : 'Result'}</h3>
          <p className="mt-2 text-sm font-medium" role="status">
            {shown.dryRun
              ? `${shown.counts.preview} would change · ${shown.counts.unchanged} already set · ${shown.counts.skipped} skipped · ${shown.counts.failed} could not be read`
              : `${shown.counts.verified} confirmed · ${shown.counts.mismatch} not confirmed · ${shown.counts.failed} failed · ${shown.counts.unchanged} already set · ${shown.counts.skipped} skipped`}
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="portal-table w-full text-left text-sm">
              <caption className="sr-only">Per-environment limit status</caption>
              <thead>
                <tr>
                  <th scope="col">Environment</th>
                  <th scope="col">Status</th>
                  <th scope="col">{shown.dryRun ? 'Current' : 'Before'}</th>
                  <th scope="col">{shown.dryRun ? 'Requested' : 'Reported by the API now'}</th>
                </tr>
              </thead>
              <tbody>
                {shown.results.map((result) => (
                  <tr key={result.environmentId}>
                    <th scope="row" className="break-words font-medium">
                      {labelFor(result)}
                      <span className="mt-1 block break-all text-xs font-normal">{result.environmentId}</span>
                    </th>
                    <td>
                      {STATUS_LABEL[result.status]}
                      {result.reason && <span className="mt-1 block text-xs">{result.reason}</span>}
                    </td>
                    <td>{describeState(result.before)}</td>
                    <td>{describeState(shown.dryRun ? result.desired : (result.after ?? null))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {shown.dryRun && (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                className="portal-btn portal-btn-primary"
                disabled={!previewIsCurrent || busy !== null || changeCount === 0}
                onClick={() => void runApply()}
              >
                {busy === 'apply'
                  ? 'Applying…'
                  : `Apply to ${changeCount} environment${changeCount === 1 ? '' : 's'}`}
              </button>
              {!previewIsCurrent && <p className="text-sm">You changed the form. Preview again before applying.</p>}
              {previewIsCurrent && changeCount === 0 && <p className="text-sm">Nothing to change.</p>}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
