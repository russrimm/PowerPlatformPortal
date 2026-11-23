'use client'

import type { ReactNode } from 'react'

import { formatAbsoluteDateTime } from '@/lib/time'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import type {
  DeploymentReadiness,
  SolutionDependency,
  SolutionDetails,
  SolutionHistoryEntry,
  SolutionPatchSummary,
  SolutionSection,
} from '@/lib/power-platform/solution-metadata'
import { Callout, Pending, SeverityBadge } from '../../../readiness/components/Severity'

const MUTED = 'text-[color:var(--portal-standard-muted)]'

interface SolutionOverviewProps {
  details: SolutionDetails | null
  loading: boolean
  error: string | null
  readiness: DeploymentReadiness | null
  componentsTruncated: boolean
  dependenciesLoading: boolean
  onRetry: () => void
  onCheckDependencies: () => void
  onOpenHistory: () => void
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className={`text-xs font-medium uppercase tracking-wide ${MUTED}`}>{label}</dt>
      <dd className="mt-0.5 break-words text-sm [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

function Value({ value, mono = false }: { value: ReactNode; mono?: boolean }) {
  if (value === undefined || value === null || value === '') return <span className={MUTED}>Not set</span>
  return mono ? <span className="font-mono text-xs">{value}</span> : <>{value}</>
}

function yesNo(value: boolean | undefined): ReactNode {
  if (value === undefined) return undefined
  return value ? 'Yes' : 'No'
}

function dateValue(value: string | undefined): ReactNode {
  return value ? formatAbsoluteDateTime(value, '') || undefined : undefined
}

function SectionNote({ section, label }: { section: SolutionSection<unknown>; label: string }) {
  if (section.status === 'failed') {
    return (
      <Callout severity="warning" role="status" prefix={`${label} unavailable.`}>
        {section.error ?? `${label} could not be loaded.`}
      </Callout>
    )
  }
  if (section.truncated) {
    return (
      <Callout severity="info" role="status" prefix="Showing the most recent rows only.">
        More {label.toLowerCase()} exist than are listed here.
      </Callout>
    )
  }
  return null
}

function OutcomeBadge({ entry }: { entry: SolutionHistoryEntry }) {
  if (entry.outcome === 'success') return <SeverityBadge severity="ok" label="Succeeded" />
  if (entry.outcome === 'failure') return <SeverityBadge severity="critical" label="Failed" />
  return <SeverityBadge severity="unknown" label="Unknown" />
}

function durationLabel(entry: SolutionHistoryEntry): string {
  const seconds = entry.totalTimeSeconds
  if (seconds === undefined) return '—'
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

const DEPENDENCY_COLUMNS: DataTableColumn<SolutionDependency>[] = [
  {
    key: 'required',
    header: 'Required component',
    className: 'align-top',
    cell: (item) => (
      <>
        <div>{item.requiredComponentTypeLabel ?? 'Unknown type'}</div>
        <div className={`font-mono text-xs ${MUTED}`}>{item.requiredComponentId ?? '—'}</div>
      </>
    ),
    exportValue: (item) => item.requiredComponentId,
  },
  {
    key: 'dependent',
    header: 'Required by',
    className: 'align-top',
    cell: (item) => (
      <>
        <div>{item.dependentComponentTypeLabel ?? 'Unknown type'}</div>
        <div className={`font-mono text-xs ${MUTED}`}>{item.dependentComponentId ?? '—'}</div>
      </>
    ),
    exportValue: (item) => item.dependentComponentId,
  },
  { key: 'dependencyType', header: 'Dependency type', className: 'align-top', cell: (item) => item.dependencyType?.label ?? '—' },
]

const PATCH_COLUMNS: DataTableColumn<SolutionPatchSummary>[] = [
  {
    key: 'patch',
    header: 'Patch',
    cell: (patch) => (
      <>
        <div>{patch.displayName ?? patch.uniqueName ?? patch.id}</div>
        {patch.uniqueName && <div className={`font-mono text-xs ${MUTED}`}>{patch.uniqueName}</div>}
      </>
    ),
    exportValue: (patch) => patch.displayName ?? patch.uniqueName ?? patch.id,
  },
  { key: 'version', header: 'Version', cell: (patch) => patch.version ?? '—' },
  {
    key: 'packageType',
    header: 'Package type',
    cell: (patch) => (patch.isManaged === undefined ? '—' : patch.isManaged ? 'Managed' : 'Unmanaged'),
  },
  { key: 'createdOn', header: 'Created', cell: (patch) => formatAbsoluteDateTime(patch.createdOn, '—') },
]

const HISTORY_COLUMNS: DataTableColumn<SolutionHistoryEntry>[] = [
  {
    key: 'operation',
    header: 'Operation',
    className: 'align-top',
    cell: (entry) => (
      <>
        <div>{entry.operation?.label ?? '—'}</div>
        {entry.suboperation && entry.suboperation.code !== 0 && (
          <div className={`text-xs ${MUTED}`}>{entry.suboperation.label}</div>
        )}
      </>
    ),
  },
  { key: 'version', header: 'Version', className: 'align-top', cell: (entry) => entry.solutionVersion ?? entry.packageVersion ?? '—' },
  {
    key: 'outcome',
    header: 'Outcome',
    className: 'align-top',
    cell: (entry) => (
      <>
        <OutcomeBadge entry={entry} />
        {entry.outcome === 'failure' && entry.exceptionMessage && (
          <div className="mt-1 max-w-prose break-words text-xs [overflow-wrap:anywhere]">{entry.exceptionMessage}</div>
        )}
      </>
    ),
  },
  { key: 'startedOn', header: 'Started', className: 'align-top', cell: (entry) => formatAbsoluteDateTime(entry.startedOn, '—') },
  { key: 'duration', header: 'Duration', className: 'align-top', cell: (entry) => durationLabel(entry) },
]

function DependencyTable({ items }: { items: SolutionDependency[] }) {
  return (
    <DataTable
      caption="Missing dependencies"
      columns={DEPENDENCY_COLUMNS}
      rows={items}
      getRowKey={(item, index) => item.id ?? `${item.requiredComponentId}-${index}`}
    />
  )
}

export default function SolutionOverview({
  details,
  loading,
  error,
  readiness,
  componentsTruncated,
  dependenciesLoading,
  onRetry,
  onCheckDependencies,
  onOpenHistory,
}: SolutionOverviewProps) {
  if (loading && !details) {
    return (
      <section aria-labelledby="solution-overview-heading" className="portal-card rounded-lg p-4">
        <h2 id="solution-overview-heading" className="text-lg font-semibold">Solution details</h2>
        <div className="mt-3"><Pending>Loading solution metadata…</Pending></div>
      </section>
    )
  }

  if (error && !details) {
    return (
      <section aria-labelledby="solution-overview-heading" className="portal-card space-y-3 rounded-lg p-4">
        <h2 id="solution-overview-heading" className="text-lg font-semibold">Solution details</h2>
        <Callout severity="critical" role="alert" prefix="Solution details could not be loaded.">{error}</Callout>
        <button type="button" onClick={onRetry} className="portal-btn portal-btn-secondary">Try again</button>
      </section>
    )
  }

  if (!details) return null

  const { solution, patches, stagedUpgrade, history, dependencies } = details
  const publisher = solution.publisher
  const staged = stagedUpgrade.data
  const missingDependencies = dependencies.status === 'ok' ? dependencies.data ?? [] : null

  return (
    <div className="space-y-6">
      <section aria-labelledby="solution-overview-heading" className="portal-card space-y-4 rounded-lg p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="solution-overview-heading" className="text-lg font-semibold">Solution details</h2>
          <span className={`text-xs ${MUTED}`}>Read {formatAbsoluteDateTime(details.generatedAt, '')}</span>
        </div>

        {details.metadataLimited && (
          <Callout severity="warning" role="status" prefix="Some details are not shown.">
            This environment did not accept the full list of solution columns, so only the core details are available.
          </Callout>
        )}
        {error && <Callout severity="warning" role="status" prefix="The last refresh failed.">{error}</Callout>}

        <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(15rem,100%),1fr))] gap-x-6 gap-y-4">
          <Field label="Display name"><Value value={solution.displayName} /></Field>
          <Field label="Unique name"><Value value={solution.uniqueName} mono /></Field>
          <Field label="Version"><Value value={solution.version} /></Field>
          <Field label="Package type">
            <Value value={solution.isManaged === undefined ? undefined : solution.isManaged ? 'Managed' : 'Unmanaged'} />
          </Field>
          <Field label="Solution kind">
            {solution.isPatch
              ? <>Patch of {solution.parentSolution?.displayName ?? solution.parentSolution?.uniqueName ?? 'a parent solution'}
                  {solution.parentSolution?.version ? ` (v${solution.parentSolution.version})` : ''}</>
              : 'Base solution'}
          </Field>
          <Field label="Solution type"><Value value={solution.solutionType?.label} /></Field>
          <Field label="Publisher">
            <Value value={publisher?.displayName ?? publisher?.uniqueName} />
            {publisher?.isReadOnly && <span className={`ml-2 text-xs ${MUTED}`}>(created by a managed solution)</span>}
          </Field>
          <Field label="Publisher prefix">
            <Value
              value={publisher?.prefix
                ? `${publisher.prefix}${publisher.optionValuePrefix === undefined ? '' : ` · option value prefix ${publisher.optionValuePrefix}`}`
                : undefined}
            />
          </Field>
          <Field label="Created">
            <Value value={dateValue(solution.createdOn)} />
            {solution.createdBy?.name && <span className={`block text-xs ${MUTED}`}>by {solution.createdBy.name}</span>}
          </Field>
          <Field label="Last modified">
            <Value value={dateValue(solution.modifiedOn)} />
            {solution.modifiedBy?.name && <span className={`block text-xs ${MUTED}`}>by {solution.modifiedBy.name}</span>}
          </Field>
          <Field label="Installed"><Value value={dateValue(solution.installedOn)} /></Field>
          <Field label="Last updated"><Value value={dateValue(solution.updatedOn)} /></Field>
          <Field label="Visible outside the platform"><Value value={yesNo(solution.isVisible)} /></Field>
          <Field label="Managed by API"><Value value={yesNo(solution.isApiManaged)} /></Field>
          <Field label="Source control">
            <Value
              value={solution.sourceControl.enabled === undefined
                ? undefined
                : solution.sourceControl.enabled
                  ? `Enabled${solution.sourceControl.syncStatusLabel ? ` · ${solution.sourceControl.syncStatusLabel}` : ''}`
                  : 'Not enabled'}
            />
          </Field>
          <Field label="Package version"><Value value={solution.solutionPackageVersion} /></Field>
          <Field label="Template suffix"><Value value={solution.templateSuffix} /></Field>
          <Field label="Signature thumbprint"><Value value={solution.signatureThumbprint} mono /></Field>
          <Field label="Pending upgrade information"><Value value={solution.hasUpgradeInfo ? 'Present' : 'None'} /></Field>
          <Field label="Solution ID"><Value value={solution.solutionId} mono /></Field>
        </dl>

