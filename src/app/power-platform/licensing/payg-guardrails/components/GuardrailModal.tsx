'use client'

import { useEffect, useState } from 'react'
import { XMarkIcon } from '@heroicons/react/24/outline'

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { getClientCsrfToken } from '@/lib/clientCsrf'
import { useConfirm } from '@/components/ui/use-confirm'

import type { Guardrail } from '../PaygGuardrailsClient'

interface BillingPolicy {
  id: string
  name?: string
  billingInstrument?: { id?: string }
}

interface GuardrailModalProps {
  policy: BillingPolicy | null
  existing: Guardrail | null
  isOpen: boolean
  onClose: () => void
  onSaved: () => void
}

/** Parse subscription and resource group out of a billing instrument ARM ID. */
function parseInstrument(id?: string): { subscriptionId?: string; resourceGroup?: string } {
  if (!id) return {}
  return {
    subscriptionId: /\/subscriptions\/([^/]+)/i.exec(id)?.[1],
    resourceGroup: /\/resourceGroups\/([^/]+)/i.exec(id)?.[1],
  }
}

/** Empty string means "not set"; the API treats an absent budget as no limit. */
function toOptionalNumber(value: string): number | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const parsed = Number.parseFloat(trimmed)
  return Number.isFinite(parsed) ? parsed : undefined
}

