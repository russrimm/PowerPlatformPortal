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

/**
 * Mounted only while open (the parent keys it on the target group), so form state
 * is seeded once at mount rather than synced from props in an effect.
 */
interface EnvironmentGroupFormModalProps {
  /** `null` creates a new group; a group edits it in place. */
  group: EnvironmentGroup | null
  groups: EnvironmentGroup[]
  onClose: () => void
  onSaved: (message: string, operationIds: string[]) => void
}

interface FormState {
  displayName: string
  description: string
  parentGroupId: string
}

const EMPTY_FORM: FormState = { displayName: '', description: '', parentGroupId: '' }

export default function EnvironmentGroupFormModal({
  group,
  groups,
  onClose,
  onSaved,
}: EnvironmentGroupFormModalProps) {
  const [form, setForm] = useState<FormState>(() =>
    group
      ? {
          displayName: typeof group.displayName === 'string' ? group.displayName : '',
          description: typeof group.description === 'string' ? group.description : '',
          parentGroupId: typeof group.parentGroupId === 'string' ? group.parentGroupId : '',
        }
      : EMPTY_FORM
  )
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isEdit = Boolean(group?.id)
  const editTargetId = typeof group?.id === 'string' ? group.id : ''

  const parentOptions = [...groups]
    .filter((candidate) => typeof candidate.id === 'string' && candidate.id !== editTargetId)
    .sort((a, b) => (a.displayName || a.id || '').localeCompare(b.displayName || b.id || ''))

  function handleOpenChange(next: boolean) {
    if (!next && !submitting) onClose()
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()

    const displayName = form.displayName.trim()
    if (!displayName) {
      setError('Display name is required.')
      return
    }

    setSubmitting(true)
    setError(null)

    const result = isEdit
      ? await mutateEnvironmentGroup(
          `${ENVIRONMENT_GROUPS_ENDPOINT}/${encodeURIComponent(editTargetId)}`,
          'PUT',
          {
            id: editTargetId,
            displayName,
            description: form.description.trim() || undefined,
            parentGroupId: form.parentGroupId || undefined,
          }
        )
      : await mutateEnvironmentGroup(ENVIRONMENT_GROUPS_ENDPOINT, 'POST', {
          displayName,
          description: form.description.trim() || undefined,
          parentGroupId: form.parentGroupId || undefined,
        })

    setSubmitting(false)

    if (!result.ok) {
      setError(result.error || 'Operation failed')
      return
    }

    onSaved(
      isEdit ? `Saved changes to “${displayName}”.` : `Created environment group “${displayName}”.`,
      result.operationIds
    )
    onClose()
  }

  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>{isEdit ? 'Edit environment group' : 'Create environment group'}</DialogTitle>
          <DialogDescription>
            {isEdit
              ? 'Update the name, description, or position of this group in the hierarchy.'
              : 'Define a new group. Only the display name is required.'}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit}>
          <DialogBody className="space-y-4">
            {error && (
              <div
                role="alert"
                className="rounded-md border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) px-4 py-3 text-sm text-(--portal-standard-danger-text)"
              >
                {error}
              </div>
            )}

            <div>
              <label
                htmlFor="environment-group-display-name"
                className="mb-1 block text-sm font-medium text-(--portal-standard-text)"
              >
                Display name <span className="text-(--portal-standard-danger-text)">*</span>
              </label>
              <input
                id="environment-group-display-name"
                className="portal-input w-full px-3 py-2 text-sm"
                placeholder="e.g. Production"
                maxLength={255}
                required
                value={form.displayName}
                onChange={(event) => setForm((prev) => ({ ...prev, displayName: event.target.value }))}
              />
            </div>

            <div>
              <label
                htmlFor="environment-group-description"
                className="mb-1 block text-sm font-medium text-(--portal-standard-text)"
              >
                Description
              </label>
              <input
                id="environment-group-description"
                className="portal-input w-full px-3 py-2 text-sm"
                placeholder="Short purpose of this group"
                value={form.description}
                onChange={(event) => setForm((prev) => ({ ...prev, description: event.target.value }))}
              />
            </div>

            <div>
              <label
                htmlFor="environment-group-parent"
                className="mb-1 block text-sm font-medium text-(--portal-standard-text)"
              >
                Parent group
              </label>
              <select
                id="environment-group-parent"
                className="portal-input w-full px-3 py-2 text-sm"
                value={form.parentGroupId}
                onChange={(event) => setForm((prev) => ({ ...prev, parentGroupId: event.target.value }))}
              >
                <option value="">No parent group (top level)</option>
                {parentOptions.map((option) => (
                  <option key={option.id} value={option.id || ''}>
                    {option.displayName || option.id}
                  </option>
                ))}
              </select>
            </div>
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
              type="submit"
              className="portal-btn portal-btn-primary portal-btn-sm"
              disabled={submitting || !form.displayName.trim()}
            >
              {submitting ? 'Saving…' : isEdit ? 'Save changes' : 'Create group'}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
