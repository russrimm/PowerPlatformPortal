'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useConfirm } from '@/components/ui/use-confirm'
import { classifyAuthFailure } from '@/lib/clientAuthRecovery'
import { MAX_TEAM_ROLE_CHANGES } from '@/lib/schemas/dataverseUserAccess'

interface TeamRole {
  roleId: string
  name: string
  isManaged: boolean
  businessUnitId: string | null
  businessUnitName: string | null
}

interface TeamSummary {
  teamId: string
  name: string
  teamType: number | null
  kind: string
  businessUnitName: string | null
}

interface RolesResponse {
  team: TeamSummary
  canHoldRoles: boolean
  assigned: { items: TeamRole[]; truncated: boolean }
  assignable: { items: TeamRole[]; truncated: boolean }
}

interface ItemResult {
  roleId: string
  roleName: string | null
  action: 'add' | 'remove'
  outcome: 'succeeded' | 'failed' | 'rejected' | 'skipped'
  reason?: string
  auditRecorded?: boolean
}

const REASON_TEXT: Record<string, string> = {
  not_in_business_unit: "the role is not in the team's business unit",
  already_assigned: 'the role is already assigned',
  not_assigned: 'the role is no longer assigned',
  denied: 'you do not have Dataverse permission to make this change',
  not_found: 'the role or team no longer exists',
  reauth_required: 'your sign-in expired; sign in again and retry',
  upstream_error: 'Dataverse returned an error',
}

/** A 401 is an expired session unless the route flags a consent or MFA gap that signing in again cannot fix. */
function unauthorizedMessage(status: number, body: unknown): string | null {
  if (status !== 401) return null
  const failure = classifyAuthFailure(status, body, 'team roles')
  return failure && failure.kind !== 'session'
    ? failure.message
    : 'Your sign-in session expired. Reload the page and sign in again.'
}

function describeResult(result: ItemResult): string {
  const name = result.roleName ?? result.roleId
  const verb = result.action === 'add' ? 'Add' : 'Remove'
  if (result.outcome === 'succeeded') {
    return `${verb} ${name}: done${result.auditRecorded === false ? ' (the audit record could not be saved)' : ''}`
  }
  if (result.outcome === 'skipped') return `${verb} ${name}: not attempted`
  return `${verb} ${name}: not changed — ${REASON_TEXT[result.reason ?? ''] ?? 'unknown error'}`
}

interface TeamRolesModalProps {
  isOpen: boolean
  onClose: () => void
  team: { teamid: string; name?: string } | null
  instanceUrl: string | null
  canEdit: boolean
  readOnlyMessage: string
}

/**
 * View and change a Dataverse team's security roles. Each change is applied
 * and reported individually; the list is reloaded after every submission so the
 * display reflects what Dataverse actually holds.
 */
