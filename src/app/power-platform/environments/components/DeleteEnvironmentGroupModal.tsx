'use client'

import { useState } from 'react'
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
} from './environmentGroupApi'

/** Mounted only while open (the parent keys it on the target group). */
interface DeleteEnvironmentGroupModalProps {
  group: EnvironmentGroup | null
  onClose: () => void
  onDeleted: (message: string, operationIds: string[]) => void
}

export default function DeleteEnvironmentGroupModal({
  group,
  onClose,
  onDeleted,
}: DeleteEnvironmentGroupModalProps) {
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const groupId = typeof group?.id === 'string' ? group.id : ''
  const groupName = group?.displayName || groupId
  const childCount = Array.isArray(group?.childrenGroupIds) ? group.childrenGroupIds.length : 0

  function handleOpenChange(next: boolean) {
    if (!next && !submitting) onClose()
  }

  async function handleDelete() {
    if (!groupId) return

    setSubmitting(true)
    setError(null)

    const result = await mutateEnvironmentGroup(
      `${ENVIRONMENT_GROUPS_ENDPOINT}/${encodeURIComponent(groupId)}`,
      'DELETE'
    )

    setSubmitting(false)

    if (!result.ok) {
      setError(result.error || 'Delete failed')
      return
    }

    onDeleted(`Deleted environment group “${groupName}”.`, result.operationIds)
    onClose()
  }

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Delete environment group</DialogTitle>
          <DialogDescription>This cannot be undone.</DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-3 text-sm">
          {error && (
            <div
              role="alert"
              className="rounded-md border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) px-4 py-3 text-(--portal-standard-danger-text)"
            >
              {error}
            </div>
          )}

          <p className="text-(--portal-standard-text)">
            Delete <strong>{groupName}</strong>? Environments in this group are not deleted, but they lose the
            group&apos;s governance settings.
          </p>

          {childCount > 0 && (
            <p className="rounded-md border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) px-3 py-2 text-(--portal-standard-warning-text)">
              This group has {childCount} child {childCount === 1 ? 'group' : 'groups'}. Move or delete them first
              if the request is rejected.
            </p>
          )}
        </DialogBody>

        <DialogFooter>
          <button
            type="button"
            className="portal-btn portal-btn-secondary portal-btn-sm"
            disabled={submitting}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="portal-btn portal-btn-danger portal-btn-sm"
            disabled={submitting || !groupId}
            onClick={() => void handleDelete()}
          >
            {submitting ? 'Deleting…' : 'Delete group'}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
