'use client'

import PageHeader from '@/app/components/PageHeader'
import {
  ArrowTopRightOnSquareIcon,
  DocumentDuplicateIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
  ShieldCheckIcon,
} from '@heroicons/react/24/outline'
import { useCallback, useMemo, useState } from 'react'

import AcpPolicyDetail from '@/components/power-platform/acp/AcpPolicyDetail'
import CopyAcpDialog from '@/components/power-platform/acp/CopyAcpDialog'
import RemoveAcpDialog from '@/components/power-platform/acp/RemoveAcpDialog'
import { removeAcpAssignment } from '@/components/power-platform/acp/assignmentApi'
import type { AcpAssignment, AcpPolicy, AcpResponse } from '@/components/power-platform/acp/types'
import { useApiData } from '@/lib/apiClient'
import type { AcpRemoveTarget } from '@/lib/power-platform/acpRemove'

const LEARN_URL =
  'https://learn.microsoft.com/en-us/power-platform/admin/programmability-tutorial-manage-advanced-connector-policies'

interface Environment {
  name: string
  properties?: { displayName?: string }
}

interface EnvironmentsResponse {
  value?: Environment[]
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

export default function AdvancedConnectorPoliciesPage() {
  const [search, setSearch] = useState('')
  const [showNonAcp, setShowNonAcp] = useState(false)
  const [selectedPolicyId, setSelectedPolicyId] = useState<string | null>(null)
  const [copyOpen, setCopyOpen] = useState(false)
  const [removeAcp, setRemoveAcp] = useState<{ target: AcpRemoveTarget; label: string } | null>(null)
  const [removeAcpOpen, setRemoveAcpOpen] = useState(false)
  const { data, error, isLoading, isValidating, mutate } = useApiData<AcpResponse>(
    '/api/power-platform/governance/advanced-connector-policies',
    { dedupingInterval: 60000 }
  )

  const { data: environmentsData } = useApiData<EnvironmentsResponse>(
    '/api/power-platform/environments',
    { dedupingInterval: 300000 }
  )

  const environmentNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const environment of environmentsData?.value ?? []) {
      const displayName = environment.properties?.displayName
      if (environment.name && displayName) map.set(environment.name.toLowerCase(), displayName)
    }
    return map
  }, [environmentsData])

  const policies = useMemo(() => data?.policies ?? [], [data])

  const visiblePolicies = useMemo(() => {
    const term = search.trim().toLowerCase()
    return policies.filter((policy) => {
      if (!showNonAcp && !policy.isAdvancedConnectorPolicy) return false
      if (!term) return true
      if (policy.name?.toLowerCase().includes(term)) return true
      if (policy.id?.toLowerCase().includes(term)) return true
      return (policy.connectorManagement?.allowedConnectors ?? []).some((connector) =>
        connector.connectorName.toLowerCase().includes(term)
      )
    })
  }, [policies, search, showNonAcp])

  const selectedPolicy: AcpPolicy | null = useMemo(() => {
    if (visiblePolicies.length === 0) return null
    return (
      visiblePolicies.find((policy) => policy.id === selectedPolicyId) ?? visiblePolicies[0] ?? null
    )
  }, [visiblePolicies, selectedPolicyId])

  const summary = data?.summary

  const selectedPolicyIdForRemoval = selectedPolicy?.id
  const handleRemoveAssignment = useCallback(
    async (assignment: AcpAssignment) => {
      const policyId = assignment.policyId ?? selectedPolicyIdForRemoval
      if (!policyId) throw new Error('Policy ID is unavailable — cannot remove this assignment.')
      await removeAcpAssignment(policyId, assignment)
      await mutate()
    },
    [selectedPolicyIdForRemoval, mutate]
  )

  const handleRemoveAcp = useCallback(
    (assignment: AcpAssignment) => {
      if (!assignment.scopeId) return
      const name = assignment.scopeName ?? environmentNames.get(assignment.scopeId.toLowerCase())
      const label = name ?? assignment.scopeId
      setRemoveAcp(
        assignment.scopeType === 'EnvironmentGroup'
          ? { target: { kind: 'group', groupId: assignment.scopeId }, label }
          : { target: { kind: 'environment', environmentId: assignment.scopeId }, label }
      )
      setRemoveAcpOpen(true)
    },
    [environmentNames]
  )

  return (
    <div className="p-4 sm:p-6 space-y-6">
      <div>
        <PageHeader
          eyebrow="Power Platform"
          title="Advanced connector policies"
          description={
            <>
              Advanced connector policies (ACP) are rule-based policies containing a{' '}
              <code className="font-mono text-xs">ConnectorManagement</code> rule set. The rule set
              holds an allowlist of connectors, actions and connection types. Any connector that is
              not on the list is blocked in the environments the policy is assigned to.
            </>
          }
          icon={ShieldCheckIcon}
          accent="blue"
          className="mb-2"
          onRefresh={() => mutate()}
          refreshing={isLoading || isValidating}
          actions={
            <button
              type="button"
              onClick={() => setCopyOpen(true)}
              className="portal-btn portal-btn-secondary portal-btn-sm"
            >
              <DocumentDuplicateIcon className="h-4 w-4" aria-hidden="true" />
              Copy between groups
            </button>
          }
        />
        <a
          href={LEARN_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-(--portal-standard-info-text) hover:underline"
        >
          Manage advanced connector policies programmatically
          <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </div>

      <CopyAcpDialog
        open={copyOpen}
        onOpenChange={setCopyOpen}
        onCopied={async () => {
          await mutate()
        }}
      />

      <RemoveAcpDialog
        open={removeAcpOpen}
        onOpenChange={setRemoveAcpOpen}
        target={removeAcp?.target ?? null}
        targetLabel={removeAcp?.label ?? ''}
        onRemoved={async () => {
          await mutate()
        }}
      />

      {error && (
        <div className="rounded-md border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) px-4 py-3 text-sm text-(--portal-standard-danger-text)">
          Failed to load advanced connector policies: {error instanceof Error ? error.message : 'Unknown error'}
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
          <SummaryTile
            label="ACP policies"
            value={summary.acpPolicyCount}
            hint={`${summary.totalPolicies} rule-based policies in total`}
          />
          <SummaryTile
            label="Allowed connectors"
            value={summary.distinctAllowedConnectorCount}
            hint="Distinct connectors across all ACP allowlists"
          />
          <SummaryTile
            label="Action-restricted entries"
            value={summary.restrictedActionConnectorCount}
            hint={`${summary.restrictedConnectionTypeConnectorCount} restrict connection types`}
          />
          <SummaryTile
            label="Assigned scopes"
            value={`${summary.coveredEnvironmentCount} env / ${summary.coveredEnvironmentGroupCount} groups`}
            hint={
              summary.unassignedAcpPolicyCount > 0
                ? `${summary.unassignedAcpPolicyCount} ACP policies are not assigned anywhere`
                : 'Every ACP policy is assigned'
            }
            tone={summary.unassignedAcpPolicyCount > 0 ? 'warning' : 'default'}
          />
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="xl:col-span-1 space-y-3">
          <div className="relative">
            <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-(--portal-standard-muted)" />
            <input
              aria-label="Search policies or connectors"
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search policies or connectors…"
              className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) py-2 pl-9 pr-3 text-sm text-(--portal-standard-text)"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-(--portal-standard-muted)">
            <input
              type="checkbox"
              checked={showNonAcp}
              onChange={(event) => setShowNonAcp(event.target.checked)}
              className="rounded border-(--portal-standard-border)"
            />
            Include rule-based policies without a ConnectorManagement rule set
          </label>

          {isLoading && !data ? (
            <div className="space-y-2">
              {[0, 1, 2].map((index) => (
                <div
                  key={index}
                  className="h-20 animate-pulse rounded-lg bg-(--portal-standard-surface)"
                />
              ))}
            </div>
          ) : visiblePolicies.length === 0 ? (
            <p className="rounded-lg border border-(--portal-standard-border) px-4 py-6 text-center text-sm text-(--portal-standard-muted)">
              {error && !data
                ? 'Policies could not be loaded, so none are shown. Use Refresh to try again.'
                : policies.length > 0
                  ? 'No policies match the current search or filter. Clear them to see all policies.'
                  : 'No advanced connector policies found in this tenant.'}
            </p>
          ) : (
            <ul className="space-y-2">
              {visiblePolicies.map((policy) => {
                const isSelected = selectedPolicy?.id === policy.id
                const connectorCount = policy.connectorManagement?.allowedConnectors.length ?? 0
                return (
                  <li key={policy.id ?? policy.name}>
                    <button
                      type="button"
                      onClick={() => setSelectedPolicyId(policy.id ?? null)}
                      aria-pressed={isSelected}
                      className={`w-full rounded-lg border px-3 py-2.5 text-left transition ${
                        isSelected
                          ? 'border-(--portal-standard-info-text) bg-(--portal-standard-info-bg)'
                          : 'border-(--portal-standard-border) bg-(--portal-standard-panel) hover:bg-(--portal-standard-border)/30'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-sm font-medium text-(--portal-standard-text)">
                          {policy.name || policy.id || 'Unnamed policy'}
                        </span>
                        {policy.isAdvancedConnectorPolicy && (
                          <span className="shrink-0 rounded-full bg-(--portal-standard-info-bg) px-2 py-0.5 text-[10px] font-semibold text-(--portal-standard-info-text)">
                            ACP
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-(--portal-standard-muted)">
                        {policy.isAdvancedConnectorPolicy
                          ? `${connectorCount} allowed connector${connectorCount === 1 ? '' : 's'}`
                          : `${policy.ruleSetCount} rule set${policy.ruleSetCount === 1 ? '' : 's'}`}
                        {' • '}
                        {policy.assignments.length === 0
                          ? 'Not assigned'
                          : `${policy.assignments.length} assignment${policy.assignments.length === 1 ? '' : 's'}`}
                      </p>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <div className="xl:col-span-2">
          {selectedPolicy ? (
            <div className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) p-5">
              <AcpPolicyDetail
                policy={selectedPolicy}
                environmentNames={environmentNames}
                onRemoveAssignment={handleRemoveAssignment}
                onRemoveAcp={handleRemoveAcp}
              />
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-(--portal-standard-border) px-6 py-16 text-center text-sm text-(--portal-standard-muted)">
              Select a policy to see its connector allowlist and assignments.
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
