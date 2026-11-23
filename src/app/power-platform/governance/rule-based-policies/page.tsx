'use client'

import AcpAssignmentList from '@/components/power-platform/acp/AcpAssignmentList'
import AcpConnectorTable from '@/components/power-platform/acp/AcpConnectorTable'
import { removeAcpAssignment } from '@/components/power-platform/acp/assignmentApi'
import {
  isConnectorManagementRuleSet,
  normalizeAllowedConnectorList,
  normalizeAssignments,
} from '@/components/power-platform/acp/normalize'
import type { AcpAssignment } from '@/components/power-platform/acp/types'
import { useApiData } from '@/lib/apiClient'
import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { PlusIcon, PuzzlePieceIcon, ShieldCheckIcon, TrashIcon } from '@heroicons/react/24/outline'
import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react'

import CreateRuleSetModal from './components/CreateRuleSetModal'

interface ConnectorCatalogEntry {
  id?: string
  name?: string
  displayName?: string
  iconUri?: string
}

interface ConnectorCatalogResponse {
  value?: ConnectorCatalogEntry[]
}

// Matches "/providers/Microsoft.PowerApps/apis/{name}" (case-insensitive).
const CONNECTOR_ID_REGEX = /^\/providers\/Microsoft\.PowerApps\/apis\/([^/]+)\/?$/i
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface RuleSet {
  id?: string
  version?: string
  inputs?: Record<string, unknown>
}

interface RuleBasedPolicy {
  id?: string
  name?: string
  tenantId?: string
  lastModified?: string
  ruleSetCount?: number
  ruleSets?: RuleSet[]
}

interface RuleBasedPoliciesResponse {
  value?: RuleBasedPolicy[]
  error?: string
}

interface StandaloneRuleSetParameter {
  resourceType?: string
  type?: string
  value?: Array<{ id?: string; value?: string }>
}

interface StandaloneRuleSet {
  id?: string
  lastModified?: string
  environmentFilter?: {
    type?: string
    values?: Array<{ id?: string; name?: string; type?: string }>
  }
  parameters?: StandaloneRuleSetParameter[]
}

interface StandaloneRuleSetsResponse {
  value?: StandaloneRuleSet[]
}

interface RuleBasedPolicyDetailResponse {
  id?: string
  name?: string
  tenantId?: string
  lastModified?: string
  ruleSetCount?: number
  ruleSets?: RuleSet[]
  data?: RuleBasedPolicy
  error?: string
}

