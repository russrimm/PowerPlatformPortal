'use client'

import React, { useRef, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useConfirm } from '@/components/ui/use-confirm'

interface SystemUser {
  systemuserid?: string
  fullname?: string
  internalemailaddress?: string
}

interface Team {
  teamid?: string
  name?: string
  teamtype?: number
  azureactivedirectoryobjectid?: string
}

interface MembersModalProps {
  isOpen: boolean
  onClose: () => void
  team: Team | null
  members: SystemUser[]
  instanceUrl: string | null
  canEdit: boolean
  readOnlyMessage: string
  onRemoveMember: (systemuserid: string) => Promise<void>
  onAddMember: (systemuserid: string) => Promise<void>
}

export default function MembersModal({
  isOpen,
  onClose,
  team,
  members,
  instanceUrl,
  canEdit,
  readOnlyMessage,
  onRemoveMember,
  onAddMember
}: MembersModalProps) {
  const confirm = useConfirm()
  const [userOptions, setUserOptions] = useState<SystemUser[]>([])
  const [userLoading, setUserLoading] = useState(false)
  const [userError, setUserError] = useState<string | null>(null)
  const [selectedUserId, setSelectedUserId] = useState('')
  const [removingUserId, setRemovingUserId] = useState<string | null>(null)
  const searchTimer = useRef<number | null>(null)

  if (!isOpen) return null

  // Entra group teams mirror their group; Dataverse membership edits would be rejected or reverted.
  const entraManaged = team?.teamtype === 2 || team?.teamtype === 3

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="w-full max-w-7xl h-[90vh] flex flex-col rounded-lg bg-(--portal-standard-panel) shadow-xl"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-(--portal-standard-border)">
          <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">
            Team Members{team?.name ? ` – ${team.name}` : ''}
          </DialogTitle>
          <button
            type="button"
            className="px-2 py-1 text-sm rounded border"
            onClick={onClose}
            aria-label="Close"
          >
            Close
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-4">
          {entraManaged ? (
            <div className="mb-4 portal-standard-status portal-standard-status-info" role="note">
              <span>
                This team&apos;s membership comes from its Microsoft Entra {team?.teamtype === 3 ? 'Microsoft 365 group' : 'security group'}.
                Change members in Microsoft Entra ID. Only users already synchronized to this environment are listed.
                {team?.azureactivedirectoryobjectid && (
                  <>
                    {' '}
                    <a
                      className="underline"
                      href={`https://entra.microsoft.com/#view/Microsoft_AAD_IAM/GroupDetailsMenuBlade/~/Overview/groupId/${encodeURIComponent(team.azureactivedirectoryobjectid)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Manage the group in Microsoft Entra<span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  </>
                )}
              </span>
            </div>
          ) : (
          <div className="mb-4 grid grid-cols-1 md:grid-cols-3 gap-2 items-end">
            <div className="md:col-span-2 flex flex-col gap-1">
              <label className="text-xs text-(--portal-standard-muted)">Add member</label>
              <input
                aria-label="Search users to add"
                placeholder="Search users by name"
                className="px-2 py-1 border rounded text-(--portal-standard-text) bg-(--portal-standard-panel) placeholder:text-(--portal-standard-muted)"
                onChange={(e) => {
                  const q = e.currentTarget.value.trim()
                  if (searchTimer.current) window.clearTimeout(searchTimer.current)
                  setUserError(null)
                  if (!instanceUrl || q.length < 2) {
                    setUserLoading(false)
                    return
                  }
                  setUserLoading(true)
                  searchTimer.current = window.setTimeout(async () => {
                    try {
                      const qp = new URLSearchParams({ instanceUrl, '$select': 'systemuserid,fullname,internalemailaddress', '$top': '10' })
                      qp.set('$filter', `contains(fullname,'${q.replaceAll("'", "''")}')`)
                      const res = await fetch(`/api/power-platform/dataverse/systemusers?${qp.toString()}`)
                      const j = await res.json().catch(() => ({}))
                      if (!res.ok) throw new Error(j?.error || 'User search failed')
                      setUserOptions(Array.isArray(j?.value) ? j.value : [])
                      setUserLoading(false)
                    } catch (err: any) {
                      setUserError(err?.message || 'User search failed')
                      setUserLoading(false)
                    }
                  }, 300)
                }}
                disabled={!canEdit}
                title={!canEdit ? readOnlyMessage : ''}
              />
              {userError && (
                <div className="text-xs text-(--portal-standard-danger-text)">{userError}</div>
              )}
            </div>

            <div className="flex gap-2 items-center">
              <select
                aria-label="Select user to add"
                value={selectedUserId}
                onChange={(e) => setSelectedUserId(e.target.value)}
                className="px-2 py-1 border rounded min-w-[16rem] text-black dark:text-(--portal-standard-text) bg-(--portal-standard-panel) border-(--portal-standard-border) focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-(--portal-standard-success-text)"
                disabled={!canEdit}
                title={!canEdit ? readOnlyMessage : ''}
              >
                <option className="text-black bg-(--portal-standard-panel) dark:text-(--portal-standard-text)" value="">Select user…</option>
                {userOptions.map(u => (
                  <option className="text-black bg-(--portal-standard-panel) dark:text-(--portal-standard-text)" key={u.systemuserid} value={u.systemuserid}>
                    {u.fullname || u.systemuserid}{u.internalemailaddress ? ` (${u.internalemailaddress})` : ''}
                  </option>
                ))}
              </select>
              {userLoading && (
                <div className="animate-spin rounded-full h-4 w-4 border-2 border-(--portal-standard-success-text) border-t-transparent" aria-label="Loading users" />
              )}
              <button
                type="button"
                className={`px-2 py-1 rounded border text-xs ${!canEdit ? 'opacity-50 cursor-not-allowed' : ''}`}
                onClick={async () => {
                  if (!selectedUserId) return
                  await onAddMember(selectedUserId)
                  setSelectedUserId('')
                }}
                disabled={!canEdit || !selectedUserId}
                title={!canEdit ? readOnlyMessage : ''}
              >
                Add
              </button>
            </div>
          </div>
          )}

          {members.length === 0 ? (
            <div className="text-sm text-(--portal-standard-muted)">No members found.</div>
          ) : (
            <ul className="space-y-2">
              {members.map((m, mi) => (
                <li key={m.systemuserid || mi} className="flex items-center justify-between px-2 py-1 bg-(--portal-standard-surface) border border-(--portal-standard-border) rounded">
                  <span className="text-xs">
                    {m.fullname || m.systemuserid}
                    {m.internalemailaddress && (
                      <span className="ml-2 text-(--portal-standard-muted)">({m.internalemailaddress})</span>
                    )}
                  </span>
                  {!entraManaged && (
                  <button
                    type="button"
                    className={`px-2 py-1 rounded border text-xs ${!canEdit ? 'opacity-50 cursor-not-allowed' : ''}`}
                    onClick={async () => {
                      if (!m.systemuserid || removingUserId) return
                      const name = m.fullname || m.internalemailaddress || m.systemuserid
                      const confirmed = await confirm({
                        title: `Remove ${name} from ${team?.name || 'this team'}?`,
                        description: `This removes ${name} (${m.systemuserid}) from the Dataverse team "${team?.name || team?.teamid}". They keep any roles or access granted outside this team. They can be added back later.`,
                        destructive: true,
                        confirmText: 'Remove member',
                      })
                      if (!confirmed) return
                      setRemovingUserId(m.systemuserid)
                      try {
                        await onRemoveMember(m.systemuserid)
                      } finally {
                        setRemovingUserId(null)
                      }
                    }}
                    disabled={!canEdit || removingUserId !== null}
                    title={!canEdit ? readOnlyMessage : ''}
                  >
                    {removingUserId === m.systemuserid ? 'Removing…' : 'Remove'}
                  </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
