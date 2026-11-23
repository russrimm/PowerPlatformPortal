'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowPathIcon,
  DocumentDuplicateIcon,
  PlusIcon,
  ShieldCheckIcon,
} from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

import CopyRoleModal from './components/CopyRoleModal'
import CreateRoleModal from './components/CreateRoleModal'
import RolePrivilegesModal from './components/RolePrivilegesModal'
import {
  type PowerPlatformEnvironment,
  type SecurityRole,
  environmentInstanceUrl,
  environmentKey,
  environmentLabel,
  readError,
} from './types'
import { formatCalendarDate } from '@/lib/time'

function formatDate(iso: string | null) {
  return formatCalendarDate(iso)
}

export default function SecurityRolesPage() {
  const [environments, setEnvironments] = useState<PowerPlatformEnvironment[]>([])
  const [selectedEnvKey, setSelectedEnvKey] = useState('')
  const [roles, setRoles] = useState<SecurityRole[]>([])
  const [loadingEnvs, setLoadingEnvs] = useState(true)
  const [loadingRoles, setLoadingRoles] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showManaged, setShowManaged] = useState(false)

  const [createOpen, setCreateOpen] = useState(false)
  const [privilegesRole, setPrivilegesRole] = useState<SecurityRole | null>(null)
  const [copyRole, setCopyRole] = useState<SecurityRole | null>(null)

  const selectedEnv = useMemo(
    () => environments.find((env) => environmentKey(env) === selectedEnvKey) ?? null,
    [environments, selectedEnvKey],
  )
  const instanceUrl = selectedEnv ? environmentInstanceUrl(selectedEnv) ?? null : null

  const loadRequestRef = useRef(0)

  const loadRoles = useCallback(async (url: string | null) => {
    const requestId = ++loadRequestRef.current
    if (!url) {
      setRoles([])
      setLoadingRoles(false)
      return
    }
    setLoadingRoles(true)
    setError(null)
    setRoles([])
    try {
      const res = await fetch(
        `/api/power-platform/dataverse/security-roles?${new URLSearchParams({ instanceUrl: url })}`,
      )
      if (!res.ok) throw new Error(await readError(res, 'Failed to load security roles'))
      const json = (await res.json()) as { value: SecurityRole[] }
      if (requestId !== loadRequestRef.current) return
      setRoles(json.value)
    } catch (err) {
      if (requestId !== loadRequestRef.current) return
      setRoles([])
      setError(err instanceof Error ? err.message : 'Failed to load security roles')
    } finally {
      if (requestId === loadRequestRef.current) setLoadingRoles(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const loadEnvironments = async () => {
      try {
        const res = await fetch('/api/power-platform/environments')
        if (!res.ok) throw new Error(await readError(res, 'Failed to load environments'))
        const json = (await res.json()) as { value?: PowerPlatformEnvironment[] }
        const dataverseEnvs = (json.value ?? []).filter((env) => environmentInstanceUrl(env))
        if (cancelled) return
        setEnvironments(dataverseEnvs)
        if (dataverseEnvs[0]) setSelectedEnvKey(environmentKey(dataverseEnvs[0]))
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load environments')
        }
      } finally {
        if (!cancelled) setLoadingEnvs(false)
      }
    }
    void loadEnvironments()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    void loadRoles(instanceUrl)
  }, [instanceUrl, loadRoles])

  const visibleRoles = useMemo(
    () => (showManaged ? roles : roles.filter((role) => !role.isManaged)),
    [roles, showManaged],
  )

  const roleColumns: DataTableColumn<SecurityRole>[] = [
    {
      key: 'role',
      header: 'Role',
      rowHeader: true,
      disableHiding: true,
      sortable: true,
      sortValue: (role) => role.name,
      exportValue: (role) => role.name,
      cell: (role) => (
        <>
          <button
            type="button"
            onClick={() => setPrivilegesRole(role)}
            className="text-sm font-medium text-(--portal-standard-info-text) hover:underline text-left"
          >
            {role.name}
          </button>
          {role.description && (
            <div className="text-xs text-(--portal-standard-muted) mt-0.5 max-w-md truncate">
              {role.description}
            </div>
          )}
        </>
      ),
    },
    {
      key: 'businessUnit',
      header: 'Business unit',
      sortable: true,
      sortValue: (role) => role.businessUnitName,
      exportValue: (role) => role.businessUnitName ?? '',
      cell: (role) => role.businessUnitName ?? '—',
    },
    {
      key: 'source',
      header: 'Source',
      sortable: true,
      sortValue: (role) => (role.isManaged ? 'Managed' : 'Unmanaged'),
      cell: (role) => (
        <span
          className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
            role.isManaged
              ? 'bg-(--portal-standard-surface) text-(--portal-standard-text)'
              : 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
          }`}
        >
          {role.isManaged ? 'Managed' : 'Unmanaged'}
        </span>
      ),
    },
    {
      key: 'modified',
      header: 'Modified',
      sortable: true,
      sortValue: (role) => (role.modifiedOn ? new Date(role.modifiedOn) : null),
      exportValue: (role) => role.modifiedOn ?? '',
      cell: (role) => <span className="text-(--portal-standard-muted)">{formatDate(role.modifiedOn)}</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      headerVisuallyHidden: true,
      exportable: false,
      disableHiding: true,
      className: 'text-right',
      cell: (role) => (
        <div className="flex justify-end gap-2">
          <button
            type="button"
            aria-label={`Permissions for ${role.name}`}
            onClick={() => setPrivilegesRole(role)}
            className="px-2.5 py-1.5 text-xs rounded border border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
          >
            Permissions
          </button>
          <button
            type="button"
            aria-label={`Copy ${role.name} to another environment`}
            onClick={() => setCopyRole(role)}
            className="flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
          >
            <DocumentDuplicateIcon className="h-3.5 w-3.5" />
            Copy
          </button>
        </div>
      ),
    },
  ]

  return (
    <div className="min-h-screen p-4 sm:p-6 lg:p-8">
      <div className="max-w-7xl mx-auto">
        <PageHeader
          title="Dataverse security roles"
          description="Create a security role, set its table permissions, and copy it — privileges included — into another environment."
          icon={ShieldCheckIcon}
          accent="blue"
          className="!mb-6"
        />

        <div className="portal-card p-4 mb-4 flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-56">
            <label
              htmlFor="env-select"
              className="block text-xs font-medium text-(--portal-standard-text) mb-1"
            >
              Environment
            </label>
            {loadingEnvs ? (
              <div className="h-9 bg-(--portal-standard-surface) rounded animate-pulse" />
            ) : (
              <select
                id="env-select"
                value={selectedEnvKey}
                onChange={(e) => setSelectedEnvKey(e.target.value)}
                className="block w-full rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
              >
                {environments.length === 0 && <option value="">No Dataverse environments</option>}
                {environments.map((env) => (
                  <option key={environmentKey(env)} value={environmentKey(env)}>
                    {environmentLabel(env)}
                  </option>
                ))}
              </select>
            )}
          </div>

          <button
            type="button"
            onClick={() => void loadRoles(instanceUrl)}
            disabled={loadingRoles || !instanceUrl}
            className="flex items-center gap-1.5 px-3 py-2 text-sm rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50"
          >
            <ArrowPathIcon className={`h-4 w-4 ${loadingRoles ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            disabled={!instanceUrl}
            className="flex items-center gap-1.5 px-3 py-2 text-sm rounded bg-(--portal-standard-action) text-white hover:bg-(--portal-standard-action-hover) disabled:opacity-50"
          >
            <PlusIcon className="h-4 w-4" />
            New role
          </button>
        </div>

        <DataTable<SecurityRole>
          caption="Security roles"
          columns={roleColumns}
          rows={visibleRoles}
          loadedCount={roles.length}
          getRowKey={(role) => role.roleId}
          state={loadingRoles ? 'loading' : error ? 'error' : undefined}
          errorMessage={error ?? undefined}
          onRetry={instanceUrl ? () => void loadRoles(instanceUrl) : undefined}
          emptyMessage={
            roles.length === 0
              ? 'No security roles found. Select a Dataverse-enabled environment, or create your first role.'
              : 'No security roles found. Include managed roles to see more.'
          }
          filteredEmptyMessage="No security roles match your search. Try adjusting it or include managed roles."
          search={{
            label: 'Search security roles',
            labelVisuallyHidden: true,
            placeholder: 'Search roles by name or description…',
            searchValue: (role) => `${role.name} ${role.description ?? ''}`,
          }}
          toolbar={
            <label className="flex min-h-10 items-center gap-2 text-sm text-(--portal-standard-text)">
              <input
                type="checkbox"
                checked={showManaged}
                onChange={(e) => setShowManaged(e.target.checked)}
                className="rounded border-(--portal-standard-border)"
              />
              Include managed roles
            </label>
          }
          columnPicker={{ storageKey: 'portal360.power-platform.security-roles.columns' }}
          exportFileName="dataverse-security-roles.csv"
        />
      </div>

      <CreateRoleModal
        instanceUrl={instanceUrl}
        environmentLabel={selectedEnv ? environmentLabel(selectedEnv) : ''}
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={async (roleId, name) => {
          setCreateOpen(false)
          await loadRoles(instanceUrl)
          setPrivilegesRole({
            roleId,
            name,
            description: null,
            isManaged: false,
            isCustomizable: true,
            canBeDeleted: true,
            businessUnitId: null,
            businessUnitName: null,
            roleTemplateId: null,
            createdOn: null,
            modifiedOn: null,
          })
        }}
      />

      <RolePrivilegesModal
        instanceUrl={instanceUrl}
        role={privilegesRole}
        isOpen={privilegesRole !== null}
        onClose={() => setPrivilegesRole(null)}
        onSaved={() => void loadRoles(instanceUrl)}
      />

      <CopyRoleModal
        role={copyRole}
        sourceInstanceUrl={instanceUrl}
        sourceEnvironmentLabel={selectedEnv ? environmentLabel(selectedEnv) : ''}
        environments={environments}
        isOpen={copyRole !== null}
        onClose={() => setCopyRole(null)}
      />
    </div>
  )
}
