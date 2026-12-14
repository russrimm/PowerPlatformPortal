'use client'

import {
  ArrowDownTrayIcon,
  ExclamationTriangleIcon,
  InformationCircleIcon,
  ShieldExclamationIcon,
} from '@heroicons/react/24/outline'
import { useMemo, useState } from 'react'

import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn, type DataTableSort } from '@/components/ui/data-table'
import { useApiData } from '@/lib/apiClient'
import { csvSafeCell } from '@/lib/exportUtils'

import ResourceImpactModal from './components/ResourceImpactModal'
import {
  RESOURCE_TYPE_LABEL,
  type DlpPolicyListItem,
  type ImpactResponse,
  type ResourceImpact,
} from './types'

const PAGE_SIZE = 100

const SCOPE_LABEL: Record<ImpactResponse['policy']['scope'], string> = {
  AllEnvironments: 'All environments',
  OnlyEnvironments: 'Only the listed environments',
  ExceptEnvironments: 'All environments except the listed ones',
}

function Tile({
  label,
  value,
  hint,
  tone = 'default',
}: {
  label: string
  value: number | string
  hint?: string
  tone?: 'default' | 'danger' | 'warning'
}) {
  const toneClass =
    tone === 'danger'
      ? 'border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg)'
      : tone === 'warning'
        ? 'border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg)'
        : 'border-(--portal-standard-border) bg-(--portal-standard-panel)'

  return (
    <div className={`rounded-lg border p-4 ${toneClass}`}>
      <p className="text-xs uppercase tracking-wide text-(--portal-standard-muted)">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-(--portal-standard-text)">{value}</p>
      {hint && <p className="mt-1 text-xs text-(--portal-standard-muted)">{hint}</p>}
    </div>
  )
}

function reasonText(impact: ResourceImpact): string {
  return [impact.classic.reason, ...impact.granular.reasons, impact.acp.reason].filter(Boolean).join(' | ')
}

const IMPACT_SORT: Record<string, (impact: ResourceImpact) => string | number> = {
  resource: (impact) => impact.resourceName,
  type: (impact) => RESOURCE_TYPE_LABEL[impact.resourceType],
  environment: (impact) => impact.environmentName ?? impact.environmentId,
  connectors: (impact) => impact.connectors.length,
  impact: (impact) => (impact.impacted ? impact.impactSources.join(' + ') : 'Compliant'),
  reason: reasonText,
}

function toCsv(results: ResourceImpact[]): string {
  const header = [
    'Environment',
    'Type',
    'Name',
    'Owner',
    'State',
    'Impacted',
    'Impact sources',
    'Data policy reason',
    'Action/endpoint reason',
    'ACP reason',
    'Connectors',
    'Relies on default group',
    'Exempt',
  ]

  const rows = results.map((impact) =>
    [
      impact.environmentName ?? impact.environmentId,
      RESOURCE_TYPE_LABEL[impact.resourceType],
      impact.resourceName,
      impact.owner ?? '',
      impact.state ?? '',
      impact.impacted ? 'Yes' : 'No',
      impact.impactSources.join(' + '),
      impact.classic.reason,
      impact.granular.reasons.join(' | '),
      impact.acp.reason,
      impact.connectors.map((connector) => connector.displayName).join('; '),
      impact.reliesOnDefaultGroup ? 'Yes' : 'No',
      impact.exempt ? 'Yes' : 'No',
    ]
      .map(csvSafeCell)
      .join(',')
  )

  return [header.map(csvSafeCell).join(','), ...rows].join('\r\n')
}

