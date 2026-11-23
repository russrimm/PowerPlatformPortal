'use client'

import { useEffect, useState } from 'react'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

import { readError } from '../types'

interface CreateRoleModalProps {
  instanceUrl: string | null
  environmentLabel: string
  isOpen: boolean
  onClose: () => void
  onCreated: (roleId: string, name: string) => void
}

export default function CreateRoleModal({
  instanceUrl,
  environmentLabel,
  isOpen,
  onClose,
  onCreated,
}: CreateRoleModalProps) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [isInherited, setIsInherited] = useState<0 | 1>(1)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen) {
      setName('')
      setDescription('')
      setIsInherited(1)
      setSaving(false)
      setError(null)
    }
  }, [isOpen])

  if (!isOpen) return null

  const submit = async () => {
    if (!instanceUrl) return
    const trimmed = name.trim()
    if (!trimmed) {
      setError('Enter a role name.')
      return
    }

    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/power-platform/dataverse/security-roles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          name: trimmed,
          description: description.trim() || undefined,
          isInherited,
        }),
      })
      if (!res.ok) {
        setError(await readError(res, 'Failed to create the security role'))
        return
      }
      const json = (await res.json()) as { roleId: string; name: string }
      onCreated(json.roleId, json.name)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create the security role')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="portal-card w-full max-w-lg max-h-[90vh] overflow-y-auto"
        onEscapeKeyDown={(event) => { if (saving) event.preventDefault() }}
        onInteractOutside={(event) => { if (saving) event.preventDefault() }}
      >
        <div className="flex items-start justify-between p-5 border-b border-(--portal-standard-border)">
          <div>
            <DialogTitle
              className="text-lg font-semibold text-(--portal-standard-text) dark:text-white"
            >
              New security role
            </DialogTitle>
            <DialogDescription className="text-xs text-(--portal-standard-muted) mt-0.5">
              Created in the root business unit of {environmentLabel}
            </DialogDescription>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="text-(--portal-standard-muted) hover:text-(--portal-standard-text) disabled:opacity-50"
            aria-label="Close"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div>
            <label
              htmlFor="role-name"
              className="block text-xs font-medium text-(--portal-standard-text) mb-1"
            >
              Role name
            </label>
            <input
              id="role-name"
              type="text"
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              placeholder="Field service dispatcher"
              className="w-full rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            />
          </div>

          <div>
            <label
              htmlFor="role-description"
              className="block text-xs font-medium text-(--portal-standard-text) mb-1"
            >
              Description <span className="text-(--portal-standard-muted)">(optional)</span>
            </label>
            <textarea
              id="role-description"
              value={description}
              maxLength={2000}
              rows={3}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            />
          </div>

          <div>
            <label
              htmlFor="role-inherited"
              className="block text-xs font-medium text-(--portal-standard-text) mb-1"
            >
              Member privilege inheritance
            </label>
            <select
              id="role-inherited"
              value={isInherited}
              onChange={(e) => setIsInherited(Number(e.target.value) === 0 ? 0 : 1)}
              className="w-full rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            >
              <option value={1}>Direct User (Basic) access level and Team privileges</option>
              <option value={0}>Team privileges only</option>
            </select>
          </div>

          {error && (
            <div role="alert" className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded p-3">
              <p className="text-sm text-(--portal-standard-danger-text)">{error}</p>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 p-5 border-t border-(--portal-standard-border)">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-3 py-2 text-sm rounded border border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={saving || !instanceUrl}
            className="px-3 py-2 text-sm rounded bg-(--portal-standard-action) text-white hover:bg-(--portal-standard-action-hover) disabled:opacity-50"
          >
            {saving ? 'Creating…' : 'Create role'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
