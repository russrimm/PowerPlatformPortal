'use client'

import { useCallback, useId, useState } from 'react'
import {
  ArrowPathIcon,
  CheckCircleIcon,
  ClipboardDocumentCheckIcon,
  ClipboardDocumentIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  XCircleIcon,
} from '@heroicons/react/24/outline'

import PageHeader from '@/app/components/PageHeader'
import { AccessStateNotice } from '@/components/ui/access-state'
import { portalDocUrl } from '@/lib/portalRepo'
import { AREAS, getSetupVerificationCatalog } from '@/lib/setupVerification/catalog'
import { describeRunFailure, type RunFailure } from '@/lib/setupVerification/failure'
import { describeResult, type ResultTone } from '@/lib/setupVerification/presentation'
import { OVERALL_LABEL, OVERALL_SENTENCE, buildPlainTextSummary, summaryCounts } from '@/lib/setupVerification/summary'
import type {
  OverallResult,
  ProbeResult,
  SetupVerificationCatalogEntry,
  SetupVerificationReport,
} from '@/lib/setupVerification/types'

const TONE_ICON = {
  success: CheckCircleIcon,
  info: InformationCircleIcon,
  warning: ExclamationTriangleIcon,
  danger: XCircleIcon,
} as const

const OVERALL_TONE: Record<OverallResult, ResultTone> = {
  blocked: 'danger',
  attention: 'warning',
  incomplete: 'info',
  passed: 'success',
}

const RISK_LABEL = { 'read-only': 'Read-only', 'async-job': 'Async job', write: 'Writes' } as const

/** The pill always carries a text label, so state is never conveyed by color alone. */
function StatusPill({ label, tone }: { label: string; tone: ResultTone }) {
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

function ChecklistLink({ area, children }: { area?: string; children: string }) {
  return (
    <a
      href={portalDocUrl('LIVE-ACCEPTANCE.md', area)}
      target="_blank"
      rel="noopener noreferrer"
      className="text-sm underline text-(--portal-standard-text)"
    >
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  )
}

function ProbeRow({ result, onRetry }: { result: ProbeResult; onRetry: () => void }) {
  const view = describeResult(result)
  const needsAction = Boolean(view.access ?? view.own)
  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:gap-4" data-probe={result.id} data-status={result.status}>
      <div className="flex items-start justify-between gap-2 sm:w-72 sm:shrink-0">
        <span className="text-sm font-medium text-(--portal-standard-text) break-words">
          {result.label}
          {result.requirement === 'optional' && <span className="text-xs font-normal text-(--portal-standard-muted)"> (optional)</span>}
        </span>
        <StatusPill label={view.statusLabel} tone={view.tone} />
      </div>
      <div className="min-w-0 flex-1 text-sm">
        <p className="text-(--portal-standard-text) break-words">{view.detail}</p>
        {view.storageNote && <p className="mt-1 text-xs text-(--portal-standard-muted) break-words">{view.storageNote}</p>}
        {result.facts.length > 0 && (
          <ul aria-label={`Observations for ${result.label}`} className="mt-1 space-y-0.5 text-xs text-(--portal-standard-muted)">
            {result.facts.map(fact => (
              <li key={fact.label} className="break-words">{fact.label}: {fact.value}</li>
            ))}
          </ul>
        )}
        {result.latencyMs !== null && (
          <p className="mt-1 text-xs text-(--portal-standard-muted)">{Math.round(result.latencyMs)} ms</p>
        )}
        {needsAction && (
          <details className="mt-2">
            <summary className="cursor-pointer text-sm font-medium text-(--portal-standard-text)">What to do</summary>
            <div className="mt-2">
              {view.access ? (
                <AccessStateNotice state={view.access} headingLevel={3} onRetry={onRetry} />
              ) : view.own ? (
                <div className="portal-severity-surface portal-severity-info min-w-0 p-3 text-sm">
                  <p className="break-words"><span className="font-medium">Who can fix this:</span> {view.own.fixerLabel}</p>
                  <p className="mt-1 break-words">{view.own.nextStep}</p>
                </div>
              ) : null}
            </div>
          </details>
        )}
      </div>
    </li>
  )
}