export default function TeamRolesModal({ isOpen, onClose, team, instanceUrl, canEdit, readOnlyMessage }: TeamRolesModalProps) {
  const confirm = useConfirm()
  const [data, setData] = useState<RolesResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toAdd, setToAdd] = useState<Set<string>>(new Set())
  const [toRemove, setToRemove] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const [results, setResults] = useState<ItemResult[] | null>(null)
  const requestSeq = useRef(0)

  const teamId = team?.teamid ?? null

  const load = useCallback(async () => {
    if (!teamId || !instanceUrl) return
    const seq = ++requestSeq.current
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(
        `/api/power-platform/dataverse/teams/${encodeURIComponent(teamId)}/roles?${new URLSearchParams({ instanceUrl })}`,
        { cache: 'no-store' },
      )
      const json = (await res.json().catch(() => null)) as (RolesResponse & { error?: string }) | null
      if (!res.ok || !json) {
        throw new Error(unauthorizedMessage(res.status, json) ?? (json?.error || `Failed to load team roles (HTTP ${res.status})`))
      }
      if (seq !== requestSeq.current) return
      setData(json)
    } catch (err) {
      if (seq !== requestSeq.current) return
      setData(null)
      setError(err instanceof Error ? err.message : 'Failed to load team roles')
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [teamId, instanceUrl])

  useEffect(() => {
    if (!isOpen) return
    setToAdd(new Set())
    setToRemove(new Set())
    setResults(null)
    setSearch('')
    void load()
    return () => {
      requestSeq.current += 1
    }
  }, [isOpen, load])

  const assignedIds = useMemo(
    () => new Set((data?.assigned.items ?? []).map((role) => role.roleId.toLowerCase())),
    [data],
  )
  const available = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (data?.assignable.items ?? []).filter(
      (role) => !assignedIds.has(role.roleId.toLowerCase()) && (!q || role.name.toLowerCase().includes(q)),
    )
  }, [data, assignedIds, search])

  const roleName = (id: string) =>
    [...(data?.assigned.items ?? []), ...(data?.assignable.items ?? [])].find((role) => role.roleId === id)?.name ?? id

  const toggleRoleSelection = (set: Set<string>, setter: (next: Set<string>) => void, id: string) => {
    const next = new Set(set)
    if (next.has(id)) next.delete(id)
    else {
      if (next.size >= MAX_TEAM_ROLE_CHANGES) return
      next.add(id)
    }
    setter(next)
  }

  const pendingCount = toAdd.size + toRemove.size
  const addLimitReached = toAdd.size >= MAX_TEAM_ROLE_CHANGES
  const removeLimitReached = toRemove.size >= MAX_TEAM_ROLE_CHANGES
  const exceedsChangeLimit = toAdd.size > MAX_TEAM_ROLE_CHANGES || toRemove.size > MAX_TEAM_ROLE_CHANGES
  const addLimitMessageId = 'team-role-add-limit'
  const removeLimitMessageId = 'team-role-remove-limit'

  const apply = async () => {
    if (!teamId || !instanceUrl || pendingCount === 0 || saving || exceedsChangeLimit) return
    const add = [...toAdd]
    const remove = [...toRemove]
    const parts = [
      add.length ? `Add: ${add.map(roleName).join(', ')}.` : '',
      remove.length ? `Remove: ${remove.map(roleName).join(', ')}.` : '',
    ].filter(Boolean)
    const host = (() => {
      try { return new URL(instanceUrl).host } catch { return instanceUrl }
    })()
    const confirmed = await confirm({
      title: `Change security roles for ${data?.team.name || team?.name || 'this team'}?`,
      description: `${parts.join(' ')} Environment: ${host}. Every member of the team gains or loses these roles' privileges.`,
      destructive: remove.length > 0,
      confirmText: 'Apply changes',
    })
    if (!confirmed) return

    setSaving(true)
    setResults(null)
    setError(null)
    try {
      const res = await fetch(`/api/power-platform/dataverse/teams/${encodeURIComponent(teamId)}/roles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceUrl, add, remove }),
      })
      const json = (await res.json().catch(() => null)) as { results?: ItemResult[]; error?: string } | null
      if (!res.ok || !Array.isArray(json?.results)) {
        throw new Error(unauthorizedMessage(res.status, json) ?? (json?.error || `Role update failed (HTTP ${res.status})`))
      }
      setResults(json.results)
      setToAdd(new Set())
      setToRemove(new Set())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Role update failed')
    } finally {
      setSaving(false)
      // Reload either way: a failed response does not prove that nothing changed.
      void load()
    }
  }

  if (!isOpen) return null

  const succeeded = results?.filter((r) => r.outcome === 'succeeded').length ?? 0

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>Security roles{data?.team.name || team?.name ? ` – ${data?.team.name || team?.name}` : ''}</DialogTitle>
          <DialogDescription>
            Roles assigned to a team apply to every member. Only roles from the team&apos;s business unit
            {data?.team.businessUnitName ? ` (${data.team.businessUnitName})` : ''} can be assigned.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">

        <p className="sr-only" role="status" aria-live="polite">
          {loading ? 'Loading team roles…' : saving ? 'Applying role changes…' : results ? `${succeeded} of ${results.length} changes applied.` : ''}
        </p>

        {error && <p className="portal-standard-status portal-standard-status-danger" role="alert">{error}</p>}

        {results && (
          <div
            className={`portal-standard-status ${succeeded === results.length ? 'portal-standard-status-success' : 'portal-standard-status-warning'}`}
            role="note"
          >
            <div>
              <p className="font-semibold">{succeeded} of {results.length} changes applied</p>
              <ul className="list-disc pl-5 text-xs font-normal">
                {results.map((result) => <li key={`${result.action}-${result.roleId}`}>{describeResult(result)}</li>)}
              </ul>
            </div>
          </div>
        )}

        {loading && !data && <div className="h-32 portal-card animate-pulse" aria-hidden="true" />}

        {data && !data.canHoldRoles && (
          <p className="text-sm">Access teams grant access to individual records and cannot be assigned security roles.</p>
        )}

        {data && data.canHoldRoles && (
          <div className="grid gap-4 md:grid-cols-2" aria-busy={loading}>
            <fieldset className="portal-card p-3">
              <legend className="text-sm font-semibold px-1">Assigned roles ({data.assigned.items.length})</legend>
              {data.assigned.truncated && <p className="text-xs portal-standard-muted">This list reached its size limit and may be incomplete.</p>}
              {data.assigned.items.length === 0 ? (
                <p className="text-sm">This team has no security roles.</p>
              ) : (
                <ul className="space-y-1 max-h-72 overflow-y-auto">
                  {data.assigned.items.map((role) => (
                    <li key={role.roleId}>
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={toRemove.has(role.roleId)}
                          onChange={() => toggleRoleSelection(toRemove, setToRemove, role.roleId)}
                          disabled={!canEdit || saving || (removeLimitReached && !toRemove.has(role.roleId))}
                          aria-describedby={removeLimitMessageId}
                          title={!canEdit ? readOnlyMessage : undefined}
                        />
                        <span>{role.name}</span>
                        {role.isManaged && <span className="text-xs portal-standard-muted">Managed</span>}
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-xs portal-standard-muted mt-2">Select roles to remove.</p>
              <p id={removeLimitMessageId} className="text-xs portal-standard-muted mt-1" aria-live="polite">
                {removeLimitReached
                  ? `You can remove up to ${MAX_TEAM_ROLE_CHANGES} roles in one request. Clear a selected role to choose another.`
                  : `You can remove up to ${MAX_TEAM_ROLE_CHANGES} roles in one request.`}
              </p>
            </fieldset>

            <fieldset className="portal-card p-3">
              <legend className="text-sm font-semibold px-1">Available roles</legend>
              <label htmlFor="team-role-search" className="block text-xs font-medium mb-1">Filter roles</label>
              <input
                id="team-role-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="portal-standard-input block w-full text-sm mb-2"
              />
              {data.assignable.truncated && <p className="text-xs portal-standard-muted">This list reached its size limit and may be incomplete.</p>}
              {available.length === 0 ? (
                <p className="text-sm">No other roles are available.</p>
              ) : (
                <ul className="space-y-1 max-h-60 overflow-y-auto">
                  {available.map((role) => (
                    <li key={role.roleId}>
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={toAdd.has(role.roleId)}
                          onChange={() => toggleRoleSelection(toAdd, setToAdd, role.roleId)}
                          disabled={!canEdit || saving || (addLimitReached && !toAdd.has(role.roleId))}
                          aria-describedby={addLimitMessageId}
                          title={!canEdit ? readOnlyMessage : undefined}
                        />
                        <span>{role.name}</span>
                        {role.isManaged && <span className="text-xs portal-standard-muted">Managed</span>}
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-xs portal-standard-muted mt-2">Select roles to add.</p>
              <p id={addLimitMessageId} className="text-xs portal-standard-muted mt-1" aria-live="polite">
                {addLimitReached
                  ? `You can add up to ${MAX_TEAM_ROLE_CHANGES} roles in one request. Clear a selected role to choose another.`
                  : `You can add up to ${MAX_TEAM_ROLE_CHANGES} roles in one request.`}
              </p>
            </fieldset>
          </div>
        )}

        </DialogBody>
        <DialogFooter>
          {!canEdit && <p className="text-xs portal-standard-muted mr-auto self-center">{readOnlyMessage}</p>}
          <button type="button" className="portal-btn portal-btn-secondary" onClick={onClose} disabled={saving}>
            Close
          </button>
          {canEdit && data?.canHoldRoles && (
            <button
              type="button"
              className="portal-btn portal-btn-primary"
              onClick={() => void apply()}
              disabled={pendingCount === 0 || saving || loading || exceedsChangeLimit}
            >
              {saving ? 'Applying…' : pendingCount === 0 ? 'Apply changes' : `Apply ${pendingCount} change${pendingCount === 1 ? '' : 's'}`}
            </button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
