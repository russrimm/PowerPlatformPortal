'use client'

import { useMemo, useState } from 'react'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  ENVIRONMENT_GROUPS_ENDPOINT,
  mutateEnvironmentGroup,
  type EnvironmentGroup,
  type EnvironmentSummary,
} from './environmentGroupApi'

/** Mounted only while open (the parent keys it on the target group). */
interface EnvironmentGroupMembershipModalProps {
  group: EnvironmentGroup | null
  environments: EnvironmentSummary[]
  onClose: () => void
  onChanged: (message: string, operationIds: string[]) => void
}

export default function EnvironmentGroupMembershipModal({
  group,
  environments,
  onClose,
  onChanged,
}: EnvironmentGroupMembershipModalProps) {
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState('')
  const [pendingAction, setPendingAction] = useState<'add' | 'remove' | null>(null)
  const [error, setError] = useState<string | null>(null)

  const groupId = typeof group?.id === 'string' ? group.id : ''

  const membershipIsKnown = useMemo(
    () => environments.some((environment) => Boolean(environment.environmentGroupId)),
    [environments]
  )

  const members = useMemo(
    () => environments.filter((environment) => environment.environmentGroupId === groupId),
    [environments, groupId]
  )

  const sortedEnvironments = useMemo(
    () => [...environments].sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [environments]
  )

  function handleOpenChange(next: boolean) {
    if (!next && !pendingAction) onClose()
  }

  async function runMembershipAction(action: 'add' | 'remove') {
    if (!groupId || !selectedEnvironmentId) return

    setPendingAction(action)
    setError(null)

    const segment = action === 'add' ? 'add-environment' : 'remove-environment'
    const result = await mutateEnvironmentGroup(
      `${ENVIRONMENT_GROUPS_ENDPOINT}/${encodeURIComponent(groupId)}/${segment}/${encodeURIComponent(selectedEnvironmentId)}`,
      'POST'
    )

    setPendingAction(null)

    if (!result.ok) {
      setError(result.error || 'Operation failed')
      return
    }

    const environmentName =
      environments.find((environment) => environment.id === selectedEnvironmentId)?.displayName ??
      selectedEnvironmentId

    onChanged(
      action === 'add'
        ? `Adding “${environmentName}” to “${group?.displayName || groupId}”.`
        : `Removing “${environmentName}” from “${group?.displayName || groupId}”.`,
      result.operationIds
    )
  }

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Manage environments</DialogTitle>
          <DialogDescription>
            Add an environment to <strong>{group?.displayName || groupId}</strong> or remove one from it.
            Membership changes run as background operations.
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-4">
          {error && (
            <div
              role="alert"
              className="rounded-md border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) px-4 py-3 text-sm text-(--portal-standard-danger-text)"
            >
              {error}
            </div>
          )}

          {membershipIsKnown && (
            <section>
              <h3 className="mb-2 text-sm font-medium text-(--portal-standard-text)">
                Environments in this group ({members.length})
              </h3>
              {members.length === 0 ? (
                <p className="text-sm text-(--portal-standard-muted)">No environments assigned yet.</p>
              ) : (
                <ul className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-(--portal-standard-border) p-2 text-sm">
                  {members.map((member) => {
                    const isSelected = selectedEnvironmentId === member.id
                    return (
                      <li key={member.id}>
                        <button
                          type="button"
                          aria-current={isSelected ? 'true' : undefined}
                          onClick={() => setSelectedEnvironmentId(member.id)}
                          className={`flex w-full items-center justify-between rounded px-2 py-1 text-left ${
                            isSelected
                              ? 'bg-portal-accent-teal-bg font-medium text-portal-accent-teal-fg'
                              : 'text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
                          }`}
                        >
                          <span>{member.displayName}</span>
                          {isSelected && <span className="text-xs">Selected</span>}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          )}

          <div>
            <label
              htmlFor="environment-group-membership-environment"
              className="mb-1 block text-sm font-medium text-(--portal-standard-text)"
            >
              Environment
            </label>
            <select
              id="environment-group-membership-environment"
              className="portal-input w-full px-3 py-2 text-sm"
              value={selectedEnvironmentId}
              onChange={(event) => setSelectedEnvironmentId(event.target.value)}
            >
              <option value="">— Select an environment —</option>
              {sortedEnvironments.map((environment) => (
                <option key={environment.id} value={environment.id}>
                  {environment.displayName}
                </option>
              ))}
            </select>
          </div>
        </DialogBody>

        <DialogFooter>
          <button
            type="button"
            className="portal-btn portal-btn-secondary portal-btn-sm"
            disabled={Boolean(pendingAction)}
            onClick={onClose}
          >
            Close
          </button>
          <button
            type="button"
            className="portal-btn portal-btn-secondary portal-btn-sm"
            disabled={Boolean(pendingAction) || !selectedEnvironmentId}
            onClick={() => void runMembershipAction('remove')}
          >
            {pendingAction === 'remove' ? 'Removing…' : 'Remove from group'}
          </button>
          <button
            type="button"
            className="portal-btn portal-btn-primary portal-btn-sm"
            disabled={Boolean(pendingAction) || !selectedEnvironmentId}
            onClick={() => void runMembershipAction('add')}
          >
            {pendingAction === 'add' ? 'Adding…' : 'Add to group'}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
