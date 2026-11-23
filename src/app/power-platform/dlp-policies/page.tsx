'use client'

import { useEffect, useMemo, useState } from 'react'
import { ShieldCheckIcon } from '@heroicons/react/24/outline'

import ActiveTenantLabel from '@/app/components/ActiveTenantLabel'
import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn, type DataTableState } from '@/components/ui/data-table'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useApiData } from '@/lib/apiClient'
import { formatEnumLabel } from '@/lib/formatLabel'
import { formatAbsoluteDateTime } from '@/lib/time'
import ConnectorGroupColumns, { classificationLabel } from './components/ConnectorGroupColumns'

interface PolicyDefinition {
  displayName?: string
  defaultConnectorsClassification?: string
  connectorGroups?: ConnectorGroup[]
  environments?: PolicyEnvironment[]
}

interface DlpPolicy {
  id?: string
  policyId?: string
  name?: string
  displayName?: string
  description?: string
  enforcementTier?: string
  environmentType?: string
  createdTime?: string
  lastModifiedTime?: string
  connectorGroups?: ConnectorGroup[]
  policyDefinition?: PolicyDefinition
  environments?: PolicyEnvironment[]
}

interface AdminPolicyDefinition {
  name?: string
  id?: string
  type?: string
  properties?: AdminPolicyProperties
  error?: string
}

interface AdminPolicyProperties {
  displayName?: string
  defaultConnectorsClassification?: string
  connectorGroups?: AdminConnectorGroup[]
  environments?: AdminEnvironment[]
  environmentType?: string
  createdBy?: AdminPrincipal
  createdTime?: string
  lastModifiedBy?: AdminPrincipal
  lastModifiedTime?: string
  etag?: string
}

interface AdminConnectorGroup {
  classification?: string
  connectors?: AdminConnector[]
}

interface AdminConnector {
  id?: string
  name?: string
  type?: string
}

interface AdminEnvironment {
  id?: string
  name?: string
  type?: string
}

interface AdminPrincipal {
  displayName?: string
  id?: string
  email?: string
  type?: string
}

interface ConnectorGroup {
  classification?: string
  connectors?: Connector[]
}

interface Connector {
  id?: string
  name?: string
  type?: string
}

interface ConnectorConfiguration {
  connectorId?: string
  connectorName?: string
  endpointRules?: EndpointRule[]
  [key: string]: unknown
}

interface EndpointRule {
  order?: number
  behavior?: string
  endpoint?: string
}

interface PolicyEnvironment {
  id?: string
  name?: string
  type?: string
}

interface DlpPoliciesResponse {
  value?: DlpPolicy[]
  error?: string
  complete?: boolean
  nextLink?: string | null
}

function rowKey(policy: DlpPolicy, index: number): string {
  return policy.id || policy.policyId || policy.name || policy.displayName || `row-${index}`
}

function policyTitle(policy: DlpPolicy): string {
  return policy.displayName || policy.name || policy.id || 'Unnamed policy'
}

function formatDate(value?: string): string {
  return formatAbsoluteDateTime(value)
}

function tierLabel(value?: string): string {
  return formatEnumLabel(value, { Block: 'Block', Audit: 'Audit', None: 'None' }, 'N/A')
}

function tierBadge(value?: string) {
  const tier = value ?? ''
  const tone = tier === 'Block'
    ? 'portal-standard-status-danger'
    : tier === 'Audit'
      ? 'portal-standard-status-warning'
      : 'portal-standard-status-success'
  return <span className={`portal-standard-status ${tone}`}>{tierLabel(value)}</span>
}

function policySearchValue(policy: DlpPolicy): string {
  return [
    policy.displayName,
    policy.name,
    policy.description,
    policy.enforcementTier,
    policy.environmentType,
    policy.id,
    policy.policyId,
  ].filter(Boolean).join(' ')
}

