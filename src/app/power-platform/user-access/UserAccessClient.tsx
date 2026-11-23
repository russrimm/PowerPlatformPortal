'use client'
import UserNameWithPresence from '@/components/UserNameWithPresence'

import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowPathIcon, MagnifyingGlassIcon, UserCircleIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

import type {
  AccessSection,
  DataverseUserSummary,
  EffectiveRole,
  FieldSecurityProfileAssignment,
  RecordShare,
  SectionStatus,
  TeamKind,
  UserAccessResult,
  UserTeam,
} from '@/lib/dataverse/userAccessTypes'
import {
  type PowerPlatformEnvironment,
  environmentInstanceUrl,
  environmentKey,
  environmentLabel,
  readError,
} from '../security-roles/types'
import { formatCalendarDate } from '@/lib/time'

const TEAM_KIND_LABELS: Record<TeamKind, string> = {
  owner: 'Owner team',
  access: 'Access team',
  entraSecurityGroup: 'Entra security group team',
  microsoft365Group: 'Microsoft 365 group team',
  unknown: 'Team',
}

const STATUS_MESSAGES: Record<Exclude<SectionStatus, 'ok'>, string> = {
  partial: 'Some of this information could not be loaded, so this list may be incomplete.',
  truncated: 'This list reached its size limit and may be incomplete.',
  denied: 'You do not have Dataverse permission to read this information.',
  failed: 'This information could not be loaded. Refresh to try again.',
}

type RoleFilter = 'all' | 'direct' | 'team'
type RoleSortKey = 'name' | 'businessUnit' | 'source'

function entraGroupUrl(objectId: string): string {
  return `https://entra.microsoft.com/#view/Microsoft_AAD_IAM/GroupDetailsMenuBlade/~/Overview/groupId/${encodeURIComponent(objectId)}`
}

function SectionNotice({ status }: { status: SectionStatus }) {
  if (status === 'ok') return null
  const tone = status === 'denied' || status === 'failed' ? 'portal-standard-status-danger' : 'portal-standard-status-warning'
  return (
    <p className={`portal-standard-status ${tone} mb-3`} role="note">
      {STATUS_MESSAGES[status]}
    </p>
  )
}

function Section<T>({
  title,
  description,
  section,
  emptyText,
  children,
}: {
  title: string
  description: string
  section: AccessSection<T>
  emptyText: string
  children: React.ReactNode
}) {
  const loaded = section.status !== 'denied' && section.status !== 'failed'
  return (
    <section className="portal-card p-4 mb-4" aria-labelledby={`${title.replace(/\W+/g, '-')}-heading`}>
      <h2 id={`${title.replace(/\W+/g, '-')}-heading`} className="text-lg font-semibold mb-1">
        {title}
        {loaded && <span className="portal-standard-muted text-sm font-normal"> ({section.items.length})</span>}
      </h2>
      <p className="portal-standard-muted text-sm mb-3">{description}</p>
      <SectionNotice status={section.status} />
      {loaded && section.items.length === 0 ? <p className="text-sm">{emptyText}</p> : null}
      {loaded && section.items.length > 0 ? children : null}
    </section>
  )
}

function TeamKindBadge({ kind }: { kind: TeamKind }) {
  return <span className="portal-badge portal-badge-neutral portal-badge-plain">{TEAM_KIND_LABELS[kind]}</span>
}

const EFFECTIVE_ROLE_COLUMNS: DataTableColumn<EffectiveRole>[] = [
  {
    key: 'name',
    header: 'Role',
    sortable: true,
    cell: (role) => (
      <>
        <span className="font-medium">{role.name}</span>
        {role.isManaged && <span className="portal-standard-muted text-xs"> · Managed</span>}
      </>
    ),
    exportValue: (role) => role.name,
  },
  { key: 'businessUnit', header: 'Role business unit', sortable: true, cell: (role) => role.businessUnitName ?? '—' },
  {
    key: 'source',
    header: 'Source',
    sortable: true,
    cell: (role) =>
      role.source === 'direct' ? (
        <span className="portal-badge portal-badge-success portal-badge-plain">Direct</span>
      ) : (
        <span className="inline-flex flex-wrap items-center gap-2">
          <span>{role.teamName ?? 'Team'}</span>
          {role.teamKind && <TeamKindBadge kind={role.teamKind} />}
        </span>
      ),
  },
]

