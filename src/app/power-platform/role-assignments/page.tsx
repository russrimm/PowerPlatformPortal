'use client'

import { useApiCall } from '@/app/hooks/useApiCall'
import { KeyIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { getCsrfCookieCandidates } from '@/lib/authCookies'
import { describeCollectionError } from '@/lib/hooks/useCollection'
import { useConfirm } from '@/components/ui/use-confirm'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { useEffect, useMemo, useRef, useState } from 'react'

interface RoleAssignment {
  id: string
  name: string
  type: string
  principalId?: string
  principalName?: string
  principalType?: string
  roleDefinitionId?: string
  roleDefinitionName?: string
  scope?: string
  environmentId?: string
  [key: string]: unknown
}

interface RoleAssignmentsResponse {
  value: RoleAssignment[]
  nextLink?: string
}

interface RoleDefinition {
  roleDefinitionId?: string
  roleDefinitionName?: string
  permissions?: string[]
  scopeTemplate?: string
  isBuiltInRoleCatalog?: boolean
}

interface RoleDefinitionsResponse {
  value: RoleDefinition[]
}

interface CreateAssignmentForm {
  principalObjectId: string
  principalType: string
  roleDefinitionId: string
  scope: string
}

interface TenantInfo {
  tenantId?: string
}

interface PrincipalOption {
  id: string
  displayName: string
  principalType: 'User' | 'Group' | 'ServicePrincipal'
  subtitle?: string
}

interface PrincipalOptionsResponse {
  value: PrincipalOption[]
}

function getCsrfTokenFromCookie(): string | null {
  if (typeof document === 'undefined') return null

  const cookieNames = getCsrfCookieCandidates()

  for (const name of cookieNames) {
    const cookie = document.cookie
      .split('; ')
      .find((entry) => entry.startsWith(`${name}=`))

    if (cookie) {
      const value = decodeURIComponent(cookie.split('=')[1] ?? '')
      const token = value.split('|')[0] || null
      if (token) {
        return token
      }
    }
  }

  return null
}

async function getCsrfToken(): Promise<string | null> {
  const cookieToken = getCsrfTokenFromCookie()
  if (cookieToken) {
    return cookieToken
  }

  try {
    const response = await fetch('/api/auth/csrf')
    if (!response.ok) {
      return null
    }

    const data = (await response.json()) as { csrfToken?: string }
    return data.csrfToken || null
  } catch {
    return null
  }
}

const roleDefinitionColumns: DataTableColumn<RoleDefinition>[] = [
  {
    key: 'name',
    header: 'Role name',
    rowHeader: true,
    disableHiding: true,
    sortable: true,
    sortValue: (role) => role.roleDefinitionName || role.roleDefinitionId || '',
    exportValue: (role) => role.roleDefinitionName || role.roleDefinitionId || '',
    cell: (role) => (
      <span className="text-sm font-medium text-(--portal-standard-text)">
        {role.roleDefinitionName || role.roleDefinitionId || 'Unnamed role'}
      </span>
    ),
  },
  {
    key: 'id',
    header: 'Role definition ID',
    sortable: true,
    sortValue: (role) => role.roleDefinitionId || '',
    exportValue: (role) => role.roleDefinitionId || '',
    cell: (role) => (
      <span className="font-mono text-xs text-(--portal-standard-muted)">{role.roleDefinitionId || '—'}</span>
    ),
  },
  {
    key: 'scopeTemplate',
    header: 'Scope template',
    sortable: true,
    sortValue: (role) => role.scopeTemplate || '',
    exportValue: (role) => role.scopeTemplate || '',
    cell: (role) => <span className="text-xs text-(--portal-standard-muted)">{role.scopeTemplate || '—'}</span>,
  },
  {
    key: 'permissions',
    header: 'Permissions',
    exportValue: (role) => (role.permissions ?? []).join('; '),
    cell: (role) => {
      const permissions = role.permissions ?? []
      return permissions.length === 0 ? (
        <span className="text-xs text-(--portal-standard-muted)">—</span>
      ) : (
        <div className="flex max-w-sm flex-wrap gap-1">
          {permissions.map((permission) => (
            <span
              key={permission}
              className="inline-block rounded bg-(--portal-standard-surface) px-1.5 py-0.5 font-mono text-xs text-(--portal-standard-text)"
            >
              {permission}
            </span>
          ))}
        </div>
      )
    },
  },
  {
    key: 'source',
    header: 'Source',
    sortable: true,
    sortValue: (role) => (role.isBuiltInRoleCatalog ? 'Built-in' : 'Custom'),
    exportValue: (role) => (role.isBuiltInRoleCatalog ? 'Built-in' : 'Custom'),
    cell: (role) =>
      role.isBuiltInRoleCatalog ? (
        <span className="inline-flex items-center rounded bg-(--portal-standard-info-bg) px-2 py-0.5 text-xs font-medium text-(--portal-standard-info-text)">
          Built-in
        </span>
      ) : (
        <span className="inline-flex items-center rounded bg-(--portal-standard-warning-bg) px-2 py-0.5 text-xs font-medium text-(--portal-standard-warning-text)">
          Custom
        </span>
      ),
  },
]

export default function PowerPlatformRoleAssignmentsPage() {
  const confirm = useConfirm()
  const { data, loading, error, refetch } = useApiCall<RoleAssignmentsResponse>('/api/power-platform/role-assignments')
  const {
    data: roleDefinitionData,
    loading: loadingRoleDefinitions,
    error: roleDefinitionError,
  } = useApiCall<RoleDefinitionsResponse>('/api/power-platform/role-definitions')

  // Scope selector: tenant | environment | environment-group
  const [activeScope, setActiveScope] = useState<'tenant' | 'environment' | 'environment-group'>('tenant')
  const [envId, setEnvId] = useState('')
  const [groupId, setGroupId] = useState('')
  const [scopedAssignments, setScopedAssignments] = useState<RoleAssignment[]>([])
  const [scopedLoading, setScopedLoading] = useState(false)
  const [scopedError, setScopedError] = useState<string | null>(null)
  const [scopedTruncated, setScopedTruncated] = useState(false)

  const [submitError, setSubmitError] = useState<string | null>(null)
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [deletingAssignmentId, setDeletingAssignmentId] = useState<string | null>(null)
  const [form, setForm] = useState<CreateAssignmentForm>({
    principalObjectId: '',
    principalType: 'User',
    roleDefinitionId: '',
    scope: '',
  })
  const [principalSearch, setPrincipalSearch] = useState('')
  const [principalOptions, setPrincipalOptions] = useState<PrincipalOption[]>([])
  const [loadingPrincipalOptions, setLoadingPrincipalOptions] = useState(false)
  const [principalOptionsError, setPrincipalOptionsError] = useState<string | null>(null)
  const [principalDirectory, setPrincipalDirectory] = useState<PrincipalOption[]>([])
  const [principalDirectoryFailed, setPrincipalDirectoryFailed] = useState(false)
  const [isPrincipalDropdownOpen, setIsPrincipalDropdownOpen] = useState(false)
  const principalComboboxRef = useRef<HTMLDivElement | null>(null)
  
  const roleAssignments = useMemo(() => data?.value || [], [data])
  const roleDefinitions = useMemo(() => roleDefinitionData?.value || [], [roleDefinitionData])
  const roleNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const role of roleDefinitions) {
      if (role.roleDefinitionId && role.roleDefinitionName) {
        map.set(role.roleDefinitionId, role.roleDefinitionName)
      }
    }
    return map
  }, [roleDefinitions])
  const principalById = useMemo(() => {
    const map = new Map<string, PrincipalOption>()
    for (const principal of principalDirectory) {
      map.set(principal.id, principal)
    }
    return map
  }, [principalDirectory])

  useEffect(() => {
    let cancelled = false

    async function loadTenantScope() {
      try {
        const response = await fetch('/api/graph/tenant-info')
        if (!response.ok) {
          return
        }

        const tenant = (await response.json()) as TenantInfo
        if (tenant.tenantId && !cancelled) {
          setForm((prev) => {
            if (prev.scope.trim().length > 0) {
              return prev
            }

            return {
              ...prev,
              scope: `/tenants/${tenant.tenantId}`,
            }
          })
        }
      } catch {
        // Non-blocking: user can still enter scope manually if lookup fails.
      }
    }

    void loadTenantScope()

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let cancelled = false

    const timer = setTimeout(async () => {
      setLoadingPrincipalOptions(true)
      setPrincipalOptionsError(null)

      try {
        const params = new URLSearchParams({ maxItems: '2000' })
        if (principalSearch.trim()) {
          params.set('search', principalSearch.trim())
        }

        const response = await fetch(`/api/power-platform/role-assignments/principals?${params.toString()}`)
        if (!response.ok) {
          throw { status: response.status }
        }

        const payload = (await response.json()) as PrincipalOptionsResponse
        if (!cancelled) {
          setPrincipalOptions(payload.value || [])
        }
      } catch (error) {
        if (!cancelled) {
          setPrincipalOptions([])
          setPrincipalOptionsError(describeCollectionError(error, 'principals').message)
        }
      } finally {
        if (!cancelled) {
          setLoadingPrincipalOptions(false)
        }
      }
    }, 250)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [principalSearch])

  useEffect(() => {
    let cancelled = false

    async function loadPrincipalDirectory() {
      try {
        const response = await fetch('/api/power-platform/role-assignments/principals?maxItems=3000')
        if (!response.ok) {
          if (!cancelled) setPrincipalDirectoryFailed(true)
          return
        }

        const payload = (await response.json()) as PrincipalOptionsResponse
        if (!cancelled) {
          setPrincipalDirectory(payload.value || [])
        }
      } catch {
        if (!cancelled) {
          setPrincipalDirectory([])
          setPrincipalDirectoryFailed(true)
        }
      }
    }

    void loadPrincipalDirectory()

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    function onDocumentMouseDown(event: MouseEvent) {
      if (!principalComboboxRef.current) {
        return
      }

      const target = event.target as Node
      if (!principalComboboxRef.current.contains(target)) {
        setIsPrincipalDropdownOpen(false)
      }
    }

    function onDocumentKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setIsPrincipalDropdownOpen(false)
      }
    }

    document.addEventListener('mousedown', onDocumentMouseDown)
    document.addEventListener('keydown', onDocumentKeyDown)

    return () => {
      document.removeEventListener('mousedown', onDocumentMouseDown)
      document.removeEventListener('keydown', onDocumentKeyDown)
    }
  }, [])

  function getScopeBaseUrl(): string {
    if (activeScope === 'environment' && envId.trim()) {
      return `/api/power-platform/environments/${encodeURIComponent(envId.trim())}/role-assignments`
    }
    if (activeScope === 'environment-group' && groupId.trim()) {
      return `/api/power-platform/environment-groups/${encodeURIComponent(groupId.trim())}/role-assignments`
    }
    return '/api/power-platform/role-assignments'
  }

  const scopedRequestRef = useRef(0)

  async function loadScopedAssignments() {
    const url = getScopeBaseUrl()
    const requestId = ++scopedRequestRef.current
    setScopedLoading(true)
    setScopedError(null)
    setScopedAssignments([])
    setScopedTruncated(false)
    try {
      const response = await fetch(url)
      if (!response.ok) {
        const errData = (await response.json().catch(() => ({}))) as { error?: string }
        throw new Error(errData.error || `Request failed (${response.status})`)
      }
      const payload = (await response.json()) as RoleAssignmentsResponse
      if (requestId !== scopedRequestRef.current) return
      setScopedAssignments(payload.value || [])
      setScopedTruncated(Boolean(payload.nextLink))
    } catch (err) {
      if (requestId === scopedRequestRef.current) {
        setScopedError(err instanceof Error ? err.message : 'Failed to load role assignments')
      }
    } finally {
      if (requestId === scopedRequestRef.current) setScopedLoading(false)
    }
  }

  // Active assignments depending on current scope tab
  const activeAssignments = activeScope === 'tenant' ? roleAssignments : scopedAssignments
  const activeLoading = activeScope === 'tenant' ? loading : scopedLoading
  const activeError = activeScope === 'tenant' ? error : scopedError
  const activeTruncated = activeScope === 'tenant' ? Boolean(data?.nextLink) : scopedTruncated

  function handleSelectPrincipal(option: PrincipalOption) {
    setPrincipalSearch(option.displayName)
    setIsPrincipalDropdownOpen(false)
    setForm((prev) => ({
      ...prev,
      principalObjectId: option.id,
      principalType: option.principalType,
    }))
  }

  function getSelectedScopeDescription() {
    if (activeScope === 'environment' && envId.trim()) {
      return `environment ${envId.trim()}`
    }
    if (activeScope === 'environment-group' && groupId.trim()) {
      return `environment group ${groupId.trim()}`
    }
    if (form.scope.trim()) {
      return form.scope.trim()
    }
    return 'the selected scope'
  }

  async function handleCreateAssignment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    setSubmitError(null)
    setSubmitSuccess(null)

    if (!form.principalObjectId.trim()) {
      setSubmitError('Select a principal from the dropdown before creating the assignment.')
      return
    }

    setSubmitting(true)
    const csrf = await getCsrfToken()
    if (!csrf) {
      setSubmitting(false)
      setSubmitError('CSRF token not found. Refresh the page and try again.')
      return
    }

    try {
      const baseUrl = getScopeBaseUrl()
      const response = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-csrf-token': csrf,
        },
        body: JSON.stringify(form),
      })

      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string; details?: unknown }
        throw new Error(data.error || 'Failed to create role assignment')
      }

      setSubmitSuccess('Role assignment created successfully.')
      if (activeScope === 'tenant') {
        await refetch()
      } else {
        await loadScopedAssignments()
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to create role assignment')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleDeleteAssignment(roleAssignmentId: string, description: string, scopeDescription: string) {
    const confirmed = await confirm({
      title: 'Remove role assignment?',
      description: `This removes ${description}. The principal loses this role at scope "${scopeDescription}" immediately; it can be reassigned later if needed.`,
      destructive: true,
      confirmText: 'Remove assignment',
    })
    if (!confirmed) return

    setSubmitError(null)
    setSubmitSuccess(null)

    setDeletingAssignmentId(roleAssignmentId)
    const csrf = await getCsrfToken()
    if (!csrf) {
      setDeletingAssignmentId(null)
      setSubmitError('CSRF token not found. Refresh the page and try again.')
      return
    }

    try {
      const baseUrl = getScopeBaseUrl()
      const response = await fetch(`${baseUrl}/${encodeURIComponent(roleAssignmentId)}`, {
        method: 'DELETE',
        headers: {
          'x-csrf-token': csrf,
        },
      })

      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string }
        throw new Error(data.error || 'Failed to delete role assignment')
      }

      setSubmitSuccess('Role assignment deleted successfully.')
      if (activeScope === 'tenant') {
        await refetch()
      } else {
        await loadScopedAssignments()
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to delete role assignment')
    } finally {
      setDeletingAssignmentId(null)
    }
  }

  function describeAssignment(assignment: RoleAssignment) {
    const principal = assignment.principalId ? principalById.get(assignment.principalId) : undefined
    const principalDisplayName = assignment.principalName || principal?.displayName || 'N/A'
    const roleId = assignment.roleDefinitionId || ''
    const roleFriendlyName = assignment.roleDefinitionName || (roleId ? roleNameById.get(roleId) : undefined)
    const roleLabel = roleFriendlyName && roleId
      ? `${roleFriendlyName} (${roleId})`
      : roleFriendlyName || roleId || 'N/A'
    return {
      principalDisplayName,
      roleLabel,
      principalType: assignment.principalType || principal?.principalType,
    }
  }

  const assignmentColumns: DataTableColumn<RoleAssignment>[] = [
    {
      key: 'name',
      header: 'Name',
      rowHeader: true,
      disableHiding: true,
      sortable: true,
      sortValue: (assignment) => assignment.name || '',
      exportValue: (assignment) => assignment.name || '',
      cell: (assignment) => (
        <>
          <div className="text-sm font-medium text-(--portal-standard-text)">{assignment.name || 'N/A'}</div>
          <div className="max-w-xs truncate text-xs text-(--portal-standard-muted)">{assignment.id}</div>
        </>
      ),
    },
    {
      key: 'principal',
      header: 'Principal',
      sortable: true,
      sortValue: (assignment) => assignment.principalId || '',
      exportValue: (assignment) => assignment.principalId || '',
      cell: (assignment) => {
        const { principalType } = describeAssignment(assignment)
        return (
          <>
            <div className="text-sm text-(--portal-standard-text)">{assignment.principalId || 'N/A'}</div>
            {principalType && <div className="text-xs text-(--portal-standard-muted)">{principalType}</div>}
          </>
        )
      },
    },
    {
      key: 'principalDisplayName',
      header: 'Principal display name',
      sortable: true,
      sortValue: (assignment) => describeAssignment(assignment).principalDisplayName,
      cell: (assignment) => describeAssignment(assignment).principalDisplayName,
    },
    {
      key: 'role',
      header: 'Role',
      sortable: true,
      sortValue: (assignment) => describeAssignment(assignment).roleLabel,
      cell: (assignment) => describeAssignment(assignment).roleLabel,
    },
    {
      key: 'scope',
      header: 'Scope',
      sortable: true,
      sortValue: (assignment) => assignment.scope || '',
      cell: (assignment) => (
        <div className="max-w-xs truncate" title={assignment.scope || ''}>
          {assignment.scope || 'N/A'}
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Type',
      sortable: true,
      sortValue: (assignment) => assignment.type || '',
      cell: (assignment) => <span className="text-(--portal-standard-muted)">{assignment.type || 'N/A'}</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      exportable: false,
      disableHiding: true,
      className: 'text-right',
      cell: (assignment) => (
        <button
          type="button"
          aria-label={`${deletingAssignmentId === assignment.id ? 'Deleting' : 'Delete'} role assignment ${assignment.name || assignment.id || ''}`.trim()}
          onClick={() => {
            if (!assignment.id) return
            const { principalDisplayName, roleLabel } = describeAssignment(assignment)
            const target = principalDisplayName || assignment.principalId || assignment.id
            const description = `role "${roleLabel}" for ${target} (assignment ${assignment.id})`
            const scopeDescription = assignment.scope?.trim() || getSelectedScopeDescription()
            void handleDeleteAssignment(assignment.id, description, scopeDescription)
          }}
          disabled={!assignment.id || deletingAssignmentId !== null}
          className="inline-flex items-center px-3 py-1 rounded border border-(--portal-standard-danger-text)/30 text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg) disabled:opacity-50 text-xs font-medium"
        >
          {deletingAssignmentId === assignment.id ? 'Deleting...' : 'Delete'}
        </button>
      ),
    },
  ]

  return (
    <div className="min-h-screen p-4 sm:p-6 lg:p-8">
      <div className="max-w-7xl mx-auto">
        <PageHeader
          title="Power Platform Role Assignments"
          description="Manage role-based access control (RBAC) assignments for Power Platform resources"
          icon={KeyIcon}
          accent="blue"
          className="!mb-6 sm:!mb-8"
        />

        {principalDirectoryFailed && (
          <p role="status" className="mb-4 portal-standard-status portal-standard-status-warning">
            Principal names couldn&apos;t be loaded, so some assignments show object IDs instead of names.
          </p>
        )}

        {/* Scope selector tabs */}
        <div className="mb-6 bg-(--portal-standard-panel) rounded-lg shadow p-4">
          <div className="flex flex-wrap gap-2 mb-4">
            {((['tenant', 'environment', 'environment-group'] as const)).map((scope) => (
              <button
                key={scope}
                type="button"
                aria-pressed={activeScope === scope}
                onClick={() => {
                  scopedRequestRef.current += 1
                  setScopedLoading(false)
                  setActiveScope(scope)
                  setScopedAssignments([])
                  setScopedTruncated(false)
                  setScopedError(null)
                  setSubmitError(null)
                  setSubmitSuccess(null)
                }}
                className={`px-4 py-2 rounded text-sm font-medium transition-colors ${
                  activeScope === scope
                    ? 'bg-(--portal-standard-action) text-white'
                    : 'bg-(--portal-standard-surface) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
                }`}
              >
                {scope === 'tenant' ? 'Tenant' : scope === 'environment' ? 'Environment' : 'Environment Group'}
              </button>
            ))}
          </div>

          {activeScope === 'environment' && (
            <div className="flex flex-col sm:flex-row gap-2 items-start sm:items-end">
              <div className="flex-1">
                <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                  Environment ID
                </label>
                <input
                  aria-label="Environment ID"
                  type="text"
                  value={envId}
                  onChange={(e) => setEnvId(e.target.value)}
                  placeholder="e.g. 00000000-0000-0000-0000-000000000000"
                  className="w-full px-3 py-2 border border-(--portal-standard-border) rounded bg-(--portal-standard-panel) text-sm font-mono"
                />
              </div>
              <button
                type="button"
                onClick={() => { void loadScopedAssignments() }}
                disabled={!envId.trim() || scopedLoading}
                className="px-4 py-2 rounded bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) disabled:opacity-50 text-white text-sm font-medium"
              >
                {scopedLoading ? 'Loading...' : 'Load'}
              </button>
            </div>
          )}

          {activeScope === 'environment-group' && (
            <div className="flex flex-col sm:flex-row gap-2 items-start sm:items-end">
              <div className="flex-1">
                <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                  Environment group ID
                </label>
                <input
                  aria-label="Environment group ID"
                  type="text"
                  value={groupId}
                  onChange={(e) => setGroupId(e.target.value)}
                  placeholder="e.g. 00000000-0000-0000-0000-000000000000"
                  className="w-full px-3 py-2 border border-(--portal-standard-border) rounded bg-(--portal-standard-panel) text-sm font-mono"
                />
              </div>
              <button
                type="button"
                onClick={() => { void loadScopedAssignments() }}
                disabled={!groupId.trim() || scopedLoading}
                className="px-4 py-2 rounded bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) disabled:opacity-50 text-white text-sm font-medium"
              >
                {scopedLoading ? 'Loading...' : 'Load'}
              </button>
            </div>
          )}
        </div>

        <div className="bg-(--portal-standard-panel) rounded-lg shadow p-4 sm:p-6 mb-6">
          <h2 className="text-lg sm:text-xl font-semibold text-(--portal-standard-text) dark:text-white mb-4">
            Create role assignment
          </h2>

          <form className="grid grid-cols-1 md:grid-cols-2 gap-4" onSubmit={handleCreateAssignment}>
            <div>
              <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Principal
              </label>
              <div className="relative" ref={principalComboboxRef}>
                <input
                  aria-label="Principal"
                  type="text"
                  role="combobox"
                  aria-expanded={isPrincipalDropdownOpen}
                  aria-controls="principal-combobox-listbox"
                  aria-autocomplete="list"
                  value={principalSearch}
                  onFocus={() => setIsPrincipalDropdownOpen(true)}
                  onChange={(event) => {
                    setIsPrincipalDropdownOpen(true)
                    setPrincipalSearch(event.target.value)
                    setForm((prev) => ({ ...prev, principalObjectId: '' }))
                  }}
                  onClick={() => setIsPrincipalDropdownOpen(true)}
                  placeholder="Search users, groups, or service principals"
                  className="w-full px-3 py-2 pr-9 border border-(--portal-standard-border) rounded bg-(--portal-standard-panel) text-sm"
                  required
                />
                <button
                  type="button"
                  aria-label={isPrincipalDropdownOpen ? 'Close principal list' : 'Open principal list'}
                  onClick={() => setIsPrincipalDropdownOpen((prev) => !prev)}
                  className="absolute inset-y-0 right-0 px-3 text-(--portal-standard-muted)"
                >
                  {isPrincipalDropdownOpen ? '▲' : '▼'}
                </button>

                {isPrincipalDropdownOpen && (
                  <div
                    id="principal-combobox-listbox"
                    role="listbox"
                    className="absolute z-20 mt-1 w-full max-h-56 overflow-auto border border-(--portal-standard-border) rounded bg-(--portal-standard-panel) shadow-lg"
                  >
                    {loadingPrincipalOptions && (
                      <div className="px-3 py-2 text-xs text-(--portal-standard-muted)">Loading principals...</div>
                    )}

                    {!loadingPrincipalOptions && principalOptionsError && (
                      <div className="px-3 py-2 text-xs text-(--portal-standard-danger-text)">Couldn&apos;t load principals. Try again.</div>
                    )}

                    {!loadingPrincipalOptions && !principalOptionsError && principalOptions.length === 0 && (
                      <div className="px-3 py-2 text-xs text-(--portal-standard-muted)">No principals found.</div>
                    )}

                    {!loadingPrincipalOptions && principalOptions.length > 0 && principalOptions.map((option) => (
                      <button
                        type="button"
                        role="option"
                        aria-selected={form.principalObjectId === option.id}
                        key={`${option.principalType}-${option.id}`}
                        onClick={() => handleSelectPrincipal(option)}
                        className="w-full text-left px-3 py-2 hover:bg-(--portal-standard-border)/30 border-b last:border-b-0 border-(--portal-standard-border)"
                      >
                        <div className="text-sm text-(--portal-standard-text)">{option.displayName}</div>
                        <div className="text-xs text-(--portal-standard-muted)">
                          {option.principalType}
                          {option.subtitle ? ` • ${option.subtitle}` : ''}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="mt-2 text-xs text-(--portal-standard-muted)">
                Selected object ID: <span className="font-mono">{form.principalObjectId || 'None selected'}</span>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Principal Type
              </label>
              <select
                aria-label="Principal type"
                value={form.principalType}
                onChange={(event) => setForm((prev) => ({ ...prev, principalType: event.target.value }))}
                className="w-full px-3 py-2 border border-(--portal-standard-border) rounded bg-(--portal-standard-panel) text-sm"
              >
                <option value="User">User</option>
                <option value="Group">Group</option>
                <option value="ServicePrincipal">ServicePrincipal</option>
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Role Definition
              </label>
              <select
                aria-label="Role definition"
                value={form.roleDefinitionId}
                onChange={(event) => setForm((prev) => ({ ...prev, roleDefinitionId: event.target.value }))}
                className="w-full px-3 py-2 border border-(--portal-standard-border) rounded bg-(--portal-standard-panel) text-sm"
                required
              >
                <option value="">Select role</option>
                {roleDefinitions.map((role, index) => {
                  const id = role.roleDefinitionId || ''
                  const name = role.roleDefinitionName || id || `Role ${index + 1}`
                  return (
                    <option key={id || `${name}-${index}`} value={id}>
                      {name} ({id})
                    </option>
                  )
                })}
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-(--portal-standard-text) mb-1">
                Scope
              </label>
              <input
                aria-label="Scope"
                type="text"
                value={form.scope}
                onChange={(event) => setForm((prev) => ({ ...prev, scope: event.target.value }))}
                placeholder="/tenants/<tenantId> or narrower scope"
                className="w-full px-3 py-2 border border-(--portal-standard-border) rounded bg-(--portal-standard-panel) text-sm"
                required
              />
            </div>

            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center px-4 py-2 rounded bg-(--portal-standard-action) hover:bg-(--portal-standard-action-hover) disabled:opacity-50 text-white text-sm font-medium"
              >
                {submitting ? 'Creating...' : 'Create assignment'}
              </button>
            </div>
          </form>

          {loadingRoleDefinitions && (
            <p className="mt-3 text-sm text-(--portal-standard-muted)">Loading role definitions...</p>
          )}
          {roleDefinitionError && (
            <p className="mt-3 text-sm text-(--portal-standard-danger-text)">{roleDefinitionError}</p>
          )}
          {submitError && (
            <p className="mt-3 text-sm text-(--portal-standard-danger-text)">{submitError}</p>
          )}
          {principalOptionsError && (
            <p className="mt-3 text-sm text-(--portal-standard-danger-text)">{principalOptionsError}</p>
          )}
          {submitSuccess && (
            <p className="mt-3 text-sm text-(--portal-standard-success-text)">{submitSuccess}</p>
          )}
        </div>

        <div className="bg-(--portal-standard-panel) rounded-lg shadow p-4 sm:p-6">
          <h2 className="mb-4 text-lg sm:text-xl font-semibold text-(--portal-standard-text) dark:text-white">
            Role assignments
            {activeAssignments.length > 0 && (
              <span className="ml-2 text-sm font-normal text-(--portal-standard-muted)">
                ({activeAssignments.length}{activeTruncated ? '+' : ''})
              </span>
            )}
          </h2>
          <DataTable<RoleAssignment>
            caption="Role assignments"
            columns={assignmentColumns}
            rows={activeAssignments}
            getRowKey={(assignment, index) => assignment.id || `assignment-${index}`}
            state={activeLoading ? 'loading' : activeError ? 'error' : undefined}
            errorMessage={activeError ?? undefined}
            onRetry={() => {
              if (activeScope === 'tenant') void refetch()
              else void loadScopedAssignments()
            }}
            emptyMessage={
              activeScope === 'tenant'
                ? 'No role assignments found.'
                : 'Enter an ID above and click Load to view role assignments.'
            }
            filteredEmptyMessage="No role assignments match your search."
            truncation={{
              complete: !activeTruncated,
              noun: 'role assignments',
              action: 'Use the Power Platform admin center to review the complete list.',
            }}
            search={{
              label: 'Search role assignments',
              labelVisuallyHidden: true,
              placeholder: 'Search by name, principal, role, or scope…',
              searchValue: (assignment) => {
                const { principalDisplayName, roleLabel } = describeAssignment(assignment)
                return [
                  assignment.name,
                  assignment.id,
                  assignment.principalId,
                  principalDisplayName,
                  roleLabel,
                  assignment.scope,
                ].filter(Boolean).join(' ')
              },
            }}
            columnPicker={{ storageKey: 'portal360.power-platform.role-assignments.columns' }}
            exportFileName="power-platform-role-assignments.csv"
          />
        </div>
        {/* Role Definitions reference */}
        <div className="bg-(--portal-standard-panel) rounded-lg shadow overflow-hidden mt-6">
          <div className="px-4 sm:px-6 py-3 sm:py-4 border-b border-(--portal-standard-border) flex items-center justify-between">
            <div>
              <h2 className="text-lg sm:text-xl font-semibold text-(--portal-standard-text) dark:text-white">
                Available Role Definitions
                {roleDefinitions.length > 0 && (
                  <span className="ml-2 text-sm font-normal text-(--portal-standard-muted)">({roleDefinitions.length})</span>
                )}
              </h2>
              <p className="text-xs text-(--portal-standard-muted) mt-0.5">
                Reference catalog of Power Platform RBAC roles available for assignment
              </p>
            </div>
          </div>

          <div className="p-4 sm:p-6">
            <DataTable<RoleDefinition>
              caption="Role definitions"
              columns={roleDefinitionColumns}
              rows={roleDefinitions}
              getRowKey={(role, index) => role.roleDefinitionId || `role-${index}`}
              state={loadingRoleDefinitions ? 'loading' : roleDefinitionError ? 'error' : undefined}
              errorMessage={roleDefinitionError ?? undefined}
              emptyMessage="No role definitions found."
              filteredEmptyMessage="No role definitions match your search."
              search={{
                label: 'Search role definitions',
                labelVisuallyHidden: true,
                placeholder: 'Search by role name, ID, or permission…',
                searchValue: (role) =>
                  [role.roleDefinitionName, role.roleDefinitionId, role.scopeTemplate, ...(role.permissions ?? [])]
                    .filter(Boolean)
                    .join(' '),
              }}
              columnPicker={{ storageKey: 'portal360.power-platform.role-definitions.columns' }}
              exportFileName="power-platform-role-definitions.csv"
            />
          </div>
        </div>
      </div>
    </div>
  )
}
