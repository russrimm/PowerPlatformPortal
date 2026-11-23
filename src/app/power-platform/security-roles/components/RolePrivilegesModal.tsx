'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { MagnifyingGlassIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useConfirm } from '@/components/ui/use-confirm'

import {
  DEPTH_LABELS,
  PRIVILEGE_TYPES,
  type PrivilegeDepth,
  type PrivilegeDepthOrNone,
  type RolePrivilege,
  type SecurityRole,
  type TablePrivilege,
  type TableWithPrivileges,
  allowedDepths,
  readError,
} from '../types'

interface RolePrivilegesModalProps {
  instanceUrl: string | null
  role: SecurityRole | null
  isOpen: boolean
  onClose: () => void
  onSaved: () => void
}

/** Depth currently effective for a privilege: pending edit wins over the saved value. */
function effectiveDepth(
  privilegeName: string,
  saved: Map<string, PrivilegeDepth>,
  pending: Map<string, PrivilegeDepthOrNone>,
): PrivilegeDepthOrNone {
  return pending.get(privilegeName) ?? saved.get(privilegeName) ?? 'None'
}

export default function RolePrivilegesModal({
  instanceUrl,
  role,
  isOpen,
  onClose,
  onSaved,
}: RolePrivilegesModalProps) {
  const confirm = useConfirm()
  const [tables, setTables] = useState<TableWithPrivileges[]>([])
  const [savedDepths, setSavedDepths] = useState<Map<string, PrivilegeDepth>>(new Map())
  const [pending, setPending] = useState<Map<string, PrivilegeDepthOrNone>>(new Map())
  const [selectedTables, setSelectedTables] = useState<string[]>([])
  const [tableSearch, setTableSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!instanceUrl || !role) return
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams({ instanceUrl })
      const [tablesRes, privilegesRes] = await Promise.all([
        fetch(`/api/power-platform/dataverse/security-roles/tables?${params}`),
        fetch(
          `/api/power-platform/dataverse/security-roles/privileges?${new URLSearchParams({
            instanceUrl,
            roleId: role.roleId,
          })}`,
        ),
      ])

      if (!tablesRes.ok) throw new Error(await readError(tablesRes, 'Failed to load tables'))
      if (!privilegesRes.ok) {
        throw new Error(await readError(privilegesRes, 'Failed to load role privileges'))
      }

      const tablesJson = (await tablesRes.json()) as { value: TableWithPrivileges[] }
      const privilegesJson = (await privilegesRes.json()) as { value: RolePrivilege[] }

      const depths = new Map<string, PrivilegeDepth>()
      for (const p of privilegesJson.value) {
        if (p.privilegeName) depths.set(p.privilegeName, p.depth)
      }

      setTables(tablesJson.value)
      setSavedDepths(depths)
      setPending(new Map())
      // Open with the tables the role already touches so the grid is immediately useful.
      setSelectedTables(
        tablesJson.value
          .filter((t) => t.privileges.some((p) => depths.has(p.name)))
          .map((t) => t.logicalName),
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load role privileges')
    } finally {
      setLoading(false)
    }
  }, [instanceUrl, role])

  useEffect(() => {
    if (isOpen) {
      void load()
    } else {
      setTables([])
      setSavedDepths(new Map())
      setPending(new Map())
      setSelectedTables([])
      setTableSearch('')
      setError(null)
      setNotice(null)
    }
  }, [isOpen, load])

  const tablesByName = useMemo(
    () => new Map(tables.map((t) => [t.logicalName, t])),
    [tables],
  )

  const searchMatches = useMemo(() => {
    const q = tableSearch.trim().toLowerCase()
    if (!q) return []
    return tables
      .filter(
        (t) =>
          !selectedTables.includes(t.logicalName) &&
          (t.displayName.toLowerCase().includes(q) || t.logicalName.toLowerCase().includes(q)),
      )
      .slice(0, 12)
  }, [tableSearch, tables, selectedTables])

  const setDepth = (privilegeName: string, depth: PrivilegeDepthOrNone) => {
    setPending((prev) => {
      const next = new Map(prev)
      if ((savedDepths.get(privilegeName) ?? 'None') === depth) {
        next.delete(privilegeName)
      } else {
        next.set(privilegeName, depth)
      }
      return next
    })
  }

  const clearTable = (table: TableWithPrivileges) => {
    setPending((prev) => {
      const next = new Map(prev)
      for (const privilege of table.privileges) {
        if ((savedDepths.get(privilege.name) ?? 'None') === 'None') {
          next.delete(privilege.name)
        } else {
          next.set(privilege.name, 'None')
        }
      }
      return next
    })
  }

  const applyToTable = (table: TableWithPrivileges, depth: PrivilegeDepth) => {
    for (const privilege of table.privileges) {
      const options = allowedDepths(privilege)
      if (options.length === 0) continue
      // Fall back to the highest supported level below the requested one.
      const chosen = options.includes(depth) ? depth : options[options.length - 1]
      setDepth(privilege.name, chosen)
    }
  }

  const save = async () => {
    if (!instanceUrl || !role || pending.size === 0) return
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch('/api/power-platform/dataverse/security-roles/privileges', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          roleId: role.roleId,
          changes: Array.from(pending.entries()).map(([privilegeName, depth]) => ({
            privilegeName,
            depth,
          })),
        }),
      })
      if (!res.ok) {
        setError(await readError(res, 'Failed to save privileges'))
        return
      }
      const json = (await res.json()) as { applied: number; skipped: string[] }
      // Record the confirmed write locally first so a failed reload cannot leave
      // already-saved edits looking pending.
      const skippedNames = new Set(json.skipped)
      setSavedDepths((prev) => {
        const next = new Map(prev)
        for (const [name, depth] of pending) {
          if (skippedNames.has(name)) continue
          if (depth === 'None') next.delete(name)
          else next.set(name, depth)
        }
        return next
      })
      setPending(new Map())
      setNotice(
        json.skipped.length > 0
          ? `Saved ${json.applied} change(s). ${json.skipped.length} privilege(s) were not found in this environment.`
          : `Saved ${json.applied} change(s).`,
      )
      await load()
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save privileges')
    } finally {
      setSaving(false)
    }
  }

  const requestClose = async () => {
    if (saving) return
    if (pending.size > 0) {
      const discard = await confirm({
        title: 'Discard unsaved changes?',
        description: `${pending.size} permission change(s) have not been saved and will be lost.`,
        destructive: true,
        confirmText: 'Discard changes',
      })
      if (!discard) return
    }
    onClose()
  }

  if (!isOpen || !role) return null

  const readOnly = !role.isCustomizable

  return (
    <Dialog open={isOpen && !!role} onOpenChange={(open) => { if (!open) void requestClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="portal-card w-full max-w-[min(96vw,1600px)] max-h-[92vh] min-w-0 flex flex-col"
        onEscapeKeyDown={(event) => { if (saving) event.preventDefault() }}
        onInteractOutside={(event) => { if (saving) event.preventDefault() }}
      >
        <div className="flex items-start justify-between p-5 border-b border-(--portal-standard-border)">
          <div>
            <DialogTitle
              className="text-lg font-semibold text-(--portal-standard-text) dark:text-white"
            >
              {role.name}
            </DialogTitle>
            <DialogDescription className="text-xs text-(--portal-standard-muted) mt-0.5">
              Table permissions · {savedDepths.size} privilege(s) granted
              {pending.size > 0 && (
                <span className="text-(--portal-standard-warning-text)"> · {pending.size} unsaved</span>
              )}
            </DialogDescription>
          </div>
          <button
            type="button"
            onClick={() => void requestClose()}
            disabled={saving}
            className="text-(--portal-standard-muted) hover:text-(--portal-standard-text) disabled:opacity-50"
            aria-label="Close"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1 min-w-0">
          {readOnly && (
            <div className="bg-(--portal-standard-warning-bg) border border-(--portal-standard-warning-text)/30 rounded p-3">
              <p className="text-sm text-(--portal-standard-warning-text)">
                This role is not customizable in this environment. Permissions are read-only.
              </p>
            </div>
          )}

          <div className="relative">
            <MagnifyingGlassIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-(--portal-standard-muted) pointer-events-none" />
            <input
              aria-label="Search tables"
              type="text"
              value={tableSearch}
              onChange={(e) => setTableSearch(e.target.value)}
              placeholder="Search for a table to add to the grid…"
              disabled={loading}
              className="w-full pl-8 pr-3 py-2 text-sm rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white placeholder:text-(--portal-standard-muted) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            />
            {searchMatches.length > 0 && (
              <ul className="absolute z-10 mt-1 w-full max-h-64 overflow-y-auto rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) shadow-lg">
                {searchMatches.map((t) => (
                  <li key={t.logicalName}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTables((prev) => [...prev, t.logicalName])
                        setTableSearch('')
                      }}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-(--portal-standard-border)/30 text-(--portal-standard-text) dark:text-white"
                    >
                      {t.displayName}
                      <span className="text-xs text-(--portal-standard-muted) ml-2 font-mono">
                        {t.logicalName}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {error && (
            <div role="alert" className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded p-3">
              <p className="text-sm text-(--portal-standard-danger-text)">{error}</p>
            </div>
          )}
          {notice && (
            <div role="status" className="bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 rounded p-3">
              <p className="text-sm text-(--portal-standard-success-text)">{notice}</p>
            </div>
          )}

          {loading && (
            <div className="space-y-2">
              {[...Array(4)].map((_, i) => (
                <div key={i} className="h-12 bg-(--portal-standard-surface) rounded animate-pulse" />
              ))}
            </div>
          )}

          {!loading && selectedTables.length === 0 && (
            <div className="text-center py-12 text-(--portal-standard-muted)">
              <p className="text-sm">
                This role has no table privileges yet. Search above to add a table.
              </p>
            </div>
          )}

          {!loading && selectedTables.length > 0 && (
            <div className="overflow-x-auto rounded border border-(--portal-standard-border)">
              <table className="min-w-full divide-y divide-(--portal-standard-border)"
                aria-label="Role privileges"
              >
                <thead className="bg-(--portal-standard-surface)">
                  <tr>
                    <th scope="col" className="px-3 py-2 text-left text-xs font-medium text-(--portal-standard-muted) uppercase tracking-wide">
                      Table
                    </th>
                    {PRIVILEGE_TYPES.map((type) => (
                      <th scope="col"
                        key={type}
                        className="px-2 py-2 text-left text-xs font-medium text-(--portal-standard-muted) uppercase tracking-wide whitespace-nowrap"
                      >
                        {type}
                      </th>
                    ))}
                    <th scope="col" className="px-2 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-(--portal-standard-border) bg-(--portal-standard-panel)">
                  {selectedTables.map((logicalName) => {
                    const table = tablesByName.get(logicalName)
                    if (!table) return null
                    const byType = new Map<string, TablePrivilege>()
                    for (const p of table.privileges) byType.set(p.privilegeType, p)

                    return (
                      <tr key={logicalName} className="align-middle">
                        <td className="px-3 py-2">
                          <div className="text-sm font-medium text-(--portal-standard-text) dark:text-white">
                            {table.displayName}
                          </div>
                          <div className="text-xs text-(--portal-standard-muted) font-mono">
                            {table.logicalName}
                          </div>
                          {!readOnly && (
                            <div className="flex gap-2 mt-1">
                              <button
                                type="button"
                                aria-label={`Grant all ${table.displayName} privileges at organization level`}
                                onClick={() => applyToTable(table, 'Global')}
                                className="text-xs text-(--portal-standard-info-text) hover:underline"
                              >
                                Grant all (org)
                              </button>
                              <button
                                type="button"
                                aria-label={`Clear all ${table.displayName} privileges`}
                                onClick={() => clearTable(table)}
                                className="text-xs text-(--portal-standard-muted) hover:underline"
                              >
                                Clear
                              </button>
                            </div>
                          )}
                        </td>
                        {PRIVILEGE_TYPES.map((type) => {
                          const privilege = byType.get(type)
                          if (!privilege) {
                            return (
                              <td
                                key={type}
                                className="px-2 py-2 text-xs text-gray-300 dark:text-gray-600"
                              >
                                n/a
                              </td>
                            )
                          }
                          const current = effectiveDepth(privilege.name, savedDepths, pending)
                          const changed = pending.has(privilege.name)
                          return (
                            <td key={type} className="px-2 py-2">
                              <select
                                value={current}
                                disabled={readOnly}
                                aria-label={`${table.displayName}: ${type} access level`}
                                onChange={(e) =>
                                  setDepth(privilege.name, e.target.value as PrivilegeDepthOrNone)
                                }
                                title={privilege.name}
                                className={`rounded border px-1.5 py-1 text-xs bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) disabled:opacity-60 ${
                                  changed
                                    ? 'border-(--portal-standard-warning-text)'
                                    : 'border-(--portal-standard-border)'
                                }`}
                              >
                                <option value="None">{DEPTH_LABELS.None}</option>
                                {allowedDepths(privilege).map((depth) => (
                                  <option key={depth} value={depth}>
                                    {DEPTH_LABELS[depth]}
                                  </option>
                                ))}
                              </select>
                            </td>
                          )
                        })}
                        <td className="px-2 py-2">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedTables((prev) => prev.filter((n) => n !== logicalName))
                            }
                            className="text-(--portal-standard-muted) hover:text-(--portal-standard-danger-text)"
                            aria-label={`Remove ${table.displayName} from the grid`}
                            title="Remove from grid (does not change permissions)"
                          >
                            <TrashIcon className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 p-5 border-t border-(--portal-standard-border)">
          <p className="text-xs text-(--portal-standard-muted)">
            Access levels: User · Business Unit · Parent: Child BU · Organization
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void requestClose()}
              disabled={saving}
              className="px-3 py-2 text-sm rounded border border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50"
            >
              Close
            </button>
            <button
              type="button"
              onClick={save}
              disabled={saving || readOnly || pending.size === 0}
              className="px-3 py-2 text-sm rounded bg-(--portal-standard-action) text-white hover:bg-(--portal-standard-action-hover) disabled:opacity-50"
            >
              {saving ? 'Saving…' : `Save ${pending.size || ''} change${pending.size === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
