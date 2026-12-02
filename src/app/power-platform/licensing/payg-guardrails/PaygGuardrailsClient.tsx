'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  ArrowDownTrayIcon,
  ArrowTopRightOnSquareIcon,
  ExclamationTriangleIcon,
  ShieldExclamationIcon,
} from '@heroicons/react/24/outline'

import PageHeader from '@/app/components/PageHeader'
import { AccessStateNotice } from '@/components/ui/access-state'
import { resolveAccessState, type AccessState } from '@/lib/accessState'
import { getClientCsrfToken } from '@/lib/clientCsrf'
import { readFailureBody } from '@/lib/readFailureBody'
import { useConfirm } from '@/components/ui/use-confirm'
import { describeEvaluationRun } from '@/lib/power-platform/payg-guardrails/evaluationNotice'
import GuardrailModal from './components/GuardrailModal'
import EnvironmentLimitsPanel from './components/EnvironmentLimitsPanel'

interface BillingPolicy {
  id: string
  name?: string
  status?: string
  billingInstrument?: { id?: string }
}

interface CreditImportSummary {
  importedAt: string
  importedBy?: string
  fileName?: string
  periodStart?: string
  periodEnd?: string
  rowCount: number
  totals: { billedCredits: number; nonBilledCredits: number; totalCredits: number }
  environmentCount: number
  unmappedHeaders: string[]
}

export interface Guardrail {
  policyId: string
  policyName?: string
  subscriptionId?: string
  resourceGroup?: string
  enabled: boolean
  budgetAmount?: number
  currency?: string
  creditBudget?: number
  thresholdPercent: number
  action: 'unlink' | 'alertOnly'
  environmentCaps?: {
    environmentId: string
    environmentName?: string
    maxAzureCost?: number
    maxCopilotCredits?: number
  }[]
  updatedAt?: string
  updatedBy?: string
}

interface SignalReading {
  signal: 'azureCost' | 'copilotCredits'
  observed: number | null
  budget: number | null
  threshold: number | null
  breached: boolean
  unavailableReason?: string
}

export interface GuardrailEvaluation {
  id: string
  policyId: string
  policyName?: string
  evaluatedAt: string
  dryRun: boolean
  trigger: 'manual' | 'scheduled'
  triggeredBy?: string
  policySignals: SignalReading[]
  breached: boolean
  action: 'unlink' | 'alertOnly'
  outcomes: {
    environmentId: string
    environmentName?: string
    trippedBy: string
    unlinked: boolean
    error?: string
  }[]
  capReadings?: {
    environmentId: string
    environmentName?: string
    linked: boolean
    creditObserved: number | null
    costObserved: number | null
    creditAvailable: boolean
    costAvailable: boolean
    breached: boolean
  }[]
  error?: string
}

interface AddonState {
  installed: boolean
  installedAt?: string
  installedBy?: string
  uninstalledAt?: string
  uninstalledBy?: string
}

const numberFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

function formatCredits(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : numberFormatter.format(value)
}

function formatMoney(value: number | null | undefined, currency?: string): string {
  if (value === null || value === undefined) return '—'
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currency || 'USD',
      maximumFractionDigits: 2,
    }).format(value)
  } catch {
    return numberFormatter.format(value)
  }
}

/** Extract subscription and resource group from a billing instrument ARM ID. */
function parseInstrument(id?: string): { subscriptionId?: string; resourceGroup?: string } {
  if (!id) return {}
  return {
    subscriptionId: /\/subscriptions\/([^/]+)/i.exec(id)?.[1],
    resourceGroup: /\/resourceGroups\/([^/]+)/i.exec(id)?.[1],
  }
}

