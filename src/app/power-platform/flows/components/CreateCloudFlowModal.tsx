'use client'

import { useEffect, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

interface CreateCloudFlowModalProps {
  open: boolean
  environmentId: string | null
  onClose: () => void
  onCreated?: () => void
}

export default function CreateCloudFlowModal({
  open,
  environmentId,
  onClose,
  onCreated,
}: CreateCloudFlowModalProps) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setName('')
    setDescription('')
    setError(null)
    setSuccess(null)
  }, [open])

  const handleSubmit = async () => {
    if (!environmentId) {
      setError('Select an environment first.')
      return
    }

    setIsSubmitting(true)
    setError(null)
    setSuccess(null)

    try {
      const response = await fetch('/api/power-platform/flows/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          environmentId,
          name: name.trim() || undefined,
          description: description.trim() || undefined,
        }),
      })

      const data = await response.json().catch(() => null)
      if (!response.ok) {
        throw new Error(data?.error || 'Failed to create cloud flow')
      }

      setSuccess('Cloud flow created successfully.')
      onCreated?.()
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Failed to create cloud flow'
      setError(message)
    } finally {
      setIsSubmitting(false)
    }
  }

  if (!open) return null

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !isSubmitting) onClose() }}>
      <DialogContent
        size="md"
        showClose={false}
        unstyled
        aria-describedby={undefined}
        className="w-full max-w-lg rounded-lg bg-(--portal-standard-panel) shadow-xl"
        onEscapeKeyDown={(event) => { if (isSubmitting) event.preventDefault() }}
        onInteractOutside={(event) => { if (isSubmitting) event.preventDefault() }}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-(--portal-standard-border)">
          <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">
            Create Cloud Flow
          </DialogTitle>
          <button type="button" className="px-2 py-1 text-sm rounded border" onClick={onClose} disabled={isSubmitting}>
            Close
          </button>
        </div>

        <div className="p-4 space-y-3">
          {error && (
            <div className="p-3 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded text-sm text-(--portal-standard-danger-text)">
              {error}
            </div>
          )}
          {success && (
            <div className="p-3 bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 rounded text-sm text-(--portal-standard-success-text)">
              {success}
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-(--portal-standard-text) mb-1" htmlFor="flow-name">
              Name
            </label>
            <input
              id="flow-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Sample flow name"
              className="w-full px-3 py-2 text-sm border border-(--portal-standard-border) rounded bg-(--portal-standard-panel) text-(--portal-standard-text)"
            />
          </div>

          <div>
            <label
              className="block text-sm font-medium text-(--portal-standard-text) mb-1"
              htmlFor="flow-description"
            >
              Description
            </label>
            <textarea
              id="flow-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={4}
              placeholder="This flow reads some data from Dataverse."
              className="w-full px-3 py-2 text-sm border border-(--portal-standard-border) rounded bg-(--portal-standard-panel) text-(--portal-standard-text)"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-(--portal-standard-border)">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-2 text-sm rounded border border-(--portal-standard-border) text-(--portal-standard-text)"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={isSubmitting}
            className="px-4 py-2 text-sm font-semibold rounded bg-(--portal-standard-action) text-white hover:bg-(--portal-standard-action-hover) disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? 'Creating...' : 'Create'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