function PendingRow({ entry }: { entry: SetupVerificationCatalogEntry }) {
  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:gap-4" data-probe={entry.id} data-status="not_run">
      <div className="flex items-start justify-between gap-2 sm:w-72 sm:shrink-0">
        <span className="text-sm font-medium text-(--portal-standard-text) break-words">
          {entry.label}
          {entry.requirement === 'optional' && <span className="text-xs font-normal text-(--portal-standard-muted)"> (optional)</span>}
        </span>
        <StatusPill label="Not run" tone="info" />
      </div>
      <p className="min-w-0 flex-1 text-sm text-(--portal-standard-muted) break-words">
        {entry.automated ? 'Not run yet. Choose Run verification.' : 'A manual step. Follow the checklist section.'}
      </p>
    </li>
  )
}

export interface SetupVerificationViewProps {
  report: SetupVerificationReport | null
  running: boolean
  failure: RunFailure | null
  onRun: () => void
}

/** Presentational, so it renders the same on the server in tests and in the browser. */
export function SetupVerificationView({ report, running, failure, onRun }: SetupVerificationViewProps) {
  const catalog = getSetupVerificationCatalog()
  const introId = useId()
  const resultId = useId()
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'manual'>('idle')
  const summaryText = report ? buildPlainTextSummary(report) : ''

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(summaryText)
      setCopyState('copied')
    } catch {
      setCopyState('manual')
    }
  }, [summaryText])

  const rowsFor = (area: string) => report
    ? report.probes.filter(probe => probe.area === area && probe.automated)
    : []
  const pendingFor = (area: string) => catalog.probes.filter(entry => entry.area === area && entry.automated)
  const manualFor = (area: string) => report
    ? report.probes.filter(probe => probe.area === area && !probe.automated)
    : catalog.probes.filter(entry => entry.area === area && !entry.automated)

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        icon={<ClipboardDocumentCheckIcon />}
        accent="cyan"
        eyebrow="Multi-tenant"
        title="Setup verification"
        description="Read-only checks that show which live Microsoft integrations work for your account, and what stops the rest. Requires admin permission."
        actions={
          <>
            <a href="/multi-tenant/admin" className="portal-btn portal-btn-sm portal-btn-ghost">Tenants &amp; roles</a>
            <button type="button" onClick={onRun} disabled={running} aria-busy={running} className="portal-btn portal-btn-sm portal-btn-primary">
              <ArrowPathIcon className={`h-4 w-4 ${running ? 'animate-spin' : ''}`} aria-hidden="true" />
              {running ? 'Running…' : report ? 'Run again' : 'Run verification'}
            </button>
          </>
        }
      />

      <section aria-labelledby={introId} className="portal-card rounded-2xl p-4 mb-4">
        <h2 id={introId} className="text-sm font-semibold text-(--portal-standard-text)">What this does and does not do</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-(--portal-standard-text)">
          <li className="break-words">It uses your own delegated tokens and only read-only calls. It grants no consent, changes no role, writes nothing and never submits a Copilot credit report.</li>
          <li className="break-words">A pass means the check worked just now, for you, in the organization you signed in to. It does not prove the manual steps, other accounts, other roles or other environments.</li>
          <li className="break-words">Nothing here is a live-tenant result until you run it against your tenant and record it in the checklist.</li>
        </ul>
        <p className="mt-3"><ChecklistLink>Open the live acceptance checklist</ChecklistLink></p>
      </section>

      {failure && (
        <div className="mb-4">
          {failure.access
            ? <AccessStateNotice state={failure.access} onRetry={onRun} />
            : <p role="alert" className="portal-severity-surface portal-severity-critical p-4 text-sm break-words">{failure.message}</p>}
        </div>
      )}

      {running && !report && (
        <p role="status" className="mb-4 text-sm text-(--portal-standard-muted)">Running the checks. This can take up to 45 seconds.</p>
      )}

      {report && (
        <section aria-labelledby={resultId} aria-busy={running} className="portal-card rounded-2xl p-4 mb-4">
          <h2 id={resultId} className="text-sm font-semibold text-(--portal-standard-text)">Result</h2>
          <div role="status" aria-live="polite" className="mt-2 flex flex-wrap items-center gap-2">
            <StatusPill label={OVERALL_LABEL[report.summary.overall]} tone={OVERALL_TONE[report.summary.overall]} />
            <span className="text-sm text-(--portal-standard-text) break-words">{OVERALL_SENTENCE[report.summary.overall]}</span>
          </div>
          <p className="mt-1 text-xs text-(--portal-standard-muted) break-words">
            {summaryCounts(report.summary)} · Finished {formatTime(report.finishedAt)} ({(report.durationMs / 1000).toFixed(1)} s)
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => void copy()} className="portal-btn portal-btn-sm portal-btn-secondary">
              <ClipboardDocumentIcon className="h-4 w-4" aria-hidden="true" />
              Copy summary
            </button>
            <span role="status" aria-live="polite" className="text-xs text-(--portal-standard-muted)">
              {copyState === 'copied' && 'Summary copied. It holds no tokens, IDs, names or hosts.'}
              {copyState === 'manual' && 'Your browser blocked copying. Select the text below and copy it.'}
            </span>
          </div>
          <details className="mt-3" open={copyState === 'manual'}>
            <summary className="cursor-pointer text-sm font-medium text-(--portal-standard-text)">Plain-text summary</summary>
            <textarea
              readOnly
              rows={10}
              value={summaryText}
              aria-label="Plain-text summary"
              className="portal-input portal-standard-input mt-2 w-full rounded-lg px-3 py-2 font-mono text-xs"
              onFocus={event => event.currentTarget.select()}
            />
          </details>
        </section>
      )}

      {AREAS.map(area => {
        const rows = rowsFor(area.id)
        const pending = pendingFor(area.id)
        const manual = manualFor(area.id)
        const headingId = `sv-area-${area.id}`
        return (
          <section key={area.id} aria-labelledby={headingId} className="portal-card rounded-2xl p-4 mb-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id={headingId} className="text-sm font-semibold text-(--portal-standard-text) break-words">{area.title}</h2>
              <ChecklistLink area={area.id}>Open checklist section</ChecklistLink>
            </div>
            {(report ? rows.length > 0 : pending.length > 0) && (
              <ul aria-label={`${area.title}: automated checks`} className="mt-2 divide-y divide-(--portal-standard-border)">
                {report
                  ? rows.map(result => <ProbeRow key={result.id} result={result} onRetry={onRun} />)
                  : pending.map(entry => <PendingRow key={entry.id} entry={entry} />)}
              </ul>
            )}
            {manual.length > 0 && (
              <div className="mt-3">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted)">Manual, not run by this page</h3>
                <ul className="mt-1 space-y-1 text-sm text-(--portal-standard-text)">
                  {manual.map(step => {
                    const entry = catalog.probes.find(candidate => candidate.id === step.id)
                    return (
                      <li key={step.id} className="flex flex-wrap items-center gap-2 break-words" data-probe={step.id} data-status="not_run">
                        <StatusPill label="Not run" tone="info" />
                        <span className="min-w-0 break-words">{step.label}</span>
                        {entry && <span className="text-xs text-(--portal-standard-muted)">{RISK_LABEL[entry.risk]}</span>}
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
          </section>
        )
      })}

      <section aria-label="What a run cannot prove" className="portal-card rounded-2xl p-4 mb-4">
        <h2 className="text-sm font-semibold text-(--portal-standard-text)">What a run cannot prove</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-(--portal-standard-muted)">
          {catalog.limits.map(limit => <li key={limit} className="break-words">{limit}</li>)}
        </ul>
      </section>
    </div>
  )
}

export default function SetupVerificationClient() {
  const [report, setReport] = useState<SetupVerificationReport | null>(null)
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState<RunFailure | null>(null)

  const run = useCallback(async () => {
    setRunning(true)
    setFailure(null)
    try {
      const response = await fetch('/api/admin/setup-verification', { method: 'POST', cache: 'no-store' })
      if (response.ok) {
        setReport((await response.json()) as SetupVerificationReport)
      } else {
        const body: unknown = await response.json().catch(() => ({}))
        const retryAfter = Number.parseInt(response.headers.get('Retry-After') ?? '', 10)
        setFailure(describeRunFailure(response.status, body, Number.isFinite(retryAfter) ? retryAfter : null))
      }
    } catch {
      setFailure({ access: null, message: 'The verification could not run. Check the connection and try again.' })
    } finally {
      setRunning(false)
    }
  }, [])

  return <SetupVerificationView report={report} running={running} failure={failure} onRun={() => void run()} />
}
