'use client'

import {
  ArrowTopRightOnSquareIcon,
  ExclamationTriangleIcon,
  ShieldCheckIcon,
} from '@heroicons/react/24/outline'
import { useMemo, useState } from 'react'

import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn, type DataTableState } from '@/components/ui/data-table'
import { useApiData } from '@/lib/apiClient'

interface AcpSummary {
  policyId?: string
  policyName?: string
  scopeType: 'Environment' | 'EnvironmentGroup' | 'Tenant'
  allowedConnectorCount: number
}

interface DlpSummary {
  id?: string
  displayName?: string
  environmentType?: string
}

interface EnvironmentPolicy {
  id: string
  displayName: string
  type?: string
  environmentGroupId?: string
  acp: AcpSummary | null
  dlpPolicies: DlpSummary[]
}

interface EnvironmentPoliciesResponse {
  environments: EnvironmentPolicy[]
  summary: {
    totalEnvironments: number
    environmentsWithAcp: number
    environmentsWithoutAcp: number
    environmentsWithDlp: number
    environmentsWithoutDlp: number
    totalAcpPolicies: number
    totalDlpPolicies: number
  }
  errors: string[]
}

const ACP_SCOPE_LABEL: Record<AcpSummary['scopeType'], string> = {
  Environment: 'Direct',
  EnvironmentGroup: 'Via group',
  Tenant: 'Tenant-wide',
}

function SummaryTile({
  label,
  value,
  hint,
  tone = 'default',
}: {
  label: string
  value: number | string
  hint?: string
  tone?: 'default' | 'warning'
}) {
  return (
    <div
      className={`rounded-lg border p-4 ${
        tone === 'warning'
          ? 'border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg)'
          : 'border-(--portal-standard-border) bg-(--portal-standard-panel)'
      }`}
    >
      <p className="text-xs uppercase tracking-wide text-(--portal-standard-muted)">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-(--portal-standard-text)">{value}</p>
      {hint && <p className="mt-1 text-xs text-(--portal-standard-muted)">{hint}</p>}
    </div>
  )
}