export default function RuleBasedPoliciesPage() {
  const { data, error: fetchError, isLoading, mutate: mutatePolicies } = useApiData<RuleBasedPoliciesResponse>(
    '/api/power-platform/governance/rule-based-policies',
    { dedupingInterval: 60000 }
  )

  const {
    data: ruleSetsData,
    isLoading: ruleSetsLoading,
    error: ruleSetsError,
    mutate: mutateRuleSets,
  } = useApiData<StandaloneRuleSetsResponse>(
    '/api/power-platform/governance/rule-sets',
    { dedupingInterval: 60000 },
  )

  const standaloneRuleSets: StandaloneRuleSet[] = Array.isArray(ruleSetsData?.value)
    ? ruleSetsData.value
    : []

  const { data: connectorCatalogData } = useApiData<ConnectorCatalogResponse>(
    '/api/power-platform/connectors/catalog',
    { dedupingInterval: 600_000 },
  )

  const connectorMap = useMemo(() => {
    const map = new Map<string, { displayName: string; iconUri?: string; name: string }>()
    const entries = Array.isArray(connectorCatalogData?.value) ? connectorCatalogData!.value! : []
    for (const c of entries) {
      const name = c.name ?? ''
      const displayName = c.displayName ?? name
      const entry = { displayName, iconUri: c.iconUri, name }
      if (name) map.set(name.toLowerCase(), entry)
      if (c.id) map.set(c.id.toLowerCase(), entry)
    }
    return map
  }, [connectorCatalogData])

  const renderConnectorRef = useCallback(
    (raw: string): ReactNode => {
      const match = raw.match(CONNECTOR_ID_REGEX)
      if (!match) return null
      const connectorName = match[1]
      const entry =
        connectorMap.get(raw.toLowerCase()) ?? connectorMap.get(connectorName.toLowerCase())
      const label = entry?.displayName ?? connectorName
      const iconUri = entry?.iconUri
      return (
        <span
          className="inline-flex items-center gap-1.5 max-w-full"
          title={`${label} (${connectorName})`}
        >
          {iconUri ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={iconUri}
              alt=""
              className="h-4 w-4 flex-shrink-0 rounded-sm object-contain bg-white"
            />
          ) : (
            <PuzzlePieceIcon className="h-4 w-4 flex-shrink-0 text-(--portal-standard-muted)" />
          )}
          <span className="truncate">{connectorName}</span>
        </span>
      )
    },
    [connectorMap],
  )

  const [confirmDeleteStandaloneId, setConfirmDeleteStandaloneId] = useState<string | null>(null)
  const [deletingStandaloneId, setDeletingStandaloneId] = useState<string | null>(null)
  const [deleteStandaloneError, setDeleteStandaloneError] = useState<string | null>(null)
  const [showCreateRuleSet, setShowCreateRuleSet] = useState(false)

  const handleDeleteStandaloneRuleSet = useCallback(async (ruleSetId: string) => {
    setDeletingStandaloneId(ruleSetId)
    setDeleteStandaloneError(null)
    try {
      const res = await fetch(
        `/api/power-platform/governance/rule-sets/${encodeURIComponent(ruleSetId)}`,
        { method: 'DELETE' },
      )
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const ppMsg = (body?.details as any)?.error?.message
        throw new Error(ppMsg ?? body?.error ?? `Delete failed (${res.status})`)
      }
      setConfirmDeleteStandaloneId(null)
      mutateRuleSets()
    } catch (err) {
      setDeleteStandaloneError(err instanceof Error ? err.message : 'Delete failed')
    } finally {
      setDeletingStandaloneId(null)
    }
  }, [mutateRuleSets])

  const [search, setSearch] = useState('')
  const [selectedPolicyId, setSelectedPolicyId] = useState<string | null>(null)
  const [showRawJson, setShowRawJson] = useState(false)
  const [expandedRuleSets, setExpandedRuleSets] = useState<Record<string, boolean>>({})
  const [confirmDeleteRuleSetId, setConfirmDeleteRuleSetId] = useState<string | null>(null)
  const [deletingRuleSetId, setDeletingRuleSetId] = useState<string | null>(null)
  const [deleteRuleSetError, setDeleteRuleSetError] = useState<string | null>(null)
  const [confirmDeletePolicyId, setConfirmDeletePolicyId] = useState<string | null>(null)
  const [deletingPolicyId, setDeletingPolicyId] = useState<string | null>(null)
  const [deletePolicyError, setDeletePolicyError] = useState<string | null>(null)
  const [addRuleSetId, setAddRuleSetId] = useState<string>('')
  const [addingRuleSet, setAddingRuleSet] = useState(false)
  const [addRuleSetError, setAddRuleSetError] = useState<string | null>(null)

  const policies = useMemo<RuleBasedPolicy[]>(
    () => (Array.isArray(data?.value) ? data.value : []),
    [data],
  )
  const error = fetchError ? fetchError.message || 'Failed to load policies' : null

  const filtered = useMemo(() => {
    const normalized = search.trim().toLowerCase()
    if (!normalized) return policies

    return policies.filter((policy) => {
      const name = policy.name?.toLowerCase() ?? ''
      const id = policy.id?.toLowerCase() ?? ''
      return name.includes(normalized) || id.includes(normalized)
    })
  }, [policies, search])

  const selectedPolicy = useMemo(() => {
    if (!selectedPolicyId) return null
    return policies.find((policy) => policy.id === selectedPolicyId) ?? null
  }, [policies, selectedPolicyId])

  const {
    data: selectedPolicyDetailData,
    error: selectedPolicyDetailError,
    isLoading: isSelectedPolicyLoading,
    mutate: mutateSelectedPolicyDetail,
  } = useApiData<RuleBasedPolicyDetailResponse>(
    selectedPolicyId
      ? `/api/power-platform/governance/rule-based-policies/${encodeURIComponent(selectedPolicyId)}`
      : null,
    { dedupingInterval: 60000 }
  )

  const selectedPolicyDetail =
    selectedPolicyDetailData?.data && typeof selectedPolicyDetailData.data === 'object'
      ? selectedPolicyDetailData.data
      : selectedPolicyDetailData

  // Where the selected policy is actually enforced (environments / environment groups).
  const {
    data: selectedPolicyAssignmentsData,
    error: selectedPolicyAssignmentsError,
    isLoading: isSelectedPolicyAssignmentsLoading,
    mutate: mutateSelectedPolicyAssignments,
  } = useApiData<unknown>(
    selectedPolicyId
      ? `/api/power-platform/governance/rule-based-policies/${encodeURIComponent(selectedPolicyId)}/assignments`
      : null,
    { dedupingInterval: 60000 }
  )

  const selectedPolicyAssignments = useMemo(
    () => normalizeAssignments(selectedPolicyAssignmentsData),
    [selectedPolicyAssignmentsData]
  )

  const formatFieldName = (name: string) =>
    name
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^./, (char) => char.toUpperCase())

  const renderFriendlyValue = (value: unknown, depth = 0): ReactNode => {
    if (value === null || value === undefined) return <span className="text-(--portal-standard-muted)">—</span>

    if (typeof value === 'string') {
      if (value.trim().length === 0) return <span className="text-(--portal-standard-muted)">—</span>
      const connectorNode = renderConnectorRef(value)
      if (connectorNode) return connectorNode
      return <span className="break-words">{value}</span>
    }

    if (typeof value === 'number' || typeof value === 'boolean') {
      return <span>{String(value)}</span>
    }

    if (Array.isArray(value)) {
      if (value.length === 0) return <span className="text-(--portal-standard-muted)">No items</span>

      const primitiveItems = value.filter(
        (item) => ['string', 'number', 'boolean'].includes(typeof item) || item === null
      )

      if (primitiveItems.length === value.length && value.length <= 8) {
        return (
          <div className="flex flex-wrap gap-1">
            {primitiveItems.map((item, index) => (
              <span
                key={`primitive-item-${index}`}
                className="px-2 py-0.5 text-xs rounded bg-(--portal-standard-surface)"
              >
                {String(item)}
              </span>
            ))}
          </div>
        )
      }

      return (
        <div className="space-y-2">
          <p className="text-xs text-(--portal-standard-muted)">{value.length} item(s)</p>
          {value.map((item, index) => (
            <div
              key={`array-item-${index}`}
              className="p-2 rounded border border-(--portal-standard-border) bg-(--portal-standard-panel)"
            >
              {renderFriendlyValue(item, depth + 1)}
            </div>
          ))}
        </div>
      )
    }

    if (typeof value === 'object') {
      const entries = Object.entries(value as Record<string, unknown>).filter(([, val]) => val !== undefined)
      if (entries.length === 0) return <span className="text-(--portal-standard-muted)">No fields</span>

      return (
        <div className="space-y-2">
          {entries.map(([key, val]) => (
            <div
              key={`${depth}-${key}`}
              className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs p-2 rounded bg-(--portal-standard-surface)"
            >
              <div className="font-medium text-(--portal-standard-text) md:col-span-1">
                {formatFieldName(key)}
              </div>
              <div className="text-(--portal-standard-text) md:col-span-2">
                {renderFriendlyValue(val, depth + 1)}
              </div>
            </div>
          ))}
        </div>
      )
    }

    return <span className="break-words">{String(value)}</span>
  }

  const topLevelPolicySettings = useMemo(() => {
    if (!selectedPolicyDetail || typeof selectedPolicyDetail !== 'object') return []

    const hiddenKeys = new Set(['id', 'name', 'tenantId', 'lastModified', 'ruleSetCount', 'ruleSets', 'data', 'error'])
    return Object.entries(selectedPolicyDetail as Record<string, unknown>).filter(
      ([key, value]) => !hiddenKeys.has(key) && value !== undefined
    )
  }, [selectedPolicyDetail])

  useEffect(() => {
    setExpandedRuleSets({})
    setConfirmDeleteRuleSetId(null)
    setDeleteRuleSetError(null)
    setAddRuleSetId('')
    setAddRuleSetError(null)
  }, [selectedPolicyId])

  const handleDeleteRuleSet = useCallback(async (ruleSet: RuleSet) => {
    const ruleSetId = ruleSet.id
    if (!ruleSetId || !selectedPolicyId) return
    if (!selectedPolicyDetail?.name) {
      setDeleteRuleSetError('Policy name is unavailable — cannot remove rule set.')
      return
    }
    setDeletingRuleSetId(ruleSetId)
    setDeleteRuleSetError(null)
    try {
      const res = await fetch(
        `/api/power-platform/governance/rule-based-policies/${encodeURIComponent(selectedPolicyId)}/remove-rule`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: selectedPolicyDetail.name,
            ruleSets: [
              {
                id: ruleSetId,
                ...(ruleSet.version ? { version: ruleSet.version } : {}),
              },
            ],
          }),
        },
      )
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const ppMsg = (body?.details as any)?.error?.message
        const fallback = body?.error ?? `Remove failed (${res.status})`
        throw new Error(ppMsg ?? fallback)
      }
      setConfirmDeleteRuleSetId(null)
      setExpandedRuleSets((prev) => {
        const next = { ...prev }
        delete next[ruleSetId]
        return next
      })
      mutateSelectedPolicyDetail()
      mutatePolicies()
    } catch (err) {
      setDeleteRuleSetError(err instanceof Error ? err.message : 'Remove failed')
    } finally {
      setDeletingRuleSetId(null)
    }
  }, [selectedPolicyId, selectedPolicyDetail, mutateSelectedPolicyDetail, mutatePolicies])

  const handleAddRuleSet = useCallback(async () => {
    if (!selectedPolicyId || !addRuleSetId) return
    if (!selectedPolicyDetail?.name) {
      setAddRuleSetError('Policy name is unavailable — cannot add rule set.')
      return
    }
    setAddingRuleSet(true)
    setAddRuleSetError(null)
    try {
      const res = await fetch(
        `/api/power-platform/governance/rule-based-policies/${encodeURIComponent(selectedPolicyId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: selectedPolicyDetail.name,
            ruleSets: [{ id: addRuleSetId }],
          }),
        },
      )
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const ppMsg = (body?.details as any)?.error?.message
        const fallback = body?.error ?? `Add failed (${res.status})`
        throw new Error(ppMsg ?? fallback)
      }
      setAddRuleSetId('')
      mutateSelectedPolicyDetail()
      mutatePolicies()
    } catch (err) {
      setAddRuleSetError(err instanceof Error ? err.message : 'Add failed')
    } finally {
      setAddingRuleSet(false)
    }
  }, [selectedPolicyId, addRuleSetId, selectedPolicyDetail, mutateSelectedPolicyDetail, mutatePolicies])

  const handleRemoveAssignment = useCallback(
    async (assignment: AcpAssignment) => {
      const policyId = assignment.policyId ?? selectedPolicyId
      if (!policyId) throw new Error('Policy ID is unavailable — cannot remove this assignment.')
      await removeAcpAssignment(policyId, assignment)
      await mutateSelectedPolicyAssignments()
      mutatePolicies()
    },
    [selectedPolicyId, mutateSelectedPolicyAssignments, mutatePolicies]
  )

  const handleDeletePolicy = useCallback(async (policyId: string) => {
    setDeletingPolicyId(policyId)
    setDeletePolicyError(null)
    try {
      const res = await fetch(
        `/api/power-platform/governance/rule-based-policies/${encodeURIComponent(policyId)}`,
        { method: 'DELETE' },
      )
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const ppMsg = (body?.details as any)?.error?.message
        const fallback = body?.error ?? `Delete failed (${res.status})`
        throw new Error(ppMsg ?? fallback)
      }
      setConfirmDeletePolicyId(null)
      if (selectedPolicyId === policyId) {
        setSelectedPolicyId(null)
      }
      mutatePolicies()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Delete failed'
      // Upstream refuses to delete an assigned policy but doesn't say what to do
      // about it, and the fix differs by assignment scope.
      setDeletePolicyError(
        /active assignment/i.test(message)
          ? `${message} Select the policy to review its assignments and remove them first.`
          : message
      )
    } finally {
      setDeletingPolicyId(null)
    }
  }, [mutatePolicies, selectedPolicyId])

  const standaloneRuleSetColumns: DataTableColumn<StandaloneRuleSet>[] = [
    {
      key: 'id',
      header: 'Rule set ID',
      className: 'font-mono text-xs break-all',
      cell: (rs, idx) => rs.id ?? `rs-${idx}`,
    },
    {
      key: 'types',
      header: 'Types',
      cell: (rs) => (rs.parameters ?? []).map((p) => p.type).filter(Boolean).join(', ') || '—',
    },
    {
      key: 'environmentFilter',
      header: 'Environment filter',
      className: 'text-(--portal-standard-muted)',
      cell: (rs) => {
        const envCount = rs.environmentFilter?.values?.length ?? 0
        return `${rs.environmentFilter?.type ?? '—'}${envCount > 0 ? ` (${envCount})` : ''}`
      },
    },
    {
      key: 'lastModified',
      header: 'Last Modified',
      className: 'text-(--portal-standard-muted) whitespace-nowrap',
      cell: (rs) => (rs.lastModified ? new Date(rs.lastModified).toLocaleString() : '—'),
    },
    {
      key: 'actions',
      header: 'Actions',
      exportable: false,
      cell: (rs, idx) => {
        const id = rs.id ?? `rs-${idx}`
        if (!UUID_PATTERN.test(id)) return <span className="text-xs text-(--portal-standard-muted)">—</span>
        if (confirmDeleteStandaloneId !== id) {
          return (
            <button
              type="button"
              title="Delete rule set" aria-label="Delete rule set"
              onClick={() => { setConfirmDeleteStandaloneId(id); setDeleteStandaloneError(null) }}
              className="p-1.5 rounded text-(--portal-standard-muted) hover:text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg) transition-colors"
            >
              <TrashIcon className="h-4 w-4" />
            </button>
          )
        }
        return (
          <span className="inline-flex items-center gap-1.5 text-xs">
            <span className="text-(--portal-standard-danger-text) font-medium">Delete?</span>
            <button
              type="button"
              disabled={deletingStandaloneId === id}
              onClick={() => handleDeleteStandaloneRuleSet(id)}
              className="portal-btn portal-btn-danger portal-btn-xs"
            >
              {deletingStandaloneId === id ? 'Deleting…' : 'Yes, delete'}
            </button>
            <button
              type="button"
              onClick={() => { setConfirmDeleteStandaloneId(null); setDeleteStandaloneError(null) }}
              className="px-2 py-0.5 rounded border border-(--portal-standard-border) text-xs hover:bg-(--portal-standard-border)/30"
            >
              Cancel
            </button>
          </span>
        )
      },
    },
  ]

  const policyColumns: DataTableColumn<RuleBasedPolicy>[] = [
    {
      key: 'name',
      header: 'Name',
      className: 'font-medium wrap-anywhere',
      cell: (policy) => (
        <>
          <button
            type="button"
            onClick={() => setSelectedPolicyId(policy.id ?? null)}
            aria-current={selectedPolicyId === policy.id ? 'true' : undefined}
            className="text-left hover:underline"
          >
            {policy.name || '—'}
          </button>
          {selectedPolicyId === policy.id && (
            <span className="portal-badge portal-badge-neutral portal-badge-plain ml-2">Selected</span>
          )}
        </>
      ),
      exportValue: (policy) => policy.name,
    },
    {
      key: 'ruleSets',
      header: 'Rule Sets',
      numeric: true,
      cell: (policy) => (typeof policy.ruleSetCount === 'number' ? policy.ruleSetCount : policy.ruleSets?.length ?? '—'),
    },
    {
      key: 'lastModified',
      header: 'Last Modified',
      className: 'text-(--portal-standard-muted)',
      cell: (policy) => (policy.lastModified ? new Date(policy.lastModified).toLocaleString() : '—'),
    },
    {
      key: 'id',
      header: 'Policy ID',
      className: 'text-(--portal-standard-muted) font-mono text-xs break-all',
      cell: (policy) => policy.id || '—',
    },
    {
      key: 'actions',
      header: 'Actions',
      exportable: false,
      cell: (policy) => {
        const policyId = policy.id
        if (!policyId || !UUID_PATTERN.test(policyId)) return <span className="text-xs text-(--portal-standard-muted)">—</span>
        if (confirmDeletePolicyId !== policyId) {
          return (
            <button
              type="button"
              title="Delete policy" aria-label="Delete policy"
              onClick={() => { setConfirmDeletePolicyId(policyId); setDeletePolicyError(null) }}
              className="p-1.5 rounded text-(--portal-standard-muted) hover:text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg) transition-colors"
            >
              <TrashIcon className="h-4 w-4" />
            </button>
          )
        }
        return (
          <span className="inline-flex items-center gap-1.5 text-xs">
            <span className="text-(--portal-standard-danger-text) font-medium">Delete?</span>
            <button
              type="button"
              disabled={deletingPolicyId === policyId}
              onClick={() => handleDeletePolicy(policyId)}
              className="portal-btn portal-btn-danger portal-btn-xs"
            >
              {deletingPolicyId === policyId ? 'Deleting…' : 'Yes, delete'}
            </button>
            <button
              type="button"
              onClick={() => { setConfirmDeletePolicyId(null); setDeletePolicyError(null) }}
              className="px-2 py-0.5 rounded border border-(--portal-standard-border) text-xs hover:bg-(--portal-standard-border)/30"
            >
              Cancel
            </button>
          </span>
        )
      },
    },
  ]

  return (
    <div className="p-4 min-w-0 space-y-8">
      <PageHeader
        eyebrow="Power Platform"
        title="Rule-based governance"
        description="Review tenant rule sets and the rule-based policies that apply them to environments."
        icon={ShieldCheckIcon}
        accent="blue"
        className="mb-0"
      />

      {/* ── Standalone Rule Sets ──────────────────────────────────────────── */}
      <section>
        <div className="flex items-center justify-between gap-3 mb-3">
          <div>
            <h2 className="text-lg font-semibold text-(--portal-standard-text)">Rule Sets</h2>
            <p className="text-xs text-(--portal-standard-muted) mt-0.5">
              Tenant-level rule sets —{' '}
              <a
                href="https://learn.microsoft.com/en-us/rest/api/power-platform/governance/rule-sets/delete-rule-set"
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-(--portal-standard-text)"
              >
                API reference
              </a>
            </p>
          </div>

          <button
            type="button"
            onClick={() => setShowCreateRuleSet(true)}
            className="portal-btn portal-btn-primary portal-btn-sm shrink-0"
          >
            <PlusIcon className="h-4 w-4" />
            New rule set
          </button>
        </div>

        {ruleSetsLoading && (
          <div className="flex items-center gap-2 p-4 text-sm text-(--portal-standard-muted)">
            <div className="animate-spin rounded-full h-5 w-5 border-t-2 border-b-2 border-(--portal-standard-info-text)" />
            Loading rule sets…
          </div>
        )}

        {ruleSetsError && !ruleSetsLoading && (
          <div className="p-3 rounded border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) text-sm">
            Error loading rule sets: {ruleSetsError.message}
          </div>
        )}

        {deleteStandaloneError && (
          <div className="mb-2 p-3 rounded border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) text-xs">
            {deleteStandaloneError}
          </div>
        )}

        {!ruleSetsLoading && !ruleSetsError && (
          <DataTable
            caption="Rule sets"
            columns={standaloneRuleSetColumns}
            rows={standaloneRuleSets}
            getRowKey={(rs, idx) => rs.id ?? `rs-${idx}`}
            emptyMessage="No rule sets found."
          />
        )}
      </section>

      {/* ── Rule-based Policies ───────────────────────────────────────────── */}
      <section>
        <div className="mb-3">
          <h2 className="text-lg font-semibold text-(--portal-standard-text)">Rule-based Policies</h2>
          <p className="text-xs text-(--portal-standard-muted) mt-0.5">
            <a
              href="https://learn.microsoft.com/en-us/rest/api/power-platform/governance/rule-based-policies/list-rule-based-policies"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-(--portal-standard-text)"
            >
              API reference
            </a>
            {' • '}
            <a
              href="/power-platform/governance/advanced-connector-policies"
              className="underline hover:text-(--portal-standard-text)"
            >
              Advanced connector policy view
            </a>
          </p>
        </div>

      {isLoading && (
        <div className="flex items-center gap-3 p-4">
          <div className="animate-spin rounded-full h-8 w-8 border-t-2 border-b-2 border-(--portal-standard-info-text)" />
          <span>Loading policies...</span>
        </div>
      )}

      {error && (
        <div className="p-4 mb-4 rounded border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)">
          Error loading policies: {error}
        </div>
      )}

      {!isLoading && !error && (
        <>
          {deletePolicyError && (
            <div className="mb-3 rounded border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) px-4 py-2 text-xs text-(--portal-standard-danger-text)">
              {deletePolicyError}
            </div>
          )}
          <DataTable
            caption="Rule-based policies"
            columns={policyColumns}
            rows={filtered}
            loadedCount={policies.length}
            getRowKey={(policy, idx) => policy.id || policy.name || `row-${idx}`}
            onRowClick={(policy) => setSelectedPolicyId(policy.id ?? null)}
            search={{
              value: search,
              onChange: setSearch,
              label: 'Search rule-based policies',
              labelVisuallyHidden: true,
              placeholder: 'Search name or id...',
            }}
            emptyMessage={policies.length === 0
              ? 'No rule-based policies exist in this tenant yet. Create a rule set, then assign it to a policy.'
              : 'No policies match your search. Clear the search to see all policies.'}
          />

          <div className="mt-6 border border-(--portal-standard-border) rounded-lg shadow-sm">
            <div className="px-4 py-3 border-b border-(--portal-standard-border) bg-(--portal-standard-surface)">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold text-(--portal-standard-text)">
                    {selectedPolicy
                      ? `Policy Details: ${selectedPolicy.name || selectedPolicy.id || 'Selected Policy'}`
                      : 'Policy Details'}
                  </h2>
                  <p className="text-xs text-(--portal-standard-muted) mt-1">
                    Select a policy above to view all settings and content.
                  </p>
                </div>

                {selectedPolicyId && (
                  <button
                    type="button"
                    onClick={() => setShowRawJson((current) => !current)}
                    className="px-3 py-1.5 text-xs rounded border border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30"
                  >
                    {showRawJson ? 'Hide raw JSON' : 'Show raw JSON'}
                  </button>
                )}
              </div>
            </div>

            {!selectedPolicyId && (
              <div className="p-4 text-sm text-(--portal-standard-muted)">
                No policy selected.
              </div>
            )}

            {selectedPolicyId && isSelectedPolicyLoading && (
              <div className="flex items-center gap-3 p-4 text-sm">
                <div className="animate-spin rounded-full h-6 w-6 border-t-2 border-b-2 border-(--portal-standard-info-text)" />
                <span>Loading selected policy details...</span>
              </div>
            )}

            {selectedPolicyId && selectedPolicyDetailError && (
              <div className="p-4 text-sm text-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg)">
                Failed to load selected policy details: {selectedPolicyDetailError.message}
              </div>
            )}

            {selectedPolicyId && !isSelectedPolicyLoading && !selectedPolicyDetailError && (
              <div className="p-4 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
                  <div>
                    <p className="text-xs uppercase tracking-wide text-(--portal-standard-muted)">Name</p>
                    <p className="font-medium break-all">{selectedPolicyDetail?.name || '—'}</p>
                  </div>
                  <div>
                    <p className="text-xs uppercase tracking-wide text-(--portal-standard-muted)">Policy ID</p>
                    <p className="font-mono text-xs break-all">{selectedPolicyDetail?.id || selectedPolicyId}</p>
                  </div>
                  <div>
                    <p className="text-xs uppercase tracking-wide text-(--portal-standard-muted)">Tenant</p>
                    <p className="break-all">{selectedPolicyDetail?.tenantId || '—'}</p>
                  </div>
                  <div>
                    <p className="text-xs uppercase tracking-wide text-(--portal-standard-muted)">Last Modified</p>
                    <p>
                      {selectedPolicyDetail?.lastModified
                        ? new Date(selectedPolicyDetail.lastModified).toLocaleString()
                        : '—'}
                    </p>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-3 mb-2">
                    <h3 className="text-sm font-semibold text-(--portal-standard-text)">Rule Sets</h3>
                    {Array.isArray(selectedPolicyDetail?.ruleSets) && selectedPolicyDetail.ruleSets.length > 1 && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          className="px-2 py-1 text-xs rounded border border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30"
                          onClick={() => {
                            const allExpanded: Record<string, boolean> = {}
                            const ruleSets = selectedPolicyDetail?.ruleSets ?? []
                            ruleSets.forEach((ruleSet, index) => {
                              const key = ruleSet.id || `ruleset-${index}`
                              allExpanded[key] = true
                            })
                            setExpandedRuleSets(allExpanded)
                          }}
                        >
                          Expand All
                        </button>
                        <button
                          type="button"
                          className="px-2 py-1 text-xs rounded border border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30"
                          onClick={() => setExpandedRuleSets({})}
                        >
                          Collapse All
                        </button>
                      </div>
                    )}
                  </div>
                  {deleteRuleSetError && (
                    <p className="mb-2 text-xs text-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded px-3 py-1.5">
                      {deleteRuleSetError}
                    </p>
                  )}
                  {/* Add rule set to this policy (PATCH /rule-based-policies/{id}) */}
                  {selectedPolicyDetail?.name && (
                    <div className="mb-3 flex flex-wrap items-center gap-2 rounded border border-(--portal-standard-border) bg-(--portal-standard-surface) px-3 py-2">
                      <label className="text-xs font-medium text-(--portal-standard-text)">
                        Add rule set to this policy:
                      </label>
                      <select
                        aria-label="Add rule set to this policy"
                        value={addRuleSetId}
                        onChange={(e) => { setAddRuleSetId(e.target.value); setAddRuleSetError(null) }}
                        disabled={addingRuleSet || ruleSetsLoading}
                        className="text-xs rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) px-2 py-1 min-w-[240px]"
                      >
                        <option value="">
                          {ruleSetsLoading ? 'Loading rule sets…' : 'Select a rule set…'}
                        </option>
                        {standaloneRuleSets
                          .filter((rs) => {
                            if (!rs.id) return false
                            // Exclude rule sets already attached to this policy
                            const attached = new Set(
                              (selectedPolicyDetail?.ruleSets ?? [])
                                .map((r) => r.id)
                                .filter((id): id is string => !!id),
                            )
                            return !attached.has(rs.id)
                          })
                          .map((rs) => (
                            <option key={rs.id} value={rs.id}>
                              {rs.id}
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        disabled={!addRuleSetId || addingRuleSet}
                        onClick={handleAddRuleSet}
                        className="portal-btn portal-btn-primary portal-btn-xs"
                      >
                        {addingRuleSet ? 'Adding…' : 'Add'}
                      </button>
                      {addRuleSetError && (
                        <span className="text-xs text-(--portal-standard-danger-text)">
                          {addRuleSetError}
                        </span>
                      )}
                    </div>
                  )}
                  {Array.isArray(selectedPolicyDetail?.ruleSets) && selectedPolicyDetail.ruleSets.length > 0 ? (
                    <div className="space-y-3">
                      {selectedPolicyDetail.ruleSets.map((ruleSet, index) => (
                        (() => {
                          const ruleSetKey = ruleSet.id || `ruleset-${index}`
                          const isExpanded = expandedRuleSets[ruleSetKey] ?? index === 0

                          return (
                            <div
                              key={ruleSetKey}
                              className="border border-(--portal-standard-border) rounded-md"
                            >
                              <div className="flex items-center border-b border-(--portal-standard-border) bg-(--portal-standard-surface)">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedRuleSets((current) => ({
                                      ...current,
                                      [ruleSetKey]: !isExpanded,
                                    }))
                                  }
                                  aria-expanded={isExpanded}
                                  className="flex-1 text-left px-3 py-2 text-xs font-medium flex items-center justify-between"
                                >
                                  <span>
                                    Rule Set {index + 1}
                                    {ruleSet.id ? ` • ${ruleSet.id}` : ''}
                                    {ruleSet.version ? ` • v${ruleSet.version}` : ''}
                                    {isConnectorManagementRuleSet(ruleSet.id) && (
                                      <span className="ml-2 rounded-full bg-(--portal-standard-info-bg) px-2 py-0.5 text-[10px] font-semibold text-(--portal-standard-info-text)">
                                        Advanced connector policy
                                      </span>
                                    )}
                                  </span>
                                  <span className="text-(--portal-standard-muted)">
                                    {isExpanded ? 'Hide details' : 'Show details'}
                                  </span>
                                </button>
                                {/* Remove-from-policy: any rule set with an id + version can be removed via remove-rule */}
                                {ruleSet.id && (
                                  <div className="px-2 shrink-0">
                                    {confirmDeleteRuleSetId === ruleSet.id ? (
                                      <span className="inline-flex items-center gap-1.5 text-xs">
                                        <span className="text-(--portal-standard-danger-text) font-medium">Remove from policy?</span>
                                        <button
                                          type="button"
                                          disabled={deletingRuleSetId === ruleSet.id}
                                          onClick={() => handleDeleteRuleSet(ruleSet)}
                                          className="portal-btn portal-btn-danger portal-btn-xs"
                                        >
                                          {deletingRuleSetId === ruleSet.id ? 'Removing…' : 'Yes, remove'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => { setConfirmDeleteRuleSetId(null); setDeleteRuleSetError(null) }}
                                          className="px-2 py-0.5 rounded border border-(--portal-standard-border) text-xs hover:bg-(--portal-standard-border)/30"
                                        >
                                          Cancel
                                        </button>
                                      </span>
                                    ) : (
                                      <button
                                        type="button"
                                        title="Remove rule set from this policy" aria-label="Remove rule set from this policy"
                                        onClick={() => { setConfirmDeleteRuleSetId(ruleSet.id!); setDeleteRuleSetError(null) }}
                                        className="p-1.5 rounded text-(--portal-standard-muted) hover:text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg) transition-colors"
                                      >
                                        <TrashIcon className="h-3.5 w-3.5" />
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>

                              {isExpanded && (
                                <div className="p-3 bg-(--portal-standard-panel) space-y-3">
                                  {isConnectorManagementRuleSet(ruleSet.id) ? (
                                    <div>
                                      <p className="text-xs font-semibold mb-2 text-(--portal-standard-text)">
                                        Allowed connector list
                                      </p>
                                      <AcpConnectorTable
                                        connectors={normalizeAllowedConnectorList(ruleSet.inputs)}
                                        ruleSetVersion={ruleSet.version}
                                      />
                                    </div>
                                  ) : (
                                    ruleSet.inputs !== undefined && (
                                      <div>
                                        <p className="text-xs font-semibold mb-2 text-(--portal-standard-text)">Inputs</p>
                                        {renderFriendlyValue(ruleSet.inputs)}
                                      </div>
                                    )
                                  )}

                                  {Object.entries(ruleSet as Record<string, unknown>).filter(
                                    ([key]) => !['id', 'version', 'inputs'].includes(key)
                                  ).length > 0 && (
                                    <div>
                                      <p className="text-xs font-semibold mb-2 text-(--portal-standard-text)">Additional settings</p>
                                      <div className="space-y-2">
                                        {Object.entries(ruleSet as Record<string, unknown>)
                                          .filter(([key]) => !['id', 'version', 'inputs'].includes(key))
                                          .map(([key, value]) => (
                                            <div
                                              key={`ruleset-extra-${index}-${key}`}
                                              className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs p-2 rounded bg-(--portal-standard-surface)"
                                            >
                                              <div className="font-medium text-(--portal-standard-text) md:col-span-1">
                                                {formatFieldName(key)}
                                              </div>
                                              <div className="text-(--portal-standard-text) md:col-span-2">
                                                {renderFriendlyValue(value)}
                                              </div>
                                            </div>
                                          ))}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          )
                        })()
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-(--portal-standard-muted)">No rule sets returned for this policy.</p>
                  )}
                </div>

                <div>
                  <h3 className="text-sm font-semibold mb-2 text-(--portal-standard-text)">
                    Assignments
                  </h3>
                  {isSelectedPolicyAssignmentsLoading ? (
                    <p className="text-sm text-(--portal-standard-muted)">Loading assignments…</p>
                  ) : selectedPolicyAssignmentsError ? (
                    <p className="text-xs text-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded px-3 py-2">
                      Failed to load assignments: {selectedPolicyAssignmentsError.message}
                    </p>
                  ) : (
                    <AcpAssignmentList
                      assignments={selectedPolicyAssignments}
                      onRemove={handleRemoveAssignment}
                    />
                  )}
                </div>

                <div>
                  <h3 className="text-sm font-semibold mb-2 text-(--portal-standard-text)">Policy Settings</h3>
                  {topLevelPolicySettings.length > 0 ? (
                    <div className="space-y-2">
                      {topLevelPolicySettings.map(([key, value]) => (
                        <div
                          key={`policy-setting-${key}`}
                          className="grid grid-cols-1 md:grid-cols-3 gap-2 text-sm p-3 rounded border border-(--portal-standard-border) bg-(--portal-standard-surface)"
                        >
                          <div className="font-medium text-(--portal-standard-text) md:col-span-1">
                            {formatFieldName(key)}
                          </div>
                          <div className="text-(--portal-standard-text) md:col-span-2">
                            {renderFriendlyValue(value)}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-(--portal-standard-muted)">No additional policy-level settings were returned.</p>
                  )}
                </div>

                {showRawJson && (
                  <div>
                    <h3 className="text-sm font-semibold mb-2 text-(--portal-standard-text)">Raw policy JSON</h3>
                    <pre className="p-3 text-xs overflow-auto max-h-[28rem] bg-(--portal-standard-surface) border border-(--portal-standard-border) rounded-md text-(--portal-standard-text)">
{JSON.stringify(selectedPolicyDetail, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
      </section>

      <CreateRuleSetModal
        isOpen={showCreateRuleSet}
        onClose={() => setShowCreateRuleSet(false)}
        policies={policies}
        onCreated={() => {
          mutateRuleSets()
          mutatePolicies()
          if (selectedPolicyId) mutateSelectedPolicyDetail()
        }}
      />
    </div>
  )
}
