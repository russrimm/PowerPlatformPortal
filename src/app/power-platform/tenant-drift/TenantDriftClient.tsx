'use client'

import {
  ArrowTopRightOnSquareIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  FlagIcon,
  InformationCircleIcon,
  MinusCircleIcon,
  PlusCircleIcon,
} from '@heroicons/react/24/outline'
import { useCallback, useEffect, useMemo, useState } from 'react'

import PageHeader from '@/app/components/PageHeader'
import { AccessStateNotice } from '@/components/ui/access-state'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import {
  accessStateForCause,
  resolveAccessState,
  type AccessCause,
  type AccessState,
} from '@/lib/accessState'
import { readFailureBody } from '@/lib/readFailureBody'
import type {
  DriftChangeKind,
  DriftFinding,
  DriftReport,
  DriftSeverity,
  DriftValue,
  SourceConfidence,
} from '@/lib/power-platform/drift/types'
import { formatAbsoluteDateTime } from '@/lib/time'

const SEVERITY_ORDER: DriftSeverity[] = ['high', 'medium', 'low', 'info']

const SEVERITY_STYLES: Record<DriftSeverity, string> = {
  high: 'border-(--portal-standard-danger-text)/60 bg-(--portal-standard-danger-text)/15 text-(--portal-standard-danger-text)',
  medium: 'border-(--portal-standard-warning-text)/60 bg-(--portal-standard-warning-text)/15 text-(--portal-standard-warning-text)',
  low: 'border-(--portal-standard-info-text)/60 bg-(--portal-standard-info-text)/15 text-(--portal-standard-info-text)',
  info: 'border-(--portal-standard-border)/40 bg-slate-500/15 text-(--portal-standard-text)',
}

const SEVERITY_LABELS: Record<DriftSeverity, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Informational',
}

const CONFIDENCE_COPY: Record<SourceConfidence, { label: string; hint: string }> = {
  documented: {
    label: 'Documented API',
    hint: 'Backed by a generally available, documented Microsoft REST API.',
  },
  preview: {
    label: 'Preview API',
    hint: 'Backed by a preview API. The contract may change without notice.',
  },
  undocumented: {
    label: 'Undocumented API',
    hint: 'Backed by an internal endpoint that Microsoft does not document. Treat results as directional.',
  },
}

async function readError(response: Response): Promise<{ message: string; access: AccessState | null }> {
  const body = await readFailureBody(response)
  const message = typeof body.error === 'string' && body.error ? body.error : `Request failed with HTTP ${response.status}`
  // The cause comes from the server's own flags and codes, never from the status alone.
  return { message, access: resolveAccessState({ status: response.status, body }, { subject: 'the tenant drift report', canRetry: true }) }
}

class DriftRequestError extends Error {
  constructor(message: string, readonly access: AccessState | null) {
    super(message)
  }
}

function formatValue(value: DriftValue | undefined): string {
  if (value === undefined || value === null) return 'not set'
  if (typeof value === 'boolean') return value ? 'on' : 'off'
  if (typeof value === 'number') return value.toLocaleString()
  return value
}

function formatAttribute(attribute: string): string {
  // camelCase → sentence case, so signal definitions stay terse in code but
  // read properly in the table.
  const spaced = attribute.replace(/([A-Z])/g, ' $1').trim()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase()
}

function formatTimestamp(value: string | null): string {
  return formatAbsoluteDateTime(value)
}