export default function GuardrailModal({
  policy,
  existing,
  isOpen,
  onClose,
  onSaved,
}: GuardrailModalProps) {
  const [enabled, setEnabled] = useState(false)
  const [action, setAction] = useState<'unlink' | 'alertOnly'>('alertOnly')
  const [budgetAmount, setBudgetAmount] = useState('')
  const [creditBudget, setCreditBudget] = useState('')
  const [thresholdPercent, setThresholdPercent] = useState('80')

  const confirm = useConfirm()
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Reset to the incoming guardrail whenever the modal opens for a policy, so a
  // previous policy's values can never leak into a different one.
  useEffect(() => {
    if (!isOpen) return
    setError(null)
    setEnabled(existing?.enabled ?? false)
    setAction(existing?.action ?? 'alertOnly')
    setBudgetAmount(existing?.budgetAmount !== undefined ? String(existing.budgetAmount) : '')
    setCreditBudget(existing?.creditBudget !== undefined ? String(existing.creditBudget) : '')
    setThresholdPercent(String(existing?.thresholdPercent ?? 80))
  }, [isOpen, existing])

  if (!isOpen || !policy) return null

  const { subscriptionId, resourceGroup } = parseInstrument(policy.billingInstrument?.id)

  async function handleSave() {
    if (!policy) return
    setSaving(true)
    setError(null)

    try {
      const csrfToken = await getClientCsrfToken()
      if (!csrfToken) throw new Error('CSRF token missing. Refresh the page and try again.')

      const threshold = Number.parseInt(thresholdPercent, 10)
      const payload = {
        policyId: policy.id,
        policyName: policy.name,
        subscriptionId,
        resourceGroup,
        enabled,
        action,
        thresholdPercent: Number.isFinite(threshold) ? threshold : 80,
        budgetAmount: toOptionalNumber(budgetAmount),
        creditBudget: toOptionalNumber(creditBudget),
        // The save replaces the whole document, and this form has no editor for
        // these fields, so carry them over rather than silently discarding limits
        // that were configured through the API.
        ...(existing?.currency ? { currency: existing.currency } : {}),
        ...(existing?.environmentCaps?.length ? { environmentCaps: existing.environmentCaps } : {}),
      }

      const response = await fetch('/api/power-platform/licensing/payg-guardrails', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify(payload),
      })

      const data = await response.json().catch(() => null)
      if (!response.ok) {
        // Surface the first field-level issue, which is far more actionable
        // than a generic "invalid request".
        setError(data?.issues?.[0]?.message || data?.error || 'The guardrail could not be saved.')
        return
      }

      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The guardrail could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete() {
    if (!policy) return

    const confirmed = await confirm({
      title: `Remove guardrail for ${policy.name || 'this billing plan'}?`,
      description: 'This stops evaluating budget/credit limits for this billing plan; it does not relink or unlink any environment that is already unlinked.',
      destructive: true,
      confirmText: 'Remove guardrail',
    })
    if (!confirmed) return

    setDeleting(true)
    setError(null)

    try {
      const csrfToken = await getClientCsrfToken()
      if (!csrfToken) throw new Error('CSRF token missing. Refresh the page and try again.')

      const response = await fetch(
        `/api/power-platform/licensing/payg-guardrails?policyId=${encodeURIComponent(policy.id)}`,
        { method: 'DELETE', headers: { 'x-csrf-token': csrfToken } }
      )

      if (!response.ok) {
        const data = await response.json().catch(() => null)
        setError(data?.error || 'The guardrail could not be removed.')
        return
      }

      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The guardrail could not be removed.')
    } finally {
      setDeleting(false)
    }
  }

  const busy = saving || deleting

  return (
    <Dialog open={isOpen && !!policy} onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="portal-card max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-white/10 p-6"
        onEscapeKeyDown={(event) => { if (busy) event.preventDefault() }}
        onInteractOutside={(event) => { if (busy) event.preventDefault() }}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <DialogTitle
              className="truncate text-lg font-semibold text-(--portal-standard-text)"
            >
              Guardrail — {policy.name || 'Unnamed plan'}
            </DialogTitle>
            <DialogDescription className="mt-1 text-sm text-(--portal-standard-muted)">
              When a limit is reached, every environment on this billing plan is unlinked, which
              stops its pay-as-you-go consumption being billed.
            </DialogDescription>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex-shrink-0 rounded-md p-1 text-(--portal-standard-muted) hover:bg-white/5"
          >
            <XMarkIcon className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-text)/5 p-3 text-sm text-(--portal-standard-danger-text)"
          >
            {error}
          </div>
        )}

        <div className="mt-5 space-y-5">
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-(--portal-standard-border) dark:border-white/20"
            />
            <span>
              <span className="block text-sm font-medium text-(--portal-standard-text)">
                Enable this guardrail
              </span>
              <span className="block text-xs text-(--portal-standard-muted)">
                A disabled guardrail is never evaluated.
              </span>
            </span>
          </label>

          <fieldset>
            <legend className="text-sm font-medium text-(--portal-standard-text)">
              When a limit is reached
            </legend>
            <div className="mt-2 space-y-2">
              <label className="flex items-start gap-3">
                <input
                  type="radio"
                  name="guardrail-action"
                  checked={action === 'alertOnly'}
                  onChange={() => setAction('alertOnly')}
                  className="mt-1 h-4 w-4"
                />
                <span>
                  <span className="block text-sm text-(--portal-standard-text)">
                    Record only
                  </span>
                  <span className="block text-xs text-(--portal-standard-muted)">
                    Log the breach without changing billing. Use this to observe before arming.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-3">
                <input
                  type="radio"
                  name="guardrail-action"
                  checked={action === 'unlink'}
                  onChange={() => setAction('unlink')}
                  className="mt-1 h-4 w-4"
                />
                <span>
                  <span className="block text-sm text-(--portal-standard-text)">
                    Unlink environments
                  </span>
                  <span className="block text-xs text-(--portal-standard-warning-text)">
                    Stops pay-as-you-go billing immediately. Metered Copilot Studio features stop
                    working in those environments until they are relinked.
                  </span>
                </span>
              </label>
            </div>
          </fieldset>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="guardrail-budget"
                className="block text-sm font-medium text-(--portal-standard-text)"
              >
                Azure cost budget
              </label>
              <input
                id="guardrail-budget"
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={budgetAmount}
                onChange={(e) => setBudgetAmount(e.target.value)}
                placeholder="No limit"
                className="mt-1 w-full rounded-md border border-(--portal-standard-border) bg-white px-3 py-1.5 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-[color:var(--portal-standard-focus)] dark:border-white/10 dark:bg-white/5"
              />
              <p className="mt-1 text-xs text-(--portal-standard-muted)">
                Month-to-date billed cost. Lags 8&ndash;24 hours.
              </p>
            </div>

            <div>
              <label
                htmlFor="guardrail-credits"
                className="block text-sm font-medium text-(--portal-standard-text)"
              >
                Copilot credit budget
              </label>
              <input
                id="guardrail-credits"
                type="number"
                min="0"
                step="1"
                inputMode="decimal"
                value={creditBudget}
                onChange={(e) => setCreditBudget(e.target.value)}
                placeholder="No limit"
                className="mt-1 w-full rounded-md border border-(--portal-standard-border) bg-white px-3 py-1.5 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-[color:var(--portal-standard-focus)] dark:border-white/10 dark:bg-white/5"
              />
              <p className="mt-1 text-xs text-(--portal-standard-muted)">
                From the imported credit report. Near real time.
              </p>
            </div>
          </div>

          <div>
            <label
              htmlFor="guardrail-threshold"
              className="block text-sm font-medium text-(--portal-standard-text)"
            >
              Trip at (% of budget)
            </label>
            <input
              id="guardrail-threshold"
              type="number"
              min="1"
              max="100"
              step="1"
              inputMode="numeric"
              value={thresholdPercent}
              onChange={(e) => setThresholdPercent(e.target.value)}
              className="mt-1 w-full max-w-[10rem] rounded-md border border-(--portal-standard-border) bg-white px-3 py-1.5 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-[color:var(--portal-standard-focus)] dark:border-white/10 dark:bg-white/5"
            />
            <p className="mt-1 text-xs text-(--portal-standard-muted)">
              Whichever budget reaches this share first trips the guardrail.
            </p>
          </div>

          {!subscriptionId && (
            <p className="rounded-lg border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-text)/5 p-3 text-xs text-(--portal-standard-warning-text)">
              This plan has no Azure subscription on its billing instrument, so the cost budget
              cannot be evaluated. Use the credit budget instead.
            </p>
          )}
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-white/10 pt-4">
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={busy}
            className="rounded-md border border-portal-accent-teal-border bg-portal-accent-teal-bg px-4 py-2 text-sm font-medium text-portal-accent-teal-fg hover:bg-black/5 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save guardrail'}
          </button>

          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-md border border-white/10 px-4 py-2 text-sm text-(--portal-standard-text) hover:border-white/20 disabled:opacity-50"
          >
            Cancel
          </button>

          {existing && (
            <button
              type="button"
              onClick={() => void handleDelete()}
              disabled={busy}
              className="ml-auto rounded-md border border-(--portal-standard-danger-text)/30 px-4 py-2 text-sm text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-text)/10 disabled:opacity-50"
            >
              {deleting ? 'Removing…' : 'Remove guardrail'}
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
