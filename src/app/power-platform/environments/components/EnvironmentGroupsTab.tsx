'use client'

import { useEffect, useMemo, useState } from 'react'
import { ArrowPathIcon, PlusIcon } from '@heroicons/react/24/outline'
import { fetcher } from '@/lib/apiClient'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { formatAbsoluteDateTime } from '@/lib/time'
import { describeCollectionError } from '@/lib/hooks/useCollection'
import DeleteEnvironmentGroupModal from './DeleteEnvironmentGroupModal'
import EnvironmentGroupFormModal from './EnvironmentGroupFormModal'
import EnvironmentGroupMembershipModal from './EnvironmentGroupMembershipModal'
import {
  ENVIRONMENT_GROUPS_ENDPOINT,
  GUID_REGEX,
  collectOperationIds,
  normalizeEnvironments,
  type EnvironmentGroup,
  type EnvironmentSummary,
} from './environmentGroupApi'

interface EnvironmentOperation {
  operationId?: string
  name?: string
  status?: string
  startTime?: string
  [key: string]: unknown
}

interface EnvironmentOperationsResponse {
  collection?: EnvironmentOperation[]
  continuationToken?: string
}

interface OperationMetadata {
  name?: string
  status?: string
  startTime?: string
  environmentId?: string
}

const OPERATION_HISTORY_STORAGE_KEY = 'pp.environmentGroupOperationIds'
const OPERATION_METADATA_STORAGE_KEY = 'pp.environmentGroupOperationMetadata'