export default function DlpImpactClient() {
  const [policyName, setPolicyName] = useState('')
  const [includeCompliant, setIncludeCompliant] = useState(false)
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<ResourceImpact | null>(null)
  const [page, setPage] = useState(1)
  const [sort, setSort] = useState<DataTableSort | null>(null)

  const {
    data: policiesData,
    error: policiesError,
    isLoading: policiesLoading,
  } = useApiData<{
    value?: DlpPolicyListItem[]
  }>('/api/power-platform/dlp-policies', { dedupingInterval: 300000 })

  const policies = useMemo(
    () => (policiesData?.value ?? []).filter((policy) => policy.name),
    [policiesData]
  )

  const endpoint = policyName
    ? `/api/power-platform/dlp-impact?policyName=${encodeURIComponent(policyName)}&includeCompliant=${includeCompliant}`
    : null

  const { data, error, isLoading, isValidating, mutate } = useApiData<ImpactResponse>(endpoint, {
    dedupingInterval: 60000,
    revalidateOnFocus: false,
  })

  const filtered = useMemo(() => {
    const results = data?.results ?? []
    const term = search.trim().toLowerCase()
    if (!term) return results
    return results.filter(
      (impact) =>
        impact.resourceName.toLowerCase().includes(term) ||
        (impact.owner ?? '').toLowerCase().includes(term) ||
        (impact.environmentName ?? '').toLowerCase().includes(term) ||
        impact.connectors.some((connector) => connector.displayName.toLowerCase().includes(term))
    )
  }, [data, search])

  // Sorting spans every filtered row, not just the current page.
  const visible = useMemo(() => {
    const getValue = sort ? IMPACT_SORT[sort.key] : undefined
    if (!sort || !getValue) return filtered
    const direction = sort.direction === 'asc' ? 1 : -1
    return filtered
      .map((row, index) => ({ row, index }))
      .sort((left, right) => {
        const a = getValue(left.row)
        const b = getValue(right.row)
        const result =
          typeof a === 'number' && typeof b === 'number'
            ? a - b
            : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })
        return result * direction || left.index - right.index
      })
      .map((entry) => entry.row)
  }, [filtered, sort])

  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const pageRows = useMemo(
    () => visible.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [visible, currentPage]
  )

  const handleExport = () => {
    if (!data?.results.length) return
    const blob = new Blob([toCsv(data.results)], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `dlp-impact-${data.policy.displayName.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  const summary = data?.summary

  const columns: DataTableColumn<ResourceImpact>[] = [
    {
      key: 'resource',
      header: 'Resource',
      cell: (impact) => (
        <>
          <button
            type="button"
            onClick={() => setSelected(impact)}
            className="text-left font-medium text-(--portal-standard-info-text) hover:underline"
          >
            {impact.resourceName}
          </button>
          {impact.owner && <p className="text-xs text-(--portal-standard-muted)">{impact.owner}</p>}
        </>
      ),
      sortable: true,
      rowHeader: true,
    },
    {
      key: 'type',
      header: 'Type',
      cell: (impact) => RESOURCE_TYPE_LABEL[impact.resourceType],
      sortable: true,
    },
    {
      key: 'environment',
      header: 'Environment',
      cell: (impact) => impact.environmentName ?? impact.environmentId,
      sortable: true,
    },
    {
      key: 'connectors',
      header: 'Connectors',
      cell: (impact) => (
        <>
          {impact.connectors.length}
          {impact.reliesOnDefaultGroup && (
            <span
              className="ml-2 inline-flex rounded-full border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) px-2 py-0.5 text-xs text-(--portal-standard-warning-text)"
              title="At least one connector is classified by the policy default group"
            >
              default group
            </span>
          )}
        </>
      ),
      sortable: true,
    },
    {
      key: 'impact',
      header: 'Impact',
      cell: (impact) =>
        impact.impacted ? (
          <span className="inline-flex rounded-full border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) px-2 py-0.5 text-xs font-medium text-(--portal-standard-danger-text)">
            {impact.impactSources.join(' + ')}
          </span>
        ) : (
          <span className="text-xs text-(--portal-standard-muted)">Compliant</span>
        ),
      sortable: true,
    },
    {
      key: 'reason',
      header: 'Reason',
      cell: (impact) => <div className="max-w-md">{reasonText(impact) || '—'}</div>,
      sortable: true,
    },
  ]

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <PageHeader
        eyebrow="Power Platform"
        title="DLP impact analysis"
        description="Pick a data policy to see which apps and flows it would break, across the environments it actually applies to. Connectors the policy does not list are evaluated against its default group, which is where most impact reports under-count."
        icon={ShieldExclamationIcon}
        accent="rose"
        className="mb-0"
        onRefresh={policyName ? () => mutate() : undefined}
        refreshing={isLoading || isValidating}
        actions={
          <button
            type="button"
            onClick={handleExport}
            disabled={!data?.results.length}
            className="portal-btn portal-btn-secondary portal-btn-sm"
          >
            <ArrowDownTrayIcon className="h-4 w-4" aria-hidden="true" />
            Export CSV
          </button>
        }
      />

      <div className="portal-card space-y-4 p-4">
        <div className="flex flex-wrap items-end gap-4">
          <div className="min-w-[18rem] flex-1">
            <label
              htmlFor="dlp-policy"
              className="block text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted)"
            >
              Data policy
            </label>
            <select
              id="dlp-policy"
              className="portal-input mt-1 w-full"
              value={policyName}
              onChange={(event) => {
                setPolicyName(event.target.value)
                setSelected(null)
                setPage(1)
              }}
              disabled={policiesLoading}
            >
              <option value="">
                {policiesLoading ? 'Loading policies…' : 'Select a policy to analyze'}
              </option>
              {policies.map((policy) => (
                <option key={policy.name} value={policy.name}>
                  {policy.displayName ?? policy.name}
                </option>
              ))}
            </select>
            {policiesError && (
              <p role="alert" className="mt-1 text-xs text-(--portal-standard-danger-text)">
                Data policies could not be loaded, so none can be selected. Reload the page to try
                again.
              </p>
            )}
            {!policiesError && !policiesLoading && policies.length === 0 && (
              <p className="mt-1 text-xs text-(--portal-standard-muted)">
                No data policies were found in this tenant.
              </p>
            )}
          </div>

          <div className="min-w-[14rem] flex-1">
            <label
              htmlFor="dlp-search"
              className="block text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted)"
            >
              Filter results
            </label>
            <input
              id="dlp-search"
              type="search"
              className="portal-input mt-1 w-full"
              placeholder="Name, owner, environment, connector"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                setPage(1)
              }}
            />
          </div>

          <label className="flex items-center gap-2 pb-2 text-sm text-(--portal-standard-text)">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={includeCompliant}
              onChange={(event) => {
                setIncludeCompliant(event.target.checked)
                setPage(1)
              }}
            />
            Include compliant resources
          </label>
        </div>

        {data && (
          <div className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-surface) p-3 text-sm">
            <p className="text-(--portal-standard-text)">
              <span className="font-medium">Scope:</span> {SCOPE_LABEL[data.policy.scope]}
              {data.policy.scopedEnvironmentIds.length > 0 &&
                ` (${data.policy.scopedEnvironmentIds.length} listed)`}
              {' · '}
              <span className="font-medium">Default group for unlisted connectors:</span>{' '}
              {data.policy.defaultClassificationLabel}
              {' · '}
              <span className="font-medium">Classified:</span>{' '}
              {data.policy.classifiedConnectorCounts.business} Business,{' '}
              {data.policy.classifiedConnectorCounts.nonBusiness} Non-Business,{' '}
              {data.policy.classifiedConnectorCounts.blocked} Blocked
            </p>
            <p className="mt-2 text-(--portal-standard-muted)" data-testid="dlp-app-coverage">
              <span className="font-medium">Apps evaluated:</span> canvas apps and code apps from the Power Apps admin
              app list. Model-driven apps rarely call connectors directly, and managed and App Builder apps are not
              returned by that list, so they are not evaluated here.
            </p>
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-4 text-sm text-(--portal-standard-danger-text)">
          Could not run the impact analysis. Check that you have Power Platform administrator rights
          and try again.
        </div>
      )}

      {data && data.warnings.length > 0 && (
        <div className="rounded-lg border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) p-4">
          <p className="flex items-center gap-2 text-sm font-medium text-(--portal-standard-warning-text)">
            <ExclamationTriangleIcon className="h-5 w-5" />
            Partial results
          </p>
          <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-(--portal-standard-warning-text)">
            {data.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {summary && (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
          <Tile
            label="Impacted"
            value={summary.impactedResources}
            hint={`of ${summary.evaluatedResources} evaluated`}
            tone={summary.impactedResources > 0 ? 'danger' : 'default'}
          />
          <Tile label="By data policy" value={summary.impactedByDlp} />
          <Tile label="By action / endpoint rules" value={summary.impactedByGranularDlp} />
          <Tile label="By ACP" value={summary.impactedByAcp} />
          <Tile
            label="Only via default group"
            value={summary.impactedViaDefaultGroup}
            hint="Missed by scripts that ignore the default group"
            tone={summary.impactedViaDefaultGroup > 0 ? 'warning' : 'default'}
          />
          <Tile
            label="Exempt"
            value={summary.exemptResources}
            hint="Excluded from the verdict"
          />
        </div>
      )}

      {isLoading && policyName && (
        <div
          role="status"
          aria-busy="true"
          className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) p-6"
        >
          <p className="text-sm text-(--portal-standard-muted)">
            Analyzing environments, apps and flows…
          </p>
          <span className="sr-only">Loading impact analysis results</span>
        </div>
      )}

      {!policyName && !isLoading && (
        <div className="flex items-start gap-3 rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) p-6 text-sm text-(--portal-standard-muted)">
          <InformationCircleIcon className="h-5 w-5 shrink-0 text-(--portal-standard-info-text)" />
          <p>
            Select a data policy above to start. Analysis is read-only and runs entirely with your
            own delegated permissions — nothing is changed in the tenant.
          </p>
        </div>
      )}

      {data && !isLoading && (
        <DataTable<ResourceImpact>
          caption="Resources affected by the selected data policy"
          columns={columns}
          rows={pageRows}
          getRowKey={(impact) => `${impact.environmentId}:${impact.resourceId}`}
          state={visible.length === 0 ? 'empty' : 'ready'}
          emptyMessage={
            data.results.length === 0
              ? 'No resources are impacted by this policy.'
              : 'No resources match the current filter.'
          }
          sort={sort}
          onSortChange={(next) => { setSort(next); setPage(1) }}
          pagination={{
            page: currentPage,
            pageSize: PAGE_SIZE,
            totalItems: visible.length,
            onPageChange: setPage,
          }}
        />
      )}

      <ResourceImpactModal
        impact={selected}
        isOpen={selected !== null}
        onClose={() => setSelected(null)}
      />
    </div>
  )
}