        {solution.description && (
          <div>
            <h3 className={`text-xs font-medium uppercase tracking-wide ${MUTED}`}>Description</h3>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">{solution.description}</p>
          </div>
        )}
        {publisher?.description && (
          <div>
            <h3 className={`text-xs font-medium uppercase tracking-wide ${MUTED}`}>Publisher description</h3>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere]">{publisher.description}</p>
          </div>
        )}
      </section>

      <section aria-labelledby="solution-lineage-heading" className="portal-card space-y-3 rounded-lg p-4">
        <h2 id="solution-lineage-heading" className="text-lg font-semibold">Patches and staged upgrade</h2>
        {staged ? (
          <Callout severity="info" role="status" prefix="A staged upgrade is waiting.">
            The holding solution {staged.uniqueName}{staged.version ? ` (v${staged.version})` : ''} was imported
            {staged.createdOn ? ` on ${formatAbsoluteDateTime(staged.createdOn, '')}` : ''}. Open Solution ALM and apply
            the staged upgrade to replace this solution with it.
          </Callout>
        ) : stagedUpgrade.status === 'failed' ? (
          <SectionNote section={stagedUpgrade} label="Staged upgrade" />
        ) : (
          <p className={`text-sm ${MUTED}`}>No staged upgrade is waiting for this solution.</p>
        )}

        <SectionNote section={patches} label="Patches" />
        {patches.status === 'ok' && (patches.data?.length ?? 0) === 0 && (
          <p className={`text-sm ${MUTED}`}>
            {solution.isPatch ? 'This solution is a patch, so it has no patches of its own.' : 'No patches have been created from this solution.'}
          </p>
        )}
        {patches.status === 'ok' && (patches.data?.length ?? 0) > 0 && (
          <DataTable
            caption="Patches of this solution"
            columns={PATCH_COLUMNS}
            rows={patches.data ?? []}
            getRowKey={(patch) => patch.id}
          />
        )}
      </section>

      <section aria-labelledby="solution-readiness-heading" className="portal-card space-y-3 rounded-lg p-4">
        <h2 id="solution-readiness-heading" className="text-lg font-semibold">Deployment readiness</h2>
        {componentsTruncated && (
          <Callout severity="warning" role="status" prefix="The component list is incomplete.">
            This solution has more components than could be read, so the checks below cover only the components loaded.
          </Callout>
        )}
        {!readiness ? (
          <Pending>Waiting for the component list…</Pending>
        ) : (
          <ul className="space-y-2 text-sm">
            <li className="flex flex-wrap items-center gap-2">
              {readiness.environmentVariablesMissingValue > 0
                ? <SeverityBadge severity="warning" label="Needs attention" />
                : <SeverityBadge severity="ok" label="Ready" />}
              <span>
                {readiness.environmentVariablesTotal === 0
                  ? 'No environment variables in this solution.'
                  : `${readiness.environmentVariablesMissingValue} of ${readiness.environmentVariablesTotal} environment variables have no current or default value.`}
              </span>
            </li>
            <li className="flex flex-wrap items-center gap-2">
              {readiness.connectionReferencesUnbound > 0
                ? <SeverityBadge severity="warning" label="Needs attention" />
                : <SeverityBadge severity="ok" label="Ready" />}
              <span>
                {readiness.connectionReferencesTotal === 0
                  ? 'No connection references in this solution.'
                  : `${readiness.connectionReferencesUnbound} of ${readiness.connectionReferencesTotal} connection references have no bound connection.`}
              </span>
            </li>
            {(readiness.unresolvedComponents > 0 || readiness.categoriesWithFailedLookups > 0) && (
              <li className="flex flex-wrap items-center gap-2">
                <SeverityBadge severity="unknown" label="Not fully checked" />
                <span>
                  {readiness.unresolvedComponents} components show only an ID
                  {readiness.categoriesWithFailedLookups > 0
                    ? `; the name lookup failed for ${readiness.categoriesWithFailedLookups} component types.`
                    : '.'}
                </span>
              </li>
            )}
          </ul>
        )}
      </section>

      <section aria-labelledby="solution-dependencies-heading" className="portal-card space-y-3 rounded-lg p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="solution-dependencies-heading" className="text-lg font-semibold">Missing dependencies</h2>
          <button
            type="button"
            onClick={onCheckDependencies}
            disabled={dependenciesLoading}
            className="portal-btn portal-btn-secondary"
          >
            {dependenciesLoading ? 'Checking…' : dependencies.status === 'skipped' ? 'Check dependencies' : 'Check again'}
          </button>
        </div>
        {dependenciesLoading && <Pending>Checking required components. Large solutions can take a minute.</Pending>}
        {dependencies.status === 'skipped' && !dependenciesLoading && (
          <p className={`text-sm ${MUTED}`}>
            Dependencies are checked on request because the check can be slow. It lists components this solution needs
            that are neither in it nor in a solution it depends on.
          </p>
        )}
        <SectionNote section={dependencies} label="Dependencies" />
        {missingDependencies && missingDependencies.length === 0 && (
          <p className="flex items-center gap-2 text-sm"><SeverityBadge severity="ok" label="None missing" />
            <span>Every required component is included or provided by another solution.</span></p>
        )}
        {missingDependencies && missingDependencies.length > 0 && <DependencyTable items={missingDependencies} />}
      </section>

      <section aria-labelledby="solution-history-heading" className="portal-card space-y-3 rounded-lg p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="solution-history-heading" className="text-lg font-semibold">Recent history</h2>
          <button type="button" onClick={onOpenHistory} className="portal-btn portal-btn-secondary">Open full history</button>
        </div>
        <SectionNote section={history} label="Solution history" />
        {history.status === 'ok' && (history.data?.length ?? 0) === 0 && (
          <p className={`text-sm ${MUTED}`}>No import, export or upgrade history is recorded for this solution.</p>
        )}
        {history.status === 'ok' && (history.data?.length ?? 0) > 0 && (
          <DataTable
            caption="Recent solution history"
            columns={HISTORY_COLUMNS}
            rows={history.data ?? []}
            getRowKey={(entry) => entry.id}
          />
        )}
      </section>
    </div>
  )
}