function formatRelative(value: string): string {
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return ''
  const diffMs = Date.now() - parsed.getTime()
  if (diffMs < 60_000) return 'just now'
  const minutes = Math.round(diffMs / 60_000)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

function FirstObserved({ finding }: { finding: DriftFinding }) {
  if (!finding.firstObservedAt) {
    return <span className="portal-standard-muted">—</span>
  }

  const absolute = formatTimestamp(finding.firstObservedAt)
  const relative = formatRelative(finding.firstObservedAt)
  const bounded = finding.firstObservedIsUpperBound === true

  return (
    <span
      className="whitespace-nowrap"
      title={
        bounded
          ? `Already present in the oldest snapshot retained, so the change happened on or before ${absolute}.`
          : `First snapshot showing this change was taken ${absolute}. The change itself happened between that snapshot and the one before it.`
      }
    >
      {bounded && <span aria-hidden="true">≤ </span>}
      <span className="sr-only">{bounded ? 'on or before ' : ''}</span>
      {absolute}
      {relative && <span className="portal-standard-muted block text-xs">{relative}</span>}
    </span>
  )
}

function SeverityPill({ severity }: { severity: DriftSeverity }) {
  return (
    <span
      className={`portal-pill inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${SEVERITY_STYLES[severity]}`}
    >
      {SEVERITY_LABELS[severity]}
    </span>
  )
}

function KindIcon({ kind }: { kind: DriftChangeKind }) {
  const shared = 'h-4 w-4 flex-shrink-0'
  if (kind === 'added') {
    return <PlusCircleIcon className={`${shared} text-(--portal-standard-success-text)`} aria-hidden="true" />
  }
  if (kind === 'removed') {
    return <MinusCircleIcon className={`${shared} text-(--portal-standard-danger-text)`} aria-hidden="true" />
  }
  return <FlagIcon className={`${shared} text-(--portal-standard-warning-text)`} aria-hidden="true" />
}

function kindLabel(kind: DriftChangeKind): string {
  if (kind === 'added') return 'Added'
  if (kind === 'removed') return 'Removed'
  return 'Changed'
}

function driftFindingKey(finding: DriftFinding): string {
  return `${finding.key}|${finding.attribute ?? finding.kind}`
}

function baselineText(finding: DriftFinding): string {
  return finding.kind === 'added' ? '—' : formatValue(finding.baselineValue)
}

function currentText(finding: DriftFinding): string {
  if (finding.signal === 'environments' && finding.kind === 'added') {
    const dataverse = finding.details?.hasDataverse === true
      ? 'Yes'
      : finding.details?.hasDataverse === false
        ? 'No'
        : 'Unknown'
    return `Environment type: ${finding.details?.environmentSku ?? 'Unknown'}; Dataverse: ${dataverse}`
  }
  return finding.kind === 'removed' ? '—' : formatValue(finding.currentValue)
}

function driftFindingSearchText(finding: DriftFinding): string {
  return [
    kindLabel(finding.kind),
    finding.label,
    finding.attribute ? formatAttribute(finding.attribute) : '',
    baselineText(finding),
    currentText(finding),
    SEVERITY_LABELS[finding.severity],
  ].join(' ')
}

function observedSortValue(finding: DriftFinding): number | null {
  const time = finding.firstObservedAt ? Date.parse(finding.firstObservedAt) : Number.NaN
  return Number.isNaN(time) ? null : time
}

const DRIFT_COLUMNS: DataTableColumn<DriftFinding>[] = [
  {
    key: 'change',
    header: 'Change',
    cell: (finding) => (
      <span className="inline-flex items-center gap-1.5">
        <KindIcon kind={finding.kind} />
        {kindLabel(finding.kind)}
      </span>
    ),
    exportValue: (finding) => kindLabel(finding.kind),
    sortable: true,
    sortValue: (finding) => kindLabel(finding.kind),
  },
  {
    key: 'item',
    header: 'Item',
    cell: (finding) => <span className="break-words">{finding.label}</span>,
    exportValue: (finding) => finding.label,
    sortable: true,
    sortValue: (finding) => finding.label,
    rowHeader: true,
    disableHiding: true,
  },
  {
    key: 'setting',
    header: 'Setting',
    cell: (finding) => (finding.attribute ? formatAttribute(finding.attribute) : '—'),
    exportValue: (finding) => (finding.attribute ? formatAttribute(finding.attribute) : ''),
    sortable: true,
    sortValue: (finding) => (finding.attribute ? formatAttribute(finding.attribute) : ''),
  },
  {
    key: 'baseline',
    header: 'Baseline',
    cell: baselineText,
    exportValue: baselineText,
  },
  {
    key: 'current',
    header: 'Current',
    cell: (finding) =>
      finding.signal === 'environments' && finding.kind === 'added' ? (
        <dl className="space-y-1">
          <div>
            <dt className="portal-standard-muted text-xs">Environment type</dt>
            <dd className="break-words">{finding.details?.environmentSku ?? 'Unknown'}</dd>
          </div>
          <div>
            <dt className="portal-standard-muted text-xs">Dataverse</dt>
            <dd>
              {finding.details?.hasDataverse === true
                ? 'Yes'
                : finding.details?.hasDataverse === false
                  ? 'No'
                  : 'Unknown'}
            </dd>
          </div>
        </dl>
      ) : (
        currentText(finding)
      ),
    exportValue: currentText,
  },
  {
    key: 'firstObserved',
    header: 'First observed',
    cell: (finding) => <FirstObserved finding={finding} />,
    exportValue: (finding) =>
      finding.firstObservedAt
        ? `${finding.firstObservedIsUpperBound === true ? 'on or before ' : ''}${finding.firstObservedAt}`
        : '',
    sortable: true,
    sortValue: observedSortValue,
  },
  {
    key: 'severity',
    header: 'Severity',
    cell: (finding) => <SeverityPill severity={finding.severity} />,
    exportValue: (finding) => SEVERITY_LABELS[finding.severity],
    sortable: true,
    sortValue: (finding) => SEVERITY_ORDER.indexOf(finding.severity),
  },
]

export default function TenantDriftClient() {
  const [report, setReport] = useState<DriftReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [approving, setApproving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [errorAccess, setErrorAccess] = useState<AccessState | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [severityFilter, setSeverityFilter] = useState<DriftSeverity | 'all'>('all')
  const [baselineLabel, setBaselineLabel] = useState('')

  const loadReport = useCallback(async () => {
    setLoading(true)
    setError(null)
    setErrorAccess(null)
    setStatus(null)
    try {
      const response = await fetch('/api/power-platform/tenant-drift')
      if (!response.ok) {
        const failure = await readError(response)
        throw new DriftRequestError(failure.message, failure.access)
      }
      setReport((await response.json()) as DriftReport)
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : 'Unable to load the tenant drift report'
      )
      setErrorAccess(loadError instanceof DriftRequestError ? loadError.access : null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadReport()
  }, [loadReport])

  const approveBaseline = useCallback(async () => {
    setApproving(true)
    setError(null)
    setErrorAccess(null)
    setStatus(null)
    try {
      // CSRF is injected by the global fetch interceptor in ClientLayout.
      const response = await fetch('/api/power-platform/tenant-drift/baseline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(baselineLabel.trim() ? { label: baselineLabel.trim() } : {}),
      })
      if (!response.ok) {
        const failure = await readError(response)
        throw new DriftRequestError(failure.message, failure.access)
      }
      setBaselineLabel('')
      setStatus('Baseline approved. Drift is now measured against the current state.')
      await loadReport()
    } catch (approveError) {
      setError(
        approveError instanceof Error ? approveError.message : 'Unable to approve the baseline'
      )
      setErrorAccess(approveError instanceof DriftRequestError ? approveError.access : null)
    } finally {
      setApproving(false)
    }
  }, [baselineLabel, loadReport])

  const visibleSignals = useMemo(() => {
    if (!report) return []
    if (severityFilter === 'all') return report.signals
    return report.signals
      .map((signal) => ({
        ...signal,
        findings: signal.findings.filter((finding) => finding.severity === severityFilter),
      }))
      .filter((signal) => signal.findings.length > 0)
  }, [report, severityFilter])

  const unavailableCount = useMemo(
    () => report?.signals.filter((signal) => signal.status !== 'ok').length ?? 0,
    [report]
  )

  // One explanation per distinct cause, so eight signals that all lack consent say so once.
  const unavailableStates = useMemo(() => {
    const byCause = new Map<AccessCause, { scopes: Set<string> }>()
    for (const signal of report?.signals ?? []) {
      if (signal.status === 'ok' || !signal.cause) continue
      const entry = byCause.get(signal.cause) ?? { scopes: new Set<string>() }
      for (const scope of signal.requiredScopes ?? []) entry.scopes.add(scope)
      byCause.set(signal.cause, entry)
    }
    return [...byCause].map(([cause, entry]) =>
      accessStateForCause(
        { cause, requiredScopes: [...entry.scopes] },
        { subject: 'some drift signals', canRetry: true },
      ),
    )
  }, [report])

  return (
    <div className="portal-surface p-4 md:p-6 min-w-0">
      <div className="max-w-[1920px] mx-auto space-y-6">
        <PageHeader
          eyebrow="Power Platform"
          title="Tenant drift report"
          description="Compares live Power Platform state against your approved baseline across allocations, agent limits, billing plans, Dataverse capacity, environments, harness adoption, Azure spend, and Copilot credit consumption."
          icon={FlagIcon}
          accent="amber"
          className="mb-0"
          updatedAt={report?.capturedAt ?? null}
          stale={Boolean(error && report)}
          onRefresh={() => loadReport()}
          refreshing={loading}
        />

        {error && errorAccess && <AccessStateNotice state={errorAccess} onRetry={() => void loadReport()} />}

        {error && !errorAccess && (
          <div
            role="alert"
            className="portal-standard-status portal-standard-status-danger flex items-start gap-2 rounded-lg p-3 text-sm"
          >
            <ExclamationTriangleIcon
              className="portal-standard-status-icon h-5 w-5 flex-shrink-0"
              aria-hidden="true"
            />
            <span>{error}</span>
          </div>
        )}

        {status && (
          <div
            role="status"
            className="portal-standard-status portal-standard-status-success flex items-start gap-2 rounded-lg p-3 text-sm"
          >
            <CheckCircleIcon
              className="portal-standard-status-icon h-5 w-5 flex-shrink-0"
              aria-hidden="true"
            />
            <span>{status}</span>
          </div>
        )}

        {loading && !report && (
          <div className="portal-card rounded-xl p-6" role="status" aria-busy="true">
            <p className="text-sm">
              Collecting live signals across every environment. This can take up to a minute.
            </p>
          </div>
        )}

        {report && (
          <>
            {/* Baseline state ------------------------------------------------ */}
            <section className="portal-card rounded-xl p-5" aria-labelledby="baseline-heading">
              <h2 id="baseline-heading" className="portal-section-title text-lg font-semibold">
                Baseline
              </h2>

              {report.hasBaseline ? (
                <dl className="mt-3 grid gap-4 sm:grid-cols-3">
                  <div>
                    <dt className="portal-standard-eyebrow text-xs">Approved</dt>
                    <dd className="text-sm">{formatTimestamp(report.baselineApprovedAt)}</dd>
                  </div>
                  <div>
                    <dt className="portal-standard-eyebrow text-xs">Approved by</dt>
                    <dd className="text-sm break-words">{report.baselineApprovedBy ?? '—'}</dd>
                  </div>
                  <div>
                    <dt className="portal-standard-eyebrow text-xs">Label</dt>
                    <dd className="text-sm break-words">{report.baselineLabel ?? '—'}</dd>
                  </div>
                </dl>
              ) : (
                <p className="portal-standard-muted mt-2 text-sm">
                  No baseline has been approved yet, so nothing is being compared. Capture the
                  current state once you are satisfied it reflects your intended configuration.
                </p>
              )}

              <div className="mt-4 flex flex-wrap items-end gap-3">
                <div className="min-w-[16rem] flex-1">
                  <label htmlFor="baseline-label" className="portal-standard-eyebrow text-xs">
                    Baseline label (optional)
                  </label>
                  <input
                    id="baseline-label"
                    type="text"
                    value={baselineLabel}
                    onChange={(event) => setBaselineLabel(event.target.value)}
                    maxLength={200}
                    placeholder="e.g. Post-Q3 governance review"
                    className="portal-input portal-standard-input mt-1 w-full rounded-lg px-3 py-2 text-sm"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void approveBaseline()}
                  disabled={approving || loading}
                  className="portal-btn portal-btn-primary portal-btn-sm"
                >
                  {approving
                    ? 'Capturing…'
                    : report.hasBaseline
                      ? 'Re-approve baseline'
                      : 'Approve current state as baseline'}
                </button>
              </div>

              {report.hasBaseline && (
                <p className="portal-standard-muted mt-2 text-xs">
                  Re-approving replaces the baseline with the current state and clears every finding
                  below.
                </p>
              )}
            </section>

            {/* Summary ------------------------------------------------------- */}
            <section aria-labelledby="summary-heading">
              <h2 id="summary-heading" className="sr-only">
                Drift summary
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div className="portal-tile rounded-xl p-4">
                  <p className="portal-standard-eyebrow text-xs">Total findings</p>
                  <p className="mt-1 text-2xl font-semibold">
                    {report.totals.findings.toLocaleString()}
                  </p>
                  <p className="portal-standard-muted mt-1 text-xs">
                    Collected {formatTimestamp(report.capturedAt)}
                  </p>
                </div>
                {SEVERITY_ORDER.map((severity) => (
                  <button
                    key={severity}
                    type="button"
                    onClick={() =>
                      setSeverityFilter((current) => (current === severity ? 'all' : severity))
                    }
                    aria-pressed={severityFilter === severity}
                    className={`portal-tile rounded-xl p-4 text-left transition ${
                      severityFilter === severity ? 'ring-2 ring-sky-400/70' : ''
                    }`}
                  >
                    <p className="portal-standard-eyebrow text-xs">
                      {SEVERITY_LABELS[severity]} severity
                    </p>
                    <p className="mt-1 text-2xl font-semibold">
                      {report.totals[severity].toLocaleString()}
                    </p>
                    <p className="portal-standard-muted mt-1 text-xs">
                      {severityFilter === severity ? 'Filtering — click to clear' : 'Click to filter'}
                    </p>
                  </button>
                ))}
              </div>

              {unavailableCount > 0 && (
                <div className="mt-3 space-y-3">
                  <p className="portal-standard-muted flex items-center gap-2 text-xs">
                    <InformationCircleIcon className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
                    {unavailableCount} signal
                    {unavailableCount === 1 ? '' : 's'} could not be collected. Those sections show why
                    below.
                  </p>
                  {unavailableStates.map((state) => (
                    <AccessStateNotice
                      key={state.cause}
                      state={state}
                      headingLevel={3}
                      onRetry={() => void loadReport()}
                    />
                  ))}
                </div>
              )}
            </section>

            {/* Per-signal ---------------------------------------------------- */}
            <section className="space-y-4" aria-labelledby="signals-heading">
              <h2 id="signals-heading" className="portal-section-title text-lg font-semibold">
                Signals
              </h2>

              <p className="portal-standard-muted flex items-start gap-2 text-xs">
                <InformationCircleIcon className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
                <span>
                  <strong className="font-medium">First observed</strong> is the capture time of the
                  earliest retained snapshot that already showed the change, so the change itself
                  happened between that snapshot and the one before it. A “≤” prefix means the
                  change was already present in the oldest snapshot we retain and may be older still.
                  {report.snapshotCount > 0
                    ? ` ${report.snapshotCount.toLocaleString()} snapshot${
                        report.snapshotCount === 1 ? '' : 's'
                      } retained, back to ${formatTimestamp(report.oldestSnapshotAt)}.`
                    : ' No earlier snapshots are retained yet, so every finding is dated to this capture at best.'}
                </span>
              </p>

              {severityFilter !== 'all' && visibleSignals.length === 0 && (
                <p className="portal-card rounded-xl p-5 text-sm">
                  No {SEVERITY_LABELS[severityFilter].toLowerCase()}-severity findings.
                </p>
              )}

              {visibleSignals.map((signal) => (
                <article key={signal.signal} className="portal-card rounded-xl p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-base font-semibold">{signal.definition.title}</h3>
                      <p className="portal-standard-muted mt-1 max-w-3xl text-sm">
                        {signal.definition.description}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="portal-pill inline-flex items-center rounded-full border px-2 py-0.5 text-[11px]"
                        title={CONFIDENCE_COPY[signal.definition.confidence].hint}
                      >
                        {CONFIDENCE_COPY[signal.definition.confidence].label}
                      </span>
                      <span className="portal-pill inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] capitalize">
                        {signal.definition.cadence}
                      </span>
                      {signal.definition.adminCenterUrl && (
                        <a
                          href={signal.definition.adminCenterUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="portal-btn portal-btn-ghost portal-btn-xs"
                        >
                          Open source
                          <ArrowTopRightOnSquareIcon className="h-3 w-3" aria-hidden="true" />
                          <span className="sr-only"> (opens in a new tab)</span>
                        </a>
                      )}
                    </div>
                  </div>

                  <p className="portal-standard-muted mt-3 text-xs">
                    {signal.currentCount.toLocaleString()} tracked now
                    {signal.baselineCount !== null
                      ? ` · ${signal.baselineCount.toLocaleString()} in baseline`
                      : ' · not in baseline'}
                  </p>

                  {signal.status !== 'ok' && (signal.cause ? (
                    <div role="status" className="portal-severity-surface portal-severity-warning mt-3 p-3 text-sm">
                      <AccessStateNotice
                        variant="compact"
                        state={accessStateForCause(
                          { cause: signal.cause, requiredScopes: signal.requiredScopes },
                          { subject: signal.definition.title.toLowerCase() },
                        )}
                      />
                    </div>
                  ) : (
                    <div
                      role="status"
                      className="portal-standard-status portal-standard-status-warning mt-3 flex items-start gap-2 rounded-lg p-3 text-sm"
                    >
                      <ExclamationTriangleIcon
                        className="portal-standard-status-icon h-5 w-5 flex-shrink-0"
                        aria-hidden="true"
                      />
                      <span>
                        Not collected.
                        {signal.note ? ` ${signal.note}` : ''}
                      </span>
                    </div>
                  ))}

                  {signal.status === 'ok' && signal.note && (
                    <p className="portal-standard-muted mt-2 text-xs">{signal.note}</p>
                  )}

                  {signal.status === 'ok' && signal.findings.length === 0 && (
                    <p className="mt-3 flex items-center gap-2 text-sm">
                      <CheckCircleIcon
                        className="h-4 w-4 flex-shrink-0 text-(--portal-standard-success-text)"
                        aria-hidden="true"
                      />
                      {report.hasBaseline
                        ? 'No drift against the baseline.'
                        : 'Approve a baseline to start tracking drift.'}
                    </p>
                  )}

                  {signal.findings.length > 0 && (
                    <DataTable<DriftFinding>
                      className="mt-4"
                      caption={`Drift findings for ${signal.definition.title}`}
                      columns={DRIFT_COLUMNS}
                      rows={signal.findings}
                      getRowKey={driftFindingKey}
                      state="ready"
                      search={{
                        label: `Search drift findings for ${signal.definition.title}`,
                        labelVisuallyHidden: true,
                        placeholder: 'Search by item, setting, or value',
                        searchValue: driftFindingSearchText,
                      }}
                      filteredEmptyMessage="No loaded drift findings match that search."
                      columnPicker={{ storageKey: `portal360.power-platform.tenant-drift.${signal.signal}.columns` }}
                      exportFileName={`power-platform-tenant-drift-${signal.signal}.csv`}
                    />
                  )}
                </article>
              ))}
            </section>
          </>
        )}
      </div>
    </div>
  )
}