export default function PaygGuardrailsClient() {
  const confirm = useConfirm()

  // `null` while the install state is still loading, so the gate below never
  // flashes the "install" screen for an already-installed tenant.
  const [addon, setAddon] = useState<AddonState | null>(null)
  const [addonBusy, setAddonBusy] = useState(false)

  const [policies, setPolicies] = useState<BillingPolicy[]>([])
  const [guardrails, setGuardrails] = useState<Guardrail[]>([])
  const [evaluations, setEvaluations] = useState<GuardrailEvaluation[]>([])
  const [creditImport, setCreditImport] = useState<CreditImportSummary | null>(null)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Why a read failed, from the server's own flags and codes. An unreadable list is never shown as an empty one.
  const [addonAccess, setAddonAccess] = useState<AccessState | null>(null)
  const [plansAccess, setPlansAccess] = useState<AccessState | null>(null)
  const [guardrailsAccess, setGuardrailsAccess] = useState<AccessState | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // Kept apart from `error` because loadAll() clears `error` on every refresh.
  const [evaluationProblem, setEvaluationProblem] = useState<string | null>(null)

  const [uploading, setUploading] = useState(false)
  const [importPeriodStart, setImportPeriodStart] = useState('')
  const [importPeriodEnd, setImportPeriodEnd] = useState('')
  const [evaluatingPolicy, setEvaluatingPolicy] = useState<string | null>(null)
  const [editing, setEditing] = useState<BillingPolicy | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)

  const loadAddon = useCallback(async () => {
    setAddonAccess(null)
    try {
      const response = await fetch('/api/power-platform/licensing/payg-guardrails/addon')
      if (response.ok) {
        setAddon(await response.json())
      } else {
        const body = await readFailureBody(response)
        const state = resolveAccessState({ status: response.status, body }, { subject: 'the guardrails add-on', canRetry: true })
        setAddonAccess(state)
        if (!state) setError('Could not load the guardrails add-on state.')
      }
    } catch {
      setError('Could not load the guardrails add-on state.')
    }
  }, [])

  const loadAll = useCallback(async () => {
    setError(null)
    setPlansAccess(null)
    setGuardrailsAccess(null)
    try {
      const [policiesRes, guardrailsRes] = await Promise.all([
        fetch('/api/power-platform/licensing/billing-policies'),
        fetch('/api/power-platform/licensing/payg-guardrails'),
      ])

      if (policiesRes.ok) {
        const data = await policiesRes.json()
        setPolicies(Array.isArray(data?.value) ? data.value : [])
      } else {
        const body = await readFailureBody(policiesRes)
        const state = resolveAccessState({ status: policiesRes.status, body }, { subject: 'billing plans', canRetry: true })
        setPlansAccess(state)
        if (!state) setError('Could not load billing plans. Check your Power Platform admin access.')
      }

      if (guardrailsRes.ok) {
        const data = await guardrailsRes.json()
        setGuardrails(data.guardrails ?? [])
        setEvaluations(data.evaluations ?? [])
        setCreditImport(data.creditImport ?? null)
      } else {
        const body = await readFailureBody(guardrailsRes)
        const state = resolveAccessState({ status: guardrailsRes.status, body }, { subject: 'pay-as-you-go guardrails', canRetry: true })
        setGuardrailsAccess(state)
        if (!state) setError('Could not load pay-as-you-go guardrails.')
      }
    } catch {
      setError('Could not load pay-as-you-go guardrails.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadAddon()
  }, [loadAddon])

  useEffect(() => {
    if (addon?.installed) void loadAll()
  }, [addon?.installed, loadAll])

  async function handleInstall() {
    setAddonBusy(true)
    setError(null)
    try {
      const csrfToken = await getClientCsrfToken()
      if (!csrfToken) throw new Error('CSRF token missing. Refresh the page and try again.')

      const response = await fetch('/api/power-platform/licensing/payg-guardrails/addon', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ installed: true }),
      })

      const data = await response.json().catch(() => null)
      if (!response.ok) {
        setError(data?.error || 'The add-on could not be installed.')
        return
      }

      setAddon(data.addon)
      setNotice('Pay-as-you-go guardrails add-on installed.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The add-on could not be installed.')
    } finally {
      setAddonBusy(false)
    }
  }

  async function handleUninstall() {
    const confirmed = await confirm({
      title: 'Uninstall the guardrails add-on?',
      description:
        'No guardrail will be evaluated or enforced for this tenant while the add-on is uninstalled — including the scheduled sweep. Saved guardrail configuration is kept, so reinstalling resumes with the same budgets and caps.',
      confirmText: 'Uninstall',
      destructive: true,
    })
    if (!confirmed) return

    setAddonBusy(true)
    setError(null)
    try {
      const csrfToken = await getClientCsrfToken()
      if (!csrfToken) throw new Error('CSRF token missing. Refresh the page and try again.')

      const response = await fetch('/api/power-platform/licensing/payg-guardrails/addon', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ installed: false }),
      })

      const data = await response.json().catch(() => null)
      if (!response.ok) {
        setError(data?.error || 'The add-on could not be uninstalled.')
        return
      }

      setAddon(data.addon)
      setNotice('Pay-as-you-go guardrails add-on uninstalled. No guardrail is being enforced.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The add-on could not be uninstalled.')
    } finally {
      setAddonBusy(false)
    }
  }

  const guardrailByPolicy = useMemo(() => {
    const map = new Map<string, Guardrail>()
    for (const g of guardrails) map.set(g.policyId, g)
    return map
  }, [guardrails])

  const latestByPolicy = useMemo(() => {
    const map = new Map<string, GuardrailEvaluation>()
    for (const e of evaluations) {
      const existing = map.get(e.policyId)
      if (!existing || e.evaluatedAt > existing.evaluatedAt) map.set(e.policyId, e)
    }
    return map
  }, [evaluations])

  async function handleUpload(file: File) {
    if (!importPeriodStart || !importPeriodEnd || importPeriodEnd < importPeriodStart) {
      setError('Enter the original report date range before uploading the CSV.')
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }
    setUploading(true)
    setError(null)
    setNotice(null)
    setEvaluationProblem(null)
    try {
      const csrfToken = await getClientCsrfToken()
      if (!csrfToken) throw new Error('CSRF token missing. Refresh the page and try again.')

      const form = new FormData()
      form.append('file', file)
      form.append('periodStart', importPeriodStart)
      form.append('periodEnd', importPeriodEnd)

      const response = await fetch('/api/power-platform/licensing/payg-guardrails/credit-import', {
        method: 'POST',
        headers: { 'x-csrf-token': csrfToken },
        body: form,
      })

      const data = await response.json().catch(() => null)
      if (!response.ok) {
        setError(data?.error || 'The credit report could not be imported.')
        return
      }

      const warning =
        data.unmappedHeaders?.length > 0
          ? ` ${data.unmappedHeaders.length} column(s) were not recognized and were ignored.`
          : ''
      setNotice(
        `Imported ${numberFormatter.format(data.rowCount)} rows across ${data.environmentCount} environment(s).${warning}`
      )
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The credit report could not be imported.')
    } finally {
      setUploading(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  async function handleEvaluate(policyId: string, dryRun: boolean) {
    setEvaluatingPolicy(policyId)
    setError(null)
    setNotice(null)
    setEvaluationProblem(null)
    try {
      const csrfToken = await getClientCsrfToken()
      if (!csrfToken) throw new Error('CSRF token missing. Refresh the page and try again.')

      const response = await fetch('/api/power-platform/licensing/payg-guardrails/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-csrf-token': csrfToken },
        body: JSON.stringify({ policyId, dryRun }),
      })

      const data = await response.json().catch(() => null)
      if (!response.ok) {
        setError(data?.error || 'The guardrail could not be evaluated.')
        return
      }

      const outcome = describeEvaluationRun(data)
      // Refresh first: loadAll() resets the shared error state, and the
      // evaluation problem lives in its own state so a refresh cannot clear it.
      await loadAll()
      if (outcome.kind === 'problem') setEvaluationProblem(outcome.message)
      else setNotice(outcome.message)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The guardrail could not be evaluated.')
    } finally {
      setEvaluatingPolicy(null)
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col space-y-4 p-4 sm:p-6">
      <PageHeader
        eyebrow="Power Platform"
        title="Pay-as-you-go Guardrails"
        description="Cap pay-as-you-go spend on a billing plan and automatically unlink environments when the cap is reached. Unlinking an environment stops its metered Copilot Studio and AI Builder consumption being billed."
        icon={ShieldExclamationIcon}
        accent="teal"
      />

      {(error || evaluationProblem) && (
        <div
          role="alert"
          className="portal-card rounded-2xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-text)/5 p-4"
        >
          {[error, evaluationProblem].map(
            (message) =>
              message && (
                <p key={message} className="text-(--portal-standard-danger-text) font-medium">
                  {message}
                </p>
              )
          )}
        </div>
      )}

      {addonAccess && <AccessStateNotice state={addonAccess} onRetry={() => void loadAddon()} />}

      {addon === null ? (
        addonAccess ? null : (
          <p className="text-sm text-(--portal-standard-muted)">
            Checking whether the guardrails add-on is installed…
          </p>
        )
      ) : !addon.installed ? (
        <div className="portal-card rounded-2xl border border-white/10 p-6">
          <div className="flex items-start gap-3">
            <ShieldExclamationIcon
              className="mt-0.5 h-6 w-6 flex-shrink-0 text-portal-accent-teal-fg"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-lg font-semibold text-(--portal-standard-text)">
                This is an optional add-on
              </h2>
              <p className="mt-2 max-w-2xl text-sm text-(--portal-standard-muted)">
                Pay-as-you-go guardrails are not required and are not installed for this tenant.
                Once installed, you can configure a spend cap per billing plan that automatically
                unlinks its environments from the plan &mdash; stopping their metered billing
                &mdash; when Azure cost or Copilot credit usage crosses your threshold. Nothing is
                evaluated or enforced until you install it, and installing does not arm anything by
                itself: each billing plan still needs its own guardrail configured afterward.
              </p>
              {addon.uninstalledAt && (
                <p className="mt-2 text-xs text-(--portal-standard-muted)">
                  Previously uninstalled {new Date(addon.uninstalledAt).toLocaleString()}
                  {addon.uninstalledBy ? ` by ${addon.uninstalledBy}` : ''}. Reinstalling restores
                  any guardrails you had configured before.
                </p>
              )}
              <button
                type="button"
                disabled={addonBusy}
                onClick={() => void handleInstall()}
                className="mt-4 rounded-md border border-portal-accent-teal-border bg-portal-accent-teal-bg px-4 py-2 text-sm font-medium text-portal-accent-teal-fg hover:bg-black/5 disabled:opacity-50"
              >
                {addonBusy ? 'Installing…' : 'Install add-on'}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-(--portal-standard-success-text)/30 bg-(--portal-standard-success-text)/5 px-4 py-2 text-sm">
            <p className="text-(--portal-standard-success-text)">
              Add-on installed
              {addon.installedAt ? ` ${new Date(addon.installedAt).toLocaleDateString()}` : ''}
              {addon.installedBy ? ` by ${addon.installedBy}` : ''}.
            </p>
            <button
              type="button"
              disabled={addonBusy}
              onClick={() => void handleUninstall()}
              className="rounded-md border border-white/10 px-3 py-1 text-xs font-medium text-(--portal-standard-muted) hover:border-white/20 disabled:opacity-50"
            >
              {addonBusy ? 'Working…' : 'Uninstall add-on'}
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
            {notice && (
        <div
          role="status"
          className="portal-card rounded-2xl border border-portal-accent-teal-border bg-portal-accent-teal-bg p-4"
        >
          <p className="text-portal-accent-teal-fg">{notice}</p>
        </div>
      )}

      {/* Credit report import */}
      <section className="portal-card rounded-2xl border border-white/10 p-4 sm:p-6">
        <h2 className="text-lg font-semibold text-(--portal-standard-text)">
          Copilot credit report
        </h2>
        <p className="mt-1 text-sm text-(--portal-standard-muted)">
          Generate a FeatureDetailsPerResource CSV in{' '}
          <Link className="underline" href="/power-platform/copilot-studio/credit-governance?view=reports">Licensing reports</Link>
          {' '}or export a compatible per-agent CSV from the Power Platform admin center, then upload it here.
          Decompress a raw .gz archive first. Both billed and nonbilled credits are required.
          Do not import environment billing reports: their funding categories differ. Imported credits are a snapshot,
          not a live feed; recent reporting data can change. Azure cost data lags 8&ndash;24 hours.
          {' '}Enter the report&apos;s actual inclusive UTC dates. Cross-month or undated imports cannot enforce a current-month budget;
          a shorter current-month report measures only its covered dates, not full month-to-date usage.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <label className="text-sm">Report start (UTC)
            <input type="date" value={importPeriodStart} onChange={event => setImportPeriodStart(event.target.value)}
              disabled={uploading} className="portal-input mt-1 block min-h-11" />
          </label>
          <label className="text-sm">Report end (UTC)
            <input type="date" value={importPeriodEnd} min={importPeriodStart} onChange={event => setImportPeriodEnd(event.target.value)}
              disabled={uploading} className="portal-input mt-1 block min-h-11" />
          </label>
          <a
            href="https://admin.powerplatform.microsoft.com/billing/licenses"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border border-white/10 px-3 py-1.5 text-sm text-portal-accent-teal-fg hover:underline"
          >
            Open admin center
            <ArrowTopRightOnSquareIcon className="h-4 w-4" aria-hidden="true" />
          </a>

          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-portal-accent-teal-border bg-portal-accent-teal-bg px-3 py-1.5 text-sm font-medium text-portal-accent-teal-fg hover:bg-black/5">
            <ArrowDownTrayIcon className="h-4 w-4 rotate-180" aria-hidden="true" />
            {uploading ? 'Importing…' : 'Upload credit CSV'}
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              disabled={uploading || !importPeriodStart || !importPeriodEnd}
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) void handleUpload(file)
              }}
            />
          </label>
        </div>

        {creditImport ? (
          <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <dt className="text-xs text-(--portal-standard-muted)">Imported</dt>
              <dd className="text-sm text-(--portal-standard-text)">
                {new Date(creditImport.importedAt).toLocaleString()}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-(--portal-standard-muted)">Total credits</dt>
              <dd className="text-sm text-(--portal-standard-text)">
                {formatCredits(creditImport.totals.totalCredits)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-(--portal-standard-muted)">Billed credits</dt>
              <dd className="text-sm text-(--portal-standard-text)">
                {formatCredits(creditImport.totals.billedCredits)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-(--portal-standard-muted)">Environments</dt>
              <dd className="text-sm text-(--portal-standard-text)">
                {creditImport.environmentCount}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="mt-4 text-sm text-(--portal-standard-warning-text)">
            No credit report imported yet. Until one is, the credit signal cannot trip and only
            Azure cost is evaluated.
          </p>
        )}

        {creditImport && <p className="mt-3 text-sm text-(--portal-standard-muted)">
          Report coverage: {creditImport.periodStart && creditImport.periodEnd
            ? `${creditImport.periodStart} through ${creditImport.periodEnd} (UTC, inclusive). Totals cover this range only.`
            : 'Unknown. Reimport with the original dates before using credit-budget enforcement.'}
          {' '}Missing environment rows are unavailable, not zero consumption.
        </p>}

        {creditImport && creditImport.unmappedHeaders.length > 0 && (
          <p className="mt-3 flex items-start gap-2 text-sm text-(--portal-standard-warning-text)">
            <ExclamationTriangleIcon className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
            <span>
              {creditImport.unmappedHeaders.length} column(s) in that export were not recognized
              and were ignored: {creditImport.unmappedHeaders.join(', ')}
            </span>
          </p>
        )}
      </section>

      {/* Billing plans */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-(--portal-standard-text)">
          Billing plans
        </h2>

        {plansAccess && <AccessStateNotice state={plansAccess} headingLevel={3} onRetry={() => void loadAll()} />}
        {guardrailsAccess && <AccessStateNotice state={guardrailsAccess} headingLevel={3} onRetry={() => void loadAll()} />}

        {loading ? (
          <p className="text-sm text-(--portal-standard-muted)">Loading billing plans…</p>
        ) : policies.length === 0 ? (
          plansAccess ? null : (
            <p className="text-sm text-(--portal-standard-muted)">
              No billing plans found in this tenant.
            </p>
          )
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {policies.map((policy) => {
              const guardrail = guardrailByPolicy.get(policy.id)
              const latest = latestByPolicy.get(policy.id)
              const { subscriptionId, resourceGroup } = parseInstrument(policy.billingInstrument?.id)

              return (
                <div
                  key={policy.id}
                  className="portal-card rounded-2xl border border-white/10 p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="truncate text-base font-semibold text-(--portal-standard-text)">
                        {policy.name || 'Unnamed plan'}
                      </h3>
                      {resourceGroup && (
                        <p className="truncate text-xs text-(--portal-standard-muted)">
                          {resourceGroup}
                        </p>
                      )}
                    </div>
                    <span
                      className={`flex-shrink-0 rounded-full border px-2 py-1 text-xs font-medium ${
                        guardrail?.enabled
                          ? 'border-(--portal-standard-success-text)/30 bg-(--portal-standard-success-text)/15 text-(--portal-standard-success-text)'
                          : 'border-white/10 bg-white/5 text-(--portal-standard-muted)'
                      }`}
                    >
                      {guardrailsAccess
                        ? 'Not read'
                        : guardrail?.enabled
                          ? guardrail.action === 'unlink'
                            ? 'Armed'
                            : 'Alert only'
                          : 'No guardrail'}
                    </span>
                  </div>

                  {guardrail?.enabled && (
                    <dl className="mt-3 grid grid-cols-3 gap-3 text-sm">
                      <div>
                        <dt className="text-xs text-(--portal-standard-muted)">Budget</dt>
                        <dd className="text-(--portal-standard-text)">
                          {formatMoney(guardrail.budgetAmount ?? null, guardrail.currency)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-(--portal-standard-muted)">Credits</dt>
                        <dd className="text-(--portal-standard-text)">
                          {formatCredits(guardrail.creditBudget ?? null)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-(--portal-standard-muted)">Trips at</dt>
                        <dd className="text-(--portal-standard-text)">
                          {guardrail.thresholdPercent}%
                        </dd>
                      </div>
                    </dl>
                  )}

                  {latest && (
                    <div className="mt-3 border-t border-white/10 pt-3 text-xs">
                      <p className="text-(--portal-standard-muted)">
                        Last checked {new Date(latest.evaluatedAt).toLocaleString()}
                        {latest.dryRun ? ' (preview)' : ''}
                      </p>
                      {latest.policySignals.map((signal) => (
                        <p
                          key={signal.signal}
                          className={
                            signal.breached
                              ? 'text-(--portal-standard-danger-text)'
                              : 'text-(--portal-standard-muted)'
                          }
                        >
                          {signal.signal === 'azureCost' ? 'Azure cost' : 'Copilot credits'}:{' '}
                          {signal.unavailableReason
                            ? signal.unavailableReason
                            : `${
                                signal.signal === 'azureCost'
                                  ? formatMoney(signal.observed, guardrail?.currency)
                                  : formatCredits(signal.observed)
                              } of ${
                                signal.signal === 'azureCost'
                                  ? formatMoney(signal.threshold, guardrail?.currency)
                                  : formatCredits(signal.threshold)
                              }${signal.breached ? ' — breached' : ''}`}
                        </p>
                      ))}
                    </div>
                  )}

                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setEditing(policy)}
                      className="rounded-md border border-white/10 px-3 py-1.5 text-sm text-(--portal-standard-text) hover:border-white/20"
                    >
                      {guardrail ? 'Edit guardrail' : 'Add guardrail'}
                    </button>

                    {guardrail?.enabled && (
                      <button
                        type="button"
                        disabled={evaluatingPolicy === policy.id}
                        onClick={() => void handleEvaluate(policy.id, true)}
                        className="rounded-md border border-portal-accent-teal-border bg-portal-accent-teal-bg px-3 py-1.5 text-sm font-medium text-portal-accent-teal-fg hover:bg-black/5 disabled:opacity-50"
                      >
                        {evaluatingPolicy === policy.id ? 'Checking…' : 'Preview (dry run)'}
                      </button>
                    )}
                  </div>

                  {!subscriptionId && (
                    <p className="mt-3 text-xs text-(--portal-standard-warning-text)">
                      This plan has no Azure subscription on its billing instrument, so the cost
                      signal cannot be evaluated.
                    </p>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>

      <EnvironmentLimitsPanel />
          </div>
        </>
      )}

      <GuardrailModal
        policy={editing}
        existing={editing ? (guardrailByPolicy.get(editing.id) ?? null) : null}
        isOpen={editing !== null}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null)
          void loadAll()
        }}
      />
    </div>
  )
}