export default function PowerPlatformDlpPoliciesPage() {
  const { data, error: fetchError, isLoading, isValidating, mutate } = useApiData<DlpPoliciesResponse>('/api/power-platform/dlp-policies', {
    dedupingInterval: 60000,
  })

  const [tierFilter, setTierFilter] = useState('All')
  const [selectedPolicy, setSelectedPolicy] = useState<DlpPolicy | null>(null)
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)

  const selectedPolicyId = selectedPolicy?.id || selectedPolicy?.policyId
  const selectedPolicyName = selectedPolicy?.name || selectedPolicyId
  const { data: policyDetail, error: detailError, isLoading: detailLoading } = useApiData<DlpPolicy>(
    selectedPolicyId ? `/api/power-platform/dlp-policies/${encodeURIComponent(selectedPolicyId)}` : null,
    { dedupingInterval: 300000 }
  )
  const { data: connectorConfigs, error: connectorError, isLoading: connectorLoading } = useApiData<{ value?: ConnectorConfiguration[] }>(
    selectedPolicyId ? `/api/power-platform/dlp-policies/${encodeURIComponent(selectedPolicyId)}/connector-configurations` : null,
    { dedupingInterval: 300000 }
  )
  const { data: adminDefinition, error: adminError, isLoading: adminLoading } = useApiData<AdminPolicyDefinition>(
    selectedPolicyName ? `/api/power-platform/dlp-policies/${encodeURIComponent(selectedPolicyName)}/admin-definition` : null,
    { dedupingInterval: 300000 }
  )

  const policies = useMemo(() => Array.isArray(data?.value) ? data.value : [], [data])
  const tiers = useMemo(() => ['All', ...Array.from(new Set(policies.map(p => p.enforcementTier).filter((tier): tier is string => Boolean(tier))))], [policies])
  const tierFiltered = useMemo(
    () => tierFilter === 'All' ? policies : policies.filter((policy) => policy.enforcementTier === tierFilter),
    [policies, tierFilter],
  )
  const error = fetchError ? (fetchError.message || 'Failed to load policies') : data?.error ?? null

  useEffect(() => {
    if (!data || isLoading) return
    const timer = window.setTimeout(() => setUpdatedAt(new Date()), 0)
    return () => window.clearTimeout(timer)
  }, [data, isLoading])

  const tableState: DataTableState = isLoading
    ? 'loading'
    : error
      ? data ? (tierFiltered.length ? 'ready' : 'empty') : 'error'
      : tierFiltered.length
        ? 'ready'
        : 'empty'

  const columns: DataTableColumn<DlpPolicy>[] = [
    {
      key: 'name',
      header: 'Name',
      rowHeader: true,
      sortable: true,
      sortValue: policyTitle,
      exportValue: policyTitle,
      className: 'min-w-[18rem] text-left',
      cell: (policy) => (
        <button
          type="button"
          className="font-medium text-left underline underline-offset-2 [overflow-wrap:anywhere]"
          onClick={() => setSelectedPolicy(policy)}
        >
          {policyTitle(policy)}
        </button>
      ),
    },
    {
      key: 'tier',
      header: 'Tier',
      sortable: true,
      sortValue: (policy) => tierLabel(policy.enforcementTier),
      exportValue: (policy) => tierLabel(policy.enforcementTier),
      cell: (policy) => tierBadge(policy.enforcementTier),
    },
    {
      key: 'environmentType',
      header: 'Environment type',
      label: 'Environment type',
      sortable: true,
      sortValue: (policy) => formatEnumLabel(policy.environmentType, undefined, 'All'),
      exportValue: (policy) => formatEnumLabel(policy.environmentType, undefined, 'All'),
      cell: (policy) => formatEnumLabel(policy.environmentType, undefined, 'All'),
    },
    {
      key: 'created',
      header: 'Created',
      sortable: true,
      sortValue: (policy) => policy.createdTime ? new Date(policy.createdTime) : null,
      exportValue: (policy) => formatDate(policy.createdTime),
      className: 'whitespace-nowrap',
      cell: (policy) => formatDate(policy.createdTime),
    },
    {
      key: 'modified',
      header: 'Modified',
      sortable: true,
      sortValue: (policy) => policy.lastModifiedTime ? new Date(policy.lastModifiedTime) : null,
      exportValue: (policy) => formatDate(policy.lastModifiedTime),
      className: 'whitespace-nowrap',
      cell: (policy) => formatDate(policy.lastModifiedTime),
    },
    {
      key: 'actions',
      header: 'Actions',
      headerVisuallyHidden: true,
      exportable: false,
      disableHiding: true,
      cell: (policy) => (
        <button type="button" className="portal-btn portal-btn-secondary portal-btn-xs" onClick={() => setSelectedPolicy(policy)}>
          Details
        </button>
      ),
    },
  ]

  const effectiveGroups =
    (policyDetail?.connectorGroups?.length ? policyDetail.connectorGroups : undefined) ??
    (policyDetail?.policyDefinition?.connectorGroups?.length ? policyDetail.policyDefinition.connectorGroups : undefined) ??
    (selectedPolicy?.connectorGroups?.length ? selectedPolicy.connectorGroups : undefined) ??
    (selectedPolicy?.policyDefinition?.connectorGroups?.length ? selectedPolicy.policyDefinition.connectorGroups : undefined) ??
    []
  const defaultClassification =
    policyDetail?.policyDefinition?.defaultConnectorsClassification ??
    selectedPolicy?.policyDefinition?.defaultConnectorsClassification

  return (
    <div className="space-y-6 p-4 min-w-0">
      <PageHeader
        eyebrow="Power Platform"
        title="Power Platform DLP policies"
        description="Review data loss prevention policies, enforcement tiers, connector groups, and endpoint rules."
        icon={ShieldCheckIcon}
        accent="purple"
        scope={<ActiveTenantLabel suffix="Power Platform tenant" />}
        updatedAt={updatedAt}
        stale={Boolean(error && data)}
        refreshing={isValidating}
        onRefresh={() => mutate()}
      />

      <DataTable<DlpPolicy>
        caption="Power Platform DLP policies"
        columns={columns}
        rows={tierFiltered}
        getRowKey={rowKey}
        state={tableState}
        errorMessage={error ?? 'Unable to load DLP policies.'}
        emptyMessage={tierFilter === 'All' ? 'No DLP policies were returned.' : `No DLP policies use the ${tierLabel(tierFilter)} tier.`}
        filteredEmptyMessage="No loaded DLP policies match that search."
        onRetry={() => { void mutate() }}
        toolbar={
          <div className="flex min-w-[12rem] flex-col gap-1">
            <label htmlFor="dlp-tier-filter" className="text-sm font-medium">Enforcement tier</label>
            <select
              id="dlp-tier-filter"
              value={tierFilter}
              onChange={(event) => setTierFilter(event.target.value)}
              className="portal-input min-h-10"
            >
              {tiers.map(tier => <option key={tier} value={tier}>{tier === 'All' ? 'All tiers' : tierLabel(tier)}</option>)}
            </select>
          </div>
        }
        search={{
          label: 'Search loaded DLP policies',
          placeholder: 'Search by name, description, tier, or environment',
          searchValue: policySearchValue,
        }}
        defaultSort={{ key: 'name', direction: 'asc' }}
        columnPicker={{ storageKey: 'portal360.power-platform.dlp-policies.columns' }}
        exportFileName="power-platform-dlp-policies.csv"
        stickyHeader
        truncation={{
          complete: data?.complete ?? (data?.nextLink ? false : undefined),
          shownCount: policies.length,
          noun: 'DLP policies',
          action: 'Narrow the tier or search filters to review a smaller subset.',
        }}
      />

      <Dialog open={selectedPolicy !== null} onOpenChange={(open) => { if (!open) setSelectedPolicy(null) }}>
        <DialogContent placement="right" className="max-w-3xl">
          {selectedPolicy && (
            <>
              <DialogHeader>
                <DialogTitle>{policyTitle(selectedPolicy)}</DialogTitle>
                <DialogDescription className="font-mono text-xs [overflow-wrap:anywhere]">
                  {selectedPolicyId ?? 'DLP policy details'}
                </DialogDescription>
              </DialogHeader>
              <DialogBody>
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="font-medium">Enforcement tier</dt>
              <dd className="mt-1">{tierBadge(selectedPolicy.enforcementTier)}</dd>
            </div>
            <div>
              <dt className="font-medium">Environment type</dt>
              <dd className="mt-1 portal-standard-muted">{formatEnumLabel(selectedPolicy.environmentType, undefined, 'All')}</dd>
            </div>
            <div>
              <dt className="font-medium">Created</dt>
              <dd className="mt-1 portal-standard-muted">{formatDate(selectedPolicy.createdTime)}</dd>
            </div>
            <div>
              <dt className="font-medium">Modified</dt>
              <dd className="mt-1 portal-standard-muted">{formatDate(selectedPolicy.lastModifiedTime)}</dd>
            </div>
            {selectedPolicy.description && (
              <div className="sm:col-span-2">
                <dt className="font-medium">Description</dt>
                <dd className="mt-1 portal-standard-muted">{selectedPolicy.description}</dd>
              </div>
            )}
          </dl>

          <div className="mt-6 space-y-6">
            <section aria-labelledby="dlp-connector-groups">
              <h3 id="dlp-connector-groups" className="mb-2 text-sm font-semibold">
                Connector groups {detailLoading ? <span className="portal-standard-muted font-normal">· Loading…</span> : null}
              </h3>
              {!detailLoading && detailError && (
                <p role="alert" className="mb-2 text-sm text-(--portal-standard-danger-text)">
                  Could not load the full policy details: {detailError.message || 'request failed'}. Groups below come from the policy list and can be incomplete.
                </p>
              )}
              {!detailLoading && (
                <ConnectorGroupColumns
                  groups={effectiveGroups}
                  defaultClassification={defaultClassification}
                  emptyMessage="No connector groups returned by the v1 policy API. See the policy definition section for admin API classification data."
                />
              )}
            </section>

            <section aria-labelledby="dlp-connector-configurations">
              <h3 id="dlp-connector-configurations" className="mb-2 text-sm font-semibold">
                Connector configurations {connectorLoading ? <span className="portal-standard-muted font-normal">· Loading…</span> : null}
              </h3>
              {!connectorLoading && connectorError ? (
                <p role="alert" className="text-sm text-(--portal-standard-danger-text)">
                  Could not load connector configurations: {connectorError.message || 'request failed'}.
                </p>
              ) : !connectorLoading && (!connectorConfigs?.value || connectorConfigs.value.length === 0) ? (
                <p className="text-sm portal-standard-muted">No connector configurations found for this policy.</p>
              ) : (
                <div className="space-y-3">
                  {(connectorConfigs?.value ?? []).map((cfg, index) => (
                    <div key={cfg.connectorId ?? index} className="rounded-lg border border-[var(--portal-standard-border)] p-3">
                      <p className="text-sm font-medium">{cfg.connectorName || cfg.connectorId || `Connector ${index + 1}`}</p>
                      {cfg.connectorId && <p className="mt-1 font-mono text-xs portal-standard-muted [overflow-wrap:anywhere]">{cfg.connectorId}</p>}
                      {cfg.endpointRules?.length ? (
                        <ul className="mt-2 space-y-1 text-xs">
                          {cfg.endpointRules.map((rule, ruleIndex) => (
                            <li key={`${rule.endpoint ?? 'endpoint'}-${ruleIndex}`} className="flex flex-wrap items-center gap-2">
                              <span className="portal-badge portal-badge-neutral">{formatEnumLabel(rule.behavior, undefined, '?')}</span>
                              <span className="font-mono [overflow-wrap:anywhere]">{rule.endpoint || '(all)'}</span>
                              {rule.order !== undefined && <span className="portal-standard-muted">#{rule.order}</span>}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-2 text-xs portal-standard-muted">No endpoint rules defined.</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section aria-labelledby="dlp-policy-definition">
              <h3 id="dlp-policy-definition" className="mb-2 text-sm font-semibold">
                Policy definition <span className="portal-standard-muted font-normal">(2016-11-01 admin API)</span>
                {adminLoading ? <span className="portal-standard-muted font-normal"> · Loading…</span> : null}
              </h3>
              {adminError && !adminLoading ? (
                <p role="alert" className="text-sm text-(--portal-standard-danger-text)">
                  Could not load the admin policy definition: {adminError.message || 'request failed'}.
                </p>
              ) : adminDefinition?.error ? (
                <p className="text-sm portal-standard-muted">{adminDefinition.error}</p>
              ) : adminDefinition?.properties ? (
                <div className="space-y-4">
                  <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
                    {adminDefinition.properties.defaultConnectorsClassification && (
                      <div>
                        <dt className="font-medium">Default classification</dt>
                        <dd className="mt-1 portal-standard-muted">
                          {classificationLabel(adminDefinition.properties.defaultConnectorsClassification)}
                        </dd>
                      </div>
                    )}
                    {adminDefinition.properties.environmentType && (
                      <div>
                        <dt className="font-medium">Environment type</dt>
                        <dd className="mt-1 portal-standard-muted">{formatEnumLabel(adminDefinition.properties.environmentType)}</dd>
                      </div>
                    )}
                    {adminDefinition.properties.createdBy?.displayName && (
                      <div>
                        <dt className="font-medium">Created by</dt>
                        <dd className="mt-1 portal-standard-muted">{adminDefinition.properties.createdBy.displayName}</dd>
                      </div>
                    )}
                    {adminDefinition.properties.lastModifiedBy?.displayName && (
                      <div>
                        <dt className="font-medium">Last modified by</dt>
                        <dd className="mt-1 portal-standard-muted">{adminDefinition.properties.lastModifiedBy.displayName}</dd>
                      </div>
                    )}
                  </dl>

                  {adminDefinition.properties.connectorGroups?.length ? (
                    <ConnectorGroupColumns
                      groups={adminDefinition.properties.connectorGroups}
                      defaultClassification={adminDefinition.properties.defaultConnectorsClassification}
                    />
                  ) : null}

                  {adminDefinition.properties.environments?.length ? (
                    <div>
                      <p className="mb-2 text-xs font-semibold">Scoped environments</p>
                      <ul className="flex flex-wrap gap-2">
                        {adminDefinition.properties.environments.map((env, index) => (
                          <li key={env.id ?? env.name ?? index} className="portal-badge portal-badge-neutral">
                            {env.name || env.id}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : !adminLoading ? (
                <p className="text-sm portal-standard-muted">No admin policy definition available.</p>
              ) : null}
            </section>
          </div>
              </DialogBody>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