export default function EnvironmentGroupsTab() {
  const [groups, setGroups] = useState<EnvironmentGroup[]>([])
  const [environments, setEnvironments] = useState<EnvironmentSummary[]>([])
  const [environmentsError, setEnvironmentsError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionMessage, setActionMessage] = useState<string | null>(null)

  const [formModal, setFormModal] = useState<{ open: boolean; group: EnvironmentGroup | null }>({
    open: false,
    group: null,
  })
  const [membershipModal, setMembershipModal] = useState<{ open: boolean; group: EnvironmentGroup | null }>({
    open: false,
    group: null,
  })
  const [deleteModal, setDeleteModal] = useState<{ open: boolean; group: EnvironmentGroup | null }>({
    open: false,
    group: null,
  })

  const [operationEnvironmentId, setOperationEnvironmentId] = useState('')
  const [operationIds, setOperationIds] = useState<string[]>([])
  const [selectedOperationId, setSelectedOperationId] = useState('')
  const [operationStatus, setOperationStatus] = useState('')
  const [operationsLoading, setOperationsLoading] = useState(false)
  const [operationsError, setOperationsError] = useState<string | null>(null)
  const [operationMetadata, setOperationMetadata] = useState<Record<string, OperationMetadata>>({})

  const groupById = useMemo(() => {
    const map = new Map<string, EnvironmentGroup>()
    for (const group of groups) {
      if (typeof group.id === 'string' && group.id.trim()) {
        map.set(group.id.trim(), group)
      }
    }
    return map
  }, [groups])

  const environmentNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const environment of environments) {
      map.set(environment.id, environment.displayName)
    }
    return map
  }, [environments])

  const sortedEnvironments = useMemo(
    () => [...environments].sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [environments]
  )

  const membershipIsKnown = useMemo(
    () => environments.some((environment) => Boolean(environment.environmentGroupId)),
    [environments]
  )

  const environmentCountByGroup = useMemo(() => {
    const counts = new Map<string, number>()
    for (const environment of environments) {
      if (!environment.environmentGroupId) continue
      counts.set(environment.environmentGroupId, (counts.get(environment.environmentGroupId) ?? 0) + 1)
    }
    return counts
  }, [environments])

  function formatOperationLabel(operationId: string): string {
    const meta = operationMetadata[operationId]
    if (!meta) return operationId

    const parts: string[] = []
    if (meta.name) parts.push(meta.name)
    if (meta.status) parts.push(meta.status)
    if (meta.startTime) {
      const formatted = formatAbsoluteDateTime(meta.startTime, '')
      if (formatted) parts.push(formatted)
    }
    if (meta.environmentId) {
      parts.push(environmentNameById.get(meta.environmentId) || meta.environmentId)
    }

    return parts.length > 0 ? `${parts.join(' | ')} | ${operationId}` : operationId
  }

  async function loadGroups(): Promise<void> {
    setLoading(true)
    setError(null)
    try {
      const response = await fetch(ENVIRONMENT_GROUPS_ENDPOINT)
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string }
        setError(describeCollectionError({ status: response.status, details: data.error }, 'environment groups').message)
        return
      }
      const data = (await response.json()) as { value?: EnvironmentGroup[] }
      setGroups(Array.isArray(data.value) ? data.value : [])
    } catch (err) {
      setError(describeCollectionError(err, 'environment groups').message)
    } finally {
      setLoading(false)
    }
  }

  async function loadEnvironments(): Promise<void> {
    try {
      setEnvironments(normalizeEnvironments(await fetcher<unknown>('/api/power-platform/environments-for-user')))
      setEnvironmentsError(null)
    } catch (err) {
      setEnvironments([])
      setEnvironmentsError(describeCollectionError(err, 'environments').message)
    }
  }

  useEffect(() => {
    void loadGroups()
    void loadEnvironments()

    if (typeof window === 'undefined') return

    try {
      const raw = window.localStorage.getItem(OPERATION_HISTORY_STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw) as unknown
        if (Array.isArray(parsed)) {
          setOperationIds(parsed.filter((item): item is string => typeof item === 'string' && GUID_REGEX.test(item)))
        }
      }
    } catch {
      // Ignore local storage parsing errors.
    }

    try {
      const rawMeta = window.localStorage.getItem(OPERATION_METADATA_STORAGE_KEY)
      if (rawMeta) {
        const parsedMeta = JSON.parse(rawMeta) as unknown
        if (parsedMeta && typeof parsedMeta === 'object' && !Array.isArray(parsedMeta)) {
          setOperationMetadata(parsedMeta as Record<string, OperationMetadata>)
        }
      }
    } catch {
      // Ignore local storage parsing errors.
    }
  }, [])

  function registerOperationIds(ids: string[]): void {
    if (ids.length === 0) return
    setOperationIds((prev) => {
      const merged = [...ids, ...prev.filter((id) => !ids.includes(id))].slice(0, 25)

      if (typeof window !== 'undefined') {
        window.localStorage.setItem(OPERATION_HISTORY_STORAGE_KEY, JSON.stringify(merged))
      }

      if (!selectedOperationId && merged.length > 0) {
        setSelectedOperationId(merged[0])
      }

      return merged
    })
  }

  useEffect(() => {
    if (!operationEnvironmentId) {
      setOperationsError(null)
      return
    }

    void (async () => {
      setOperationsLoading(true)
      setOperationsError(null)
      try {
        const response = await fetch(
          `/api/power-platform/environmentmanagement/environments/${encodeURIComponent(operationEnvironmentId)}/operations?limit=100`
        )

        if (!response.ok) {
          const data = (await response.json().catch(() => ({}))) as { error?: string }
          throw new Error(data.error || `HTTP ${response.status}`)
        }

        const data = (await response.json().catch(() => ({}))) as EnvironmentOperationsResponse
        const collection = Array.isArray(data.collection) ? data.collection : []
        const ids = collection
          .map((item) => (typeof item.operationId === 'string' ? item.operationId.trim() : ''))
          .filter((id) => GUID_REGEX.test(id))

        if (collection.length > 0) {
          setOperationMetadata((prev) => {
            const next = { ...prev }
            for (const operation of collection) {
              const operationId = typeof operation.operationId === 'string' ? operation.operationId.trim() : ''
              if (!GUID_REGEX.test(operationId)) continue

              next[operationId] = {
                name: typeof operation.name === 'string' ? operation.name : undefined,
                status: typeof operation.status === 'string' ? operation.status : undefined,
                startTime: typeof operation.startTime === 'string' ? operation.startTime : undefined,
                environmentId: operationEnvironmentId || undefined,
              }
            }
            if (typeof window !== 'undefined') {
              try {
                window.localStorage.setItem(OPERATION_METADATA_STORAGE_KEY, JSON.stringify(next))
              } catch {
                // Ignore storage errors.
              }
            }
            return next
          })
        }

        registerOperationIds(ids)
        if (ids.length > 0) setSelectedOperationId(ids[0])
      } catch (err) {
        setOperationsError(
          err instanceof Error ? err.message : 'Failed to fetch operations for selected environment'
        )
      } finally {
        setOperationsLoading(false)
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [operationEnvironmentId])

  function handleMutationCompleted(message: string, ids: string[]): void {
    setActionMessage(message)
    setError(null)
    registerOperationIds(ids)
    void loadGroups()
    void loadEnvironments()
  }

  const parentGroupLabel = (group: EnvironmentGroup) =>
    typeof group.parentGroupId === 'string' && group.parentGroupId.trim()
      ? `${groupById.get(group.parentGroupId)?.displayName || 'Unknown group'} (${group.parentGroupId})`
      : 'N/A'
  const childGroupIds = (group: EnvironmentGroup) =>
    Array.isArray(group.childrenGroupIds) ? group.childrenGroupIds : []
  const environmentCount = (group: EnvironmentGroup) => (group.id ? environmentCountByGroup.get(group.id) ?? 0 : 0)

  const groupColumns: DataTableColumn<EnvironmentGroup>[] = [
    {
      key: 'name',
      header: 'Name',
      rowHeader: true,
      disableHiding: true,
      sortable: true,
      sortValue: (group) => group.displayName || group.id || '',
      exportValue: (group) => group.displayName || 'N/A',
      cell: (group) => <span className="font-medium">{group.displayName || 'N/A'}</span>,
    },
    {
      key: 'id',
      header: 'Group ID',
      sortable: true,
      sortValue: (group) => group.id ?? '',
      exportValue: (group) => group.id || 'N/A',
      className: 'font-mono text-xs',
      cell: (group) => group.id || 'N/A',
    },
    {
      key: 'parent',
      header: 'Parent group',
      sortable: true,
      sortValue: (group) => parentGroupLabel(group),
      exportValue: parentGroupLabel,
      className: 'text-xs',
      cell: (group) =>
        typeof group.parentGroupId === 'string' && group.parentGroupId.trim() ? (
          <>
            <div className="font-medium">{groupById.get(group.parentGroupId)?.displayName || 'Unknown group'}</div>
            <div className="font-mono text-[11px] text-(--portal-standard-muted)">{group.parentGroupId}</div>
          </>
        ) : (
          'N/A'
        ),
    },
    {
      key: 'children',
      header: 'Child groups',
      sortable: true,
      sortValue: (group) => childGroupIds(group).length,
      exportValue: (group) =>
        childGroupIds(group)
          .map((childId) => `${groupById.get(childId)?.displayName || 'Unknown group'} (${childId})`)
          .join('; '),
      className: 'text-xs',
      cell: (group) =>
        childGroupIds(group).length > 0 ? (
          <div className="space-y-1">
            {childGroupIds(group).map((childId) => (
              <div key={childId}>
                <div className="font-medium">{groupById.get(childId)?.displayName || 'Unknown group'}</div>
                <div className="font-mono text-[11px] text-(--portal-standard-muted)">{childId}</div>
              </div>
            ))}
          </div>
        ) : (
          '0'
        ),
    },
    ...(membershipIsKnown
      ? [
          {
            key: 'environments',
            header: 'Environments',
            sortable: true,
            sortValue: environmentCount,
            cell: environmentCount,
          } satisfies DataTableColumn<EnvironmentGroup>,
        ]
      : []),
    {
      key: 'description',
      header: 'Description',
      sortable: true,
      sortValue: (group) => group.description ?? '',
      exportValue: (group) => group.description || 'N/A',
      cell: (group) => group.description || 'N/A',
    },
    {
      key: 'actions',
      header: 'Actions',
      exportable: false,
      disableHiding: true,
      className: 'text-right',
      cell: (group) => {
        const groupName = group.displayName || group.id || 'this group'
        return (
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="portal-btn portal-btn-secondary portal-btn-xs"
              disabled={!group.id}
              onClick={() => setFormModal({ open: true, group })}
            >
              Edit<span className="sr-only"> {groupName}</span>
            </button>
            <button
              type="button"
              className="portal-btn portal-btn-secondary portal-btn-xs"
              disabled={!group.id}
              onClick={() => setMembershipModal({ open: true, group })}
            >
              Environments<span className="sr-only"> in {groupName}</span>
            </button>
            <button
              type="button"
              className="portal-btn portal-btn-danger portal-btn-xs"
              disabled={!group.id}
              onClick={() => setDeleteModal({ open: true, group })}
            >
              Delete<span className="sr-only"> {groupName}</span>
            </button>
          </div>
        )
      },
    },
  ]

  return (
    <div className="min-w-0">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-(--portal-standard-text) dark:text-white">Environment groups</h2>
          <p className="text-sm text-(--portal-standard-muted)">
            Group environments to apply shared governance rules. Use the actions on each row to edit a group,
            manage its environments, or delete it.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="portal-btn portal-btn-secondary portal-btn-sm"
            disabled={loading}
            onClick={() => {
              void loadGroups()
              void loadEnvironments()
            }}
          >
            <ArrowPathIcon className="h-4 w-4" aria-hidden="true" />
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
          <button
            type="button"
            className="portal-btn portal-btn-primary portal-btn-sm"
            onClick={() => setFormModal({ open: true, group: null })}
          >
            <PlusIcon className="h-4 w-4" aria-hidden="true" />
            Create group
          </button>
        </div>
      </div>

      <div aria-live="polite">
        {loading && <p className="mb-4 text-sm text-(--portal-standard-muted)">Loading environment groups…</p>}
        {actionMessage && (
          <div className="mb-4 rounded-md border border-(--portal-standard-success-text)/30 bg-(--portal-standard-success-bg) px-4 py-3 text-sm text-(--portal-standard-success-text)">
            {actionMessage}
          </div>
        )}
      </div>
      {error && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) px-4 py-3 text-sm text-(--portal-standard-danger-text)"
        >
          {error}
        </div>
      )}
      {environmentsError && (
        <div
          role="status"
          className="mb-4 rounded-md border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) px-4 py-3 text-sm text-(--portal-standard-warning-text)"
        >
          {environmentsError} Environment counts and the environment picker are unavailable until they load.
        </div>
      )}

      <section>
        <DataTable<EnvironmentGroup>
          caption="Environment groups"
          columns={groupColumns}
          rows={groups}
          getRowKey={(group, idx) => group.id || `group-${idx}`}
          defaultSort={{ key: 'name', direction: 'asc' }}
          state={loading && groups.length === 0 ? 'loading' : error && groups.length === 0 ? 'error' : undefined}
          errorMessage="Environment groups could not be loaded."
          onRetry={() => {
            void loadGroups()
            void loadEnvironments()
          }}
          emptyMessage={
            <span className="flex flex-col items-center gap-3">
              <span>No environment groups found.</span>
              <button
                type="button"
                className="portal-btn portal-btn-primary portal-btn-sm"
                onClick={() => setFormModal({ open: true, group: null })}
              >
                <PlusIcon className="h-4 w-4" aria-hidden="true" />
                Create your first group
              </button>
            </span>
          }
          filteredEmptyMessage="No environment groups match your search."
          search={{
            label: 'Search environment groups',
            labelVisuallyHidden: true,
            placeholder: 'Search by name, ID, or description…',
            searchValue: (group) => `${group.displayName ?? ''} ${group.id ?? ''} ${group.description ?? ''}`,
          }}
          exportFileName="environment-groups.csv"
        />
      </section>

      <details className="mt-6 rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel)">
        <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-(--portal-standard-text)">
          Operation status
        </summary>
        <div className="border-t border-(--portal-standard-border) px-4 py-4">
          <p className="mb-3 text-sm text-(--portal-standard-muted)">
            Group membership changes run asynchronously. Pick an environment to load its recent operations, then
            check the status of one.
          </p>

          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[240px] flex-1">
              <label
                htmlFor="environment-group-operations-environment"
                className="mb-1 block text-sm font-medium text-(--portal-standard-text)"
              >
                Environment
              </label>
              <select
                id="environment-group-operations-environment"
                className="portal-input w-full px-3 py-2 text-sm"
                value={operationEnvironmentId}
                onChange={(event) => setOperationEnvironmentId(event.target.value)}
              >
                <option value="">— Select an environment —</option>
                {sortedEnvironments.map((environment) => (
                  <option key={environment.id} value={environment.id}>
                    {environment.displayName}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-[280px] flex-1">
              <label
                htmlFor="environment-group-operations-operation"
                className="mb-1 block text-sm font-medium text-(--portal-standard-text)"
              >
                Operation
              </label>
              <select
                id="environment-group-operations-operation"
                className="portal-input w-full px-3 py-2 text-sm"
                value={selectedOperationId}
                onChange={(event) => setSelectedOperationId(event.target.value)}
              >
                <option value="">Select an operation</option>
                {operationIds.map((id) => (
                  <option key={id} value={id}>
                    {formatOperationLabel(id)}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              className="portal-btn portal-btn-secondary portal-btn-sm"
              disabled={!selectedOperationId.trim()}
              onClick={() => {
                void (async () => {
                  try {
                    const response = await fetch(
                      `/api/power-platform/environmentmanagement/environment-group-operations/${encodeURIComponent(selectedOperationId.trim())}`
                    )
                    const data = await response.json().catch(() => ({}))
                    registerOperationIds(collectOperationIds(data))

                    const opId = selectedOperationId.trim()
                    if (opId && data && typeof data === 'object') {
                      setOperationMetadata((prev) => {
                        const updated = {
                          ...prev,
                          [opId]: {
                            ...prev[opId],
                            name: typeof data.name === 'string' ? data.name : prev[opId]?.name,
                            status: typeof data.status === 'string' ? data.status : prev[opId]?.status,
                            startTime: typeof data.startTime === 'string' ? data.startTime : prev[opId]?.startTime,
                            environmentId:
                              typeof data.environmentId === 'string'
                                ? data.environmentId
                                : prev[opId]?.environmentId,
                          },
                        }
                        if (typeof window !== 'undefined') {
                          try {
                            window.localStorage.setItem(OPERATION_METADATA_STORAGE_KEY, JSON.stringify(updated))
                          } catch {
                            // Ignore storage errors.
                          }
                        }
                        return updated
                      })
                    }
                    setOperationStatus(JSON.stringify(data, null, 2))
                  } catch (err) {
                    setOperationStatus(
                      JSON.stringify(
                        { error: err instanceof Error ? err.message : 'Failed to fetch operation status' },
                        null,
                        2
                      )
                    )
                  }
                })()
              }}
            >
              Check status
            </button>
            <button
              type="button"
              className="portal-btn portal-btn-secondary portal-btn-sm"
              disabled={operationIds.length === 0}
              onClick={() => {
                setOperationIds([])
                setSelectedOperationId('')
                setOperationMetadata({})
                setOperationStatus('')
                if (typeof window !== 'undefined') {
                  window.localStorage.removeItem(OPERATION_HISTORY_STORAGE_KEY)
                  window.localStorage.removeItem(OPERATION_METADATA_STORAGE_KEY)
                }
              }}
            >
              Clear list
            </button>
          </div>

          <div aria-live="polite">
            {operationsLoading && (
              <p className="mt-2 text-xs text-(--portal-standard-muted)">
                Loading operations for selected environment…
              </p>
            )}
            {operationsError && <p className="mt-2 text-xs text-(--portal-standard-danger-text)">{operationsError}</p>}
          </div>

          {operationStatus && (
            <pre className="mt-3 overflow-auto rounded border border-(--portal-standard-border) bg-(--portal-standard-surface) p-3 text-xs">
              {operationStatus}
            </pre>
          )}
        </div>
      </details>

      {formModal.open && (
        <EnvironmentGroupFormModal
          key={formModal.group?.id ?? 'new-group'}
          group={formModal.group}
          groups={groups}
          onClose={() => setFormModal({ open: false, group: null })}
          onSaved={handleMutationCompleted}
        />
      )}

      {membershipModal.open && (
        <EnvironmentGroupMembershipModal
          key={membershipModal.group?.id ?? 'membership'}
          group={membershipModal.group}
          environments={environments}
          onClose={() => setMembershipModal({ open: false, group: null })}
          onChanged={handleMutationCompleted}
        />
      )}

      {deleteModal.open && (
        <DeleteEnvironmentGroupModal
          key={deleteModal.group?.id ?? 'delete'}
          group={deleteModal.group}
          onClose={() => setDeleteModal({ open: false, group: null })}
          onDeleted={handleMutationCompleted}
        />
      )}
    </div>
  )
}