export default function EnvironmentPoliciesPage() {
  const [onlyGaps, setOnlyGaps] = useState(false)

  const { data, error, isLoading, mutate } = useApiData<EnvironmentPoliciesResponse>(
    '/api/power-platform/governance/environment-policies',
    { dedupingInterval: 60000 }
  )

  const environments = useMemo(() => data?.environments ?? [], [data])

  const visibleEnvironments = useMemo(
    () => (onlyGaps ? environments.filter((env) => !env.acp || env.dlpPolicies.length === 0) : environments),
    [environments, onlyGaps],
  )

  const tableState: DataTableState = isLoading && !data ? 'loading'
    : error && !data ? 'error'
      : visibleEnvironments.length === 0 ? 'empty'
        : 'ready'

  const columns: DataTableColumn<EnvironmentPolicy>[] = [
    {
      key: 'environment',
      header: 'Environment',
      cell: (env) => (
        <>
          <div className="font-medium text-(--portal-standard-text)">{env.displayName}</div>
          <div className="font-mono text-[10px] text-(--portal-standard-muted)">{env.id}</div>
        </>
      ),
      exportValue: (env) => `${env.displayName} (${env.id})`,
      sortable: true,
      sortValue: (env) => env.displayName,
      rowHeader: true,
      disableHiding: true,
    },
    {
      key: 'type',
      header: 'Type',
      cell: (env) => env.type || '—',
      exportValue: (env) => env.type ?? '',
      sortable: true,
      sortValue: (env) => env.type ?? '',
    },
    {
      key: 'acp',
      header: 'Advanced Connector Policy',
      cell: (env) =>
        env.acp ? (
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-(--portal-standard-info-bg) px-2 py-0.5 text-xs font-medium text-(--portal-standard-info-text)">
              {env.acp.policyName || env.acp.policyId || 'ACP policy'}
            </span>
            <p className="mt-1 text-xs text-(--portal-standard-muted)">
              {ACP_SCOPE_LABEL[env.acp.scopeType]} • {env.acp.allowedConnectorCount} allowed
              connector{env.acp.allowedConnectorCount === 1 ? '' : 's'}
            </p>
          </div>
        ) : (
          <span className="text-xs text-(--portal-standard-warning-text)">No ACP applied</span>
        ),
      exportValue: (env) => (env.acp ? env.acp.policyName || env.acp.policyId || 'ACP policy' : 'No ACP applied'),
      sortable: true,
      sortValue: (env) => (env.acp ? env.acp.policyName || env.acp.policyId || 'ACP policy' : ''),
    },
    {
      key: 'dlp',
      header: 'DLP Policies',
      cell: (env) =>
        env.dlpPolicies.length === 0 ? (
          <span className="text-xs text-(--portal-standard-warning-text)">No DLP policy applied</span>
        ) : (
          <ul className="space-y-1">
            {env.dlpPolicies.map((policy) => (
              <li key={policy.id ?? policy.displayName}>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-portal-accent-indigo-bg px-2 py-0.5 text-xs font-medium text-portal-accent-indigo-fg">
                  {policy.displayName || policy.id || 'DLP policy'}
                </span>
                <span className="ml-1.5 text-[10px] text-(--portal-standard-muted)">
                  {policy.environmentType || 'AllEnvironments'}
                </span>
              </li>
            ))}
          </ul>
        ),
      exportValue: (env) =>
        env.dlpPolicies.length === 0
          ? 'No DLP policy applied'
          : env.dlpPolicies.map((policy) => policy.displayName || policy.id || 'DLP policy').join('; '),
      sortable: true,
      sortValue: (env) => env.dlpPolicies.length,
    },
  ]

  const summary = data?.summary

  return (
    <div className="p-6 space-y-6">
      <PageHeader
        eyebrow="Power Platform"
        title="Environment governance policies"
        description="Every environment in the tenant with the Advanced Connector Policy (ACP) in effect and the Data Loss Prevention (DLP) policies that apply to it, resolved from api.powerplatform.com and the Power Platform admin API."
        icon={ShieldCheckIcon}
        accent="blue"
        onRefresh={() => mutate()}
        refreshing={isLoading}
        className="!mb-0"
      />

      {error && (
        <div className="rounded-md border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) px-4 py-3 text-sm text-(--portal-standard-danger-text)">
          Failed to load environment governance policies: {error instanceof Error ? error.message : 'Unknown error'}
        </div>
      )}

      {(data?.errors?.length ?? 0) > 0 && (
        <div className="rounded-md border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) px-4 py-3 text-sm text-(--portal-standard-warning-text)">
          <p className="flex items-center gap-2 font-medium">
            <ExclamationTriangleIcon className="h-4 w-4" />
            Some data could not be loaded
          </p>
          <ul className="mt-1 list-disc pl-6 space-y-0.5 text-xs">
            {data?.errors.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </div>
      )}

      {summary && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <SummaryTile label="Environments" value={summary.totalEnvironments} />
          <SummaryTile
            label="With an ACP applied"
            value={summary.environmentsWithAcp}
            hint={`${summary.environmentsWithoutAcp} with no ACP`}
            tone={summary.environmentsWithoutAcp > 0 ? 'warning' : 'default'}
          />
          <SummaryTile
            label="With a DLP policy applied"
            value={summary.environmentsWithDlp}
            hint={`${summary.environmentsWithoutDlp} with no DLP`}
            tone={summary.environmentsWithoutDlp > 0 ? 'warning' : 'default'}
          />
          <SummaryTile
            label="Policies in tenant"
            value={`${summary.totalAcpPolicies} ACP / ${summary.totalDlpPolicies} DLP`}
          />
        </div>
      )}

      <DataTable<EnvironmentPolicy>
        caption="Environment policies"
        columns={columns}
        rows={visibleEnvironments}
        getRowKey={(env) => env.id}
        state={tableState}
        errorMessage="Environments could not be loaded, so none are shown. Use Refresh to try again."
        emptyMessage={
          environments.length === 0
            ? 'No environments were returned for this tenant.'
            : 'No environments match the current filter. Clear the filter to see all environments.'
        }
        filteredEmptyMessage="No environments or policies match that search."
        onRetry={() => { void mutate() }}
        toolbar={
          <label className="flex min-h-10 items-center gap-2 text-xs text-(--portal-standard-muted)">
            <input
              type="checkbox"
              checked={onlyGaps}
              onChange={(event) => setOnlyGaps(event.target.checked)}
              className="rounded border-(--portal-standard-border)"
            />
            Show only environments missing an ACP or DLP policy
          </label>
        }
        search={{
          label: 'Search environments or policies',
          placeholder: 'Search environments or policies…',
          searchValue: (env) =>
            [
              env.displayName,
              env.id,
              env.acp?.policyName,
              ...env.dlpPolicies.map((policy) => policy.displayName),
            ].filter(Boolean).join(' '),
        }}
        columnPicker={{ storageKey: 'portal360.power-platform.environment-policies.columns' }}
        exportFileName="power-platform-environment-policies.csv"
      />

      <div className="flex flex-wrap gap-4 text-xs text-(--portal-standard-muted)">
        <a
          href="/power-platform/governance/advanced-connector-policies"
          className="inline-flex items-center gap-1 text-(--portal-standard-info-text) hover:underline"
        >
          Manage advanced connector policies
          <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
        </a>
        <a
          href="/power-platform/dlp-policies"
          className="inline-flex items-center gap-1 text-(--portal-standard-info-text) hover:underline"
        >
          Manage DLP policies
          <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" />
        </a>
      </div>
    </div>
  )
}