const MEMBER_TEAM_COLUMNS: DataTableColumn<UserTeam>[] = [
  {
    key: 'name',
    header: 'Team',
    cell: (team) => (
      <>
        {team.name}
        {team.isDefault && <span className="portal-standard-muted text-xs"> · Default business unit team</span>}
      </>
    ),
  },
  {
    key: 'kind',
    header: 'Type',
    cell: (team) => (
      <span className="inline-flex flex-wrap items-center gap-2">
        <TeamKindBadge kind={team.kind} />
        {team.entraObjectId && (team.kind === 'entraSecurityGroup' || team.kind === 'microsoft365Group') && (
          <a className="text-xs hover:underline" href={entraGroupUrl(team.entraObjectId)} target="_blank" rel="noopener noreferrer">
            Open group in Microsoft Entra<span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
      </span>
    ),
  },
  { key: 'businessUnit', header: 'Business unit', cell: (team) => team.businessUnitName ?? '—' },
]

const ACCESS_TEAM_COLUMNS: DataTableColumn<UserTeam>[] = [
  { key: 'record', header: 'Record', cell: (team) => team.regardingRecordName ?? team.regardingRecordId ?? team.name },
  { key: 'table', header: 'Table', cell: (team) => team.regardingTable ?? '—' },
  { key: 'template', header: 'Template', cell: (team) => team.templateName ?? (team.templateId ? team.templateId : 'User-created access team') },
]

const RECORD_SHARE_COLUMNS: DataTableColumn<RecordShare>[] = [
  { key: 'table', header: 'Table', cell: (share) => share.table || '—' },
  { key: 'recordId', header: 'Record ID', className: 'font-mono text-xs break-all', cell: (share) => share.recordId },
  {
    key: 'sharedWith',
    header: 'Shared with',
    cell: (share) => (share.principalType === 'user' ? 'User directly' : `Team: ${share.teamName ?? share.principalId}`),
  },
  { key: 'rights', header: 'Rights', cell: (share) => share.rights.join(', ') || '—' },
  { key: 'changedOn', header: 'Changed', cell: (share) => (share.changedOn ? formatCalendarDate(share.changedOn) : '—') },
]

const FIELD_SECURITY_PROFILE_COLUMNS: DataTableColumn<FieldSecurityProfileAssignment>[] = [
  { key: 'name', header: 'Profile', cell: (profile) => profile.name },
  {
    key: 'source',
    header: 'Source',
    cell: (profile) => (profile.source === 'direct' ? 'Direct' : `Team: ${profile.teamName ?? profile.teamId}`),
  },
]

export default function UserAccessClient() {
  const [environments, setEnvironments] = useState<PowerPlatformEnvironment[]>([])
  const [loadingEnvs, setLoadingEnvs] = useState(true)
  const [selectedEnvKey, setSelectedEnvKey] = useState('')
  const [envError, setEnvError] = useState<string | null>(null)

  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [results, setResults] = useState<DataverseUserSummary[] | null>(null)
  const [resultsTruncated, setResultsTruncated] = useState(false)

  const [selectedUser, setSelectedUser] = useState<DataverseUserSummary | null>(null)
  const [access, setAccess] = useState<UserAccessResult | null>(null)
  const [loadingAccess, setLoadingAccess] = useState(false)
  const [accessError, setAccessError] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState('')

  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all')
  const [roleSearch, setRoleSearch] = useState('')
  const [roleSort, setRoleSort] = useState<{ key: RoleSortKey; dir: 'asc' | 'desc' }>({ key: 'name', dir: 'asc' })

  // Responses for a previous environment or user must never overwrite the current view.
  const requestSeq = useRef(0)

  const selectedEnv = useMemo(
    () => environments.find((env) => environmentKey(env) === selectedEnvKey) ?? null,
    [environments, selectedEnvKey],
  )
  const instanceUrl = selectedEnv ? environmentInstanceUrl(selectedEnv) ?? null : null

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const res = await fetch('/api/power-platform/environments')
        if (!res.ok) throw new Error(await readError(res, 'Failed to load environments'))
        const json = (await res.json()) as { value?: PowerPlatformEnvironment[] }
        const dataverseEnvs = (json.value ?? []).filter((env) => environmentInstanceUrl(env))
        if (cancelled) return
        setEnvironments(dataverseEnvs)
        if (dataverseEnvs[0]) setSelectedEnvKey(environmentKey(dataverseEnvs[0]))
      } catch (err) {
        if (!cancelled) setEnvError(err instanceof Error ? err.message : 'Failed to load environments')
      } finally {
        if (!cancelled) setLoadingEnvs(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  const changeEnvironment = (key: string) => {
    requestSeq.current += 1
    setSelectedEnvKey(key)
    setResults(null)
    setResultsTruncated(false)
    setSearchError(null)
    setSelectedUser(null)
    setAccess(null)
    setAccessError(null)
    setLoadingAccess(false)
    setSearching(false)
    setStatusMessage('')
  }

  const runSearch = async (event: FormEvent) => {
    event.preventDefault()
    const term = query.trim()
    if (!instanceUrl || term.length < 2) {
      setSearchError('Enter at least 2 characters to search.')
      return
    }
    const seq = ++requestSeq.current
    setSearching(true)
    setSearchError(null)
    setResults(null)
    setSelectedUser(null)
    setAccess(null)
    setAccessError(null)
    setLoadingAccess(false)
    try {
      const res = await fetch(
        `/api/power-platform/dataverse/user-access/users?${new URLSearchParams({ instanceUrl, q: term })}`,
      )
      if (!res.ok) throw new Error(await readError(res, 'User search failed'))
      const json = (await res.json()) as { value: DataverseUserSummary[]; truncated: boolean }
      if (seq !== requestSeq.current) return
      setResults(json.value)
      setResultsTruncated(json.truncated)
      setStatusMessage(`${json.value.length} user${json.value.length === 1 ? '' : 's'} found${json.truncated ? ', more matches exist' : ''}.`)
    } catch (err) {
      if (seq !== requestSeq.current) return
      setSearchError(err instanceof Error ? err.message : 'User search failed')
      setStatusMessage('User search failed.')
    } finally {
      if (seq === requestSeq.current) setSearching(false)
    }
  }

  const loadAccess = useCallback(
    async (user: DataverseUserSummary) => {
      if (!instanceUrl) return
      const seq = ++requestSeq.current
      setSelectedUser(user)
      setLoadingAccess(true)
      setAccessError(null)
      setStatusMessage(`Loading access for ${user.fullName || user.id}…`)
      try {
        const res = await fetch(
          `/api/power-platform/dataverse/user-access?${new URLSearchParams({ instanceUrl, userId: user.id })}`,
          { cache: 'no-store' },
        )
        if (!res.ok) throw new Error(await readError(res, 'Failed to load user access'))
        const json = (await res.json()) as UserAccessResult
        if (seq !== requestSeq.current) return
        setAccess(json)
        setStatusMessage(`Access loaded for ${json.user.fullName || json.user.id}.`)
      } catch (err) {
        if (seq !== requestSeq.current) return
        setAccess(null)
        setAccessError(err instanceof Error ? err.message : 'Failed to load user access')
        setStatusMessage('Loading user access failed.')
      } finally {
        if (seq === requestSeq.current) setLoadingAccess(false)
      }
    },
    [instanceUrl],
  )

  const effectiveRoles = useMemo(() => {
    if (!access) return []
    const all: EffectiveRole[] = [...access.directRoles.items, ...access.inheritedRoles.items]
    const q = roleSearch.trim().toLowerCase()
    const filtered = all.filter((role) => {
      if (roleFilter !== 'all' && role.source !== roleFilter) return false
      if (!q) return true
      return [role.name, role.businessUnitName, role.teamName, role.roleId]
        .some((value) => value?.toLowerCase().includes(q))
    })
    const value = (role: EffectiveRole) =>
      roleSort.key === 'name' ? role.name
        : roleSort.key === 'businessUnit' ? role.businessUnitName ?? ''
          : role.source === 'direct' ? 'Direct' : `Team ${role.teamName ?? ''}`
    return filtered.sort((a, b) => {
      const result = value(a).localeCompare(value(b), undefined, { sensitivity: 'base' })
      return roleSort.dir === 'asc' ? result : -result
    })
  }, [access, roleFilter, roleSearch, roleSort])

  const rolesStatus: SectionStatus = useMemo(() => {
    if (!access) return 'ok'
    const statuses = [access.directRoles.status, access.inheritedRoles.status]
    if (statuses.every((s) => s === 'denied')) return 'denied'
    if (statuses.every((s) => s === 'denied' || s === 'failed')) return 'failed'
    if (statuses.some((s) => s === 'denied' || s === 'failed' || s === 'partial')) return 'partial'
    if (statuses.some((s) => s === 'truncated')) return 'truncated'
    return 'ok'
  }, [access])

  const memberTeams = access?.teams.items.filter((team) => team.kind !== 'access') ?? []
  const accessTeams = access?.teams.items.filter((team) => team.kind === 'access') ?? []

  const teamsSection = (items: UserTeam[]): AccessSection<UserTeam> =>
    access ? { status: access.teams.status, items } : { status: 'ok', items: [] }

  return (
    <div className="min-h-screen p-4 sm:p-6 lg:p-8">
      <div className="max-w-7xl mx-auto">
        <PageHeader
          eyebrow="Power Platform"
          title="Dataverse user access"
          description="See what a user can do in a Dataverse environment and why: direct security roles, roles inherited from teams, team memberships, record shares, and field security profiles. This page is read-only."
          icon={UserCircleIcon}
          accent="blue"
          scope={selectedEnv ? environmentLabel(selectedEnv) : undefined}
        />

        <p className="sr-only" role="status" aria-live="polite">{statusMessage}</p>

        <div className="portal-card p-4 mb-4 flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-56">
            <label htmlFor="user-access-env" className="block text-xs font-medium mb-1">
              Environment
            </label>
            {loadingEnvs ? (
              <div className="h-9 rounded animate-pulse portal-standard-input" aria-hidden="true" />
            ) : (
              <select
                id="user-access-env"
                value={selectedEnvKey}
                onChange={(e) => changeEnvironment(e.target.value)}
                className="portal-standard-input block w-full text-sm"
              >
                {environments.length === 0 && <option value="">No Dataverse environments</option>}
                {environments.map((env) => (
                  <option key={environmentKey(env)} value={environmentKey(env)}>
                    {environmentLabel(env)}
                  </option>
                ))}
              </select>
            )}
            {envError && <p className="portal-standard-status portal-standard-status-danger mt-2" role="alert">{envError}</p>}
          </div>

          <form className="flex-[2] min-w-64 flex items-end gap-2" onSubmit={(e) => void runSearch(e)} role="search">
            <div className="flex-1">
              <label htmlFor="user-access-search" className="block text-xs font-medium mb-1">
                Find a user by name, email, or user name
              </label>
              <input
                id="user-access-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                minLength={2}
                maxLength={100}
                autoComplete="off"
                disabled={!instanceUrl}
                className="portal-standard-input block w-full text-sm"
              />
            </div>
            <button type="submit" className="portal-btn portal-btn-primary" disabled={!instanceUrl || searching}>
              <MagnifyingGlassIcon className="h-4 w-4" aria-hidden="true" />
              {searching ? 'Searching…' : 'Search'}
            </button>
          </form>
        </div>

        {searchError && <p className="portal-standard-status portal-standard-status-danger mb-4" role="alert">{searchError}</p>}

        {results && !selectedUser && (
          <section className="portal-card p-4 mb-4" aria-labelledby="user-results-heading">
            <h2 id="user-results-heading" className="text-lg font-semibold mb-2">Matching users</h2>
            {results.length === 0 ? (
              <p className="text-sm">No users match that search in this environment.</p>
            ) : (
              <ul className="divide-y divide-[var(--portal-standard-border)]">
                {results.map((user) => (
                  <li key={user.id}>
                    <button
                      type="button"
                      className="w-full text-left py-2 px-1 hover:underline focus-visible:underline"
                      onClick={() => void loadAccess(user)}
                    >
                      <span className="font-medium">{user.fullName || user.id}</span>
                      {user.isDisabled && <span className="portal-badge portal-badge-danger portal-badge-plain ml-2">Disabled</span>}
                      <span className="block text-xs portal-standard-muted">
                        {[user.email ?? user.domainName, user.businessUnitName, user.accessMode].filter(Boolean).join(' · ')}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {resultsTruncated && (
              <p className="portal-standard-muted text-xs mt-2">More users match. Refine the search to narrow the list.</p>
            )}
          </section>
        )}

        {selectedUser && (
          <div className="portal-card p-4 mb-4 flex flex-wrap items-center gap-3 justify-between">
            <div>
              <UserNameWithPresence userId={access?.user.entraObjectId}>
                <p className="font-semibold">{access?.user.fullName || selectedUser.fullName || selectedUser.id}</p>
              </UserNameWithPresence>
              <p className="text-xs portal-standard-muted">
                {[access?.user.email ?? selectedUser.email, access?.user.businessUnitName ?? selectedUser.businessUnitName]
                  .filter(Boolean)
                  .join(' · ')}
                {(access?.user.isDisabled ?? selectedUser.isDisabled) ? ' · Disabled' : ''}
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                className="portal-btn portal-btn-secondary"
                onClick={() => {
                  requestSeq.current += 1
                  setSelectedUser(null)
                  setAccess(null)
                  setAccessError(null)
                  setLoadingAccess(false)
                }}
              >
                Back to results
              </button>
              <button
                type="button"
                className="portal-btn portal-btn-secondary"
                onClick={() => void loadAccess(selectedUser)}
                disabled={loadingAccess}
              >
                <ArrowPathIcon className={`h-4 w-4 ${loadingAccess ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" />
                {loadingAccess ? 'Refreshing…' : 'Refresh'}
              </button>
            </div>
          </div>
        )}

        {accessError && <p className="portal-standard-status portal-standard-status-danger mb-4" role="alert">{accessError}</p>}

        {selectedUser && loadingAccess && !access && (
          <div className="space-y-2" aria-hidden="true">
            {[...Array(4)].map((_, i) => (
              <div key={i} className="h-20 portal-card animate-pulse" />
            ))}
          </div>
        )}

        {access && (
          <div aria-busy={loadingAccess}>
            <section className="portal-card p-4 mb-4" aria-labelledby="effective-roles-heading">
              <h2 id="effective-roles-heading" className="text-lg font-semibold mb-1">Effective security roles</h2>
              <p className="portal-standard-muted text-sm mb-3">
                Roles assigned directly to the user plus roles inherited from owner teams and Microsoft Entra group teams.
                Access teams grant record access only, not roles.
              </p>
              <SectionNotice status={rolesStatus} />
              {access.directRoles.status !== rolesStatus && access.directRoles.status !== 'ok' && (
                <p className="text-xs portal-standard-muted mb-2">Direct roles: {STATUS_MESSAGES[access.directRoles.status]}</p>
              )}
              {access.inheritedRoles.status !== rolesStatus && access.inheritedRoles.status !== 'ok' && (
                <p className="text-xs portal-standard-muted mb-2">Team roles: {STATUS_MESSAGES[access.inheritedRoles.status]}</p>
              )}
              <div className="flex flex-wrap gap-3 mb-3 items-end">
                <div>
                  <label htmlFor="role-source-filter" className="block text-xs font-medium mb-1">Source</label>
                  <select
                    id="role-source-filter"
                    value={roleFilter}
                    onChange={(e) => setRoleFilter(e.target.value as RoleFilter)}
                    className="portal-standard-input text-sm"
                  >
                    <option value="all">All roles</option>
                    <option value="direct">Direct only</option>
                    <option value="team">Inherited from teams only</option>
                  </select>
                </div>
                <div className="flex-1 min-w-56">
                  <label htmlFor="role-search" className="block text-xs font-medium mb-1">Filter roles</label>
                  <input
                    id="role-search"
                    type="search"
                    value={roleSearch}
                    onChange={(e) => setRoleSearch(e.target.value)}
                    placeholder="Role, business unit, or team"
                    className="portal-standard-input block w-full text-sm"
                  />
                </div>
              </div>
              {effectiveRoles.length === 0 ? (
                <p className="text-sm">
                  {rolesStatus === 'denied' || rolesStatus === 'failed'
                    ? 'No roles could be loaded.'
                    : 'No roles match the current filters.'}
                </p>
              ) : (
                <DataTable
                  caption="Effective security roles"
                  columns={EFFECTIVE_ROLE_COLUMNS}
                  rows={effectiveRoles}
                  getRowKey={(role) => `${role.source}-${role.teamId ?? 'direct'}-${role.roleId}`}
                  sort={{ key: roleSort.key, direction: roleSort.dir }}
                  onSortChange={(next) => setRoleSort({ key: next.key as RoleSortKey, dir: next.direction })}
                />
              )}
            </section>

            <Section
              title="Teams"
              description="Owner teams and Microsoft Entra group teams the user belongs to. Entra group team membership is managed in Microsoft Entra ID."
              section={teamsSection(memberTeams)}
              emptyText="The user is not a member of any owner or Entra group team."
            >
              <DataTable
                caption="Team memberships"
                columns={MEMBER_TEAM_COLUMNS}
                rows={memberTeams}
                getRowKey={(team) => team.teamId}
              />
            </Section>

            <Section
              title="Access teams"
              description="Record-specific access teams. Each grants access to one record, not a reusable role."
              section={teamsSection(accessTeams)}
              emptyText="The user is not a member of any access team."
            >
              <DataTable
                caption="Access team memberships"
                columns={ACCESS_TEAM_COLUMNS}
                rows={accessTeams}
                getRowKey={(team) => team.teamId}
              />
            </Section>

            <Section
              title="Record shares"
              description="Records explicitly shared with the user or with an owner or Entra group team the user belongs to. Access from ownership, roles, or hierarchy security is not listed."
              section={access.recordShares}
              emptyText="No records are explicitly shared with this user or their teams."
            >
              <DataTable
                caption="Record shares"
                columns={RECORD_SHARE_COLUMNS}
                rows={access.recordShares.items}
                getRowKey={(share) => share.id}
              />
            </Section>

            <Section
              title="Field security profiles"
              description="Field security profiles assigned to the user directly or through an owner or Entra group team."
              section={access.fieldSecurityProfiles}
              emptyText="No field security profiles are assigned."
            >
              <DataTable
                caption="Field security profiles"
                columns={FIELD_SECURITY_PROFILE_COLUMNS}
                rows={access.fieldSecurityProfiles.items}
                getRowKey={(profile) => `${profile.source}-${profile.teamId ?? 'direct'}-${profile.profileId}`}
              />
            </Section>
          </div>
        )}
      </div>
    </div>
  )
}
