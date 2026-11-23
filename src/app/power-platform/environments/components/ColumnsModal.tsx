'use client'

import { useState, useEffect, useCallback } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { ClientDataTable } from '@/components/ui/client-data-table'
import type { DataTableColumn } from '@/components/ui/data-table'

interface Column {
  logicalName: string
  schemaName: string
  displayName: string
  attributeType: string
  isPrimaryId: boolean
  isPrimaryName: boolean
  isValidForCreate: boolean
  isValidForUpdate: boolean
  isValidForRead: boolean
  requiredLevel: string
  maxLength?: number
  isManaged: boolean
  isCustomizable: boolean
}

interface ColumnsData {
  logicalName: string
  schemaName: string
  displayName: string
  columns: Column[]
}

const COLUMN_COLUMNS: DataTableColumn<Column>[] = [
  {
    key: 'displayName',
    header: 'Display Name',
    sortable: true,
    sortValue: (col) => col.displayName,
    rowHeader: true,
    className: 'wrap-anywhere',
    exportValue: (col) => [col.displayName, col.isPrimaryId ? '(Primary Key)' : '', col.isPrimaryName ? '(Primary Name)' : ''].filter(Boolean).join(' '),
    cell: (col) => (
      <>
        {col.displayName}
        {col.isPrimaryId && <span className="ml-2 text-xs text-(--portal-standard-info-text)">(Primary Key)</span>}
        {col.isPrimaryName && <span className="ml-2 text-xs text-(--portal-standard-success-text)">(Primary Name)</span>}
      </>
    ),
  },
  { key: 'logicalName', header: 'Name', sortable: true, sortValue: (col) => col.logicalName, className: 'font-mono wrap-anywhere', cell: (col) => col.logicalName },
  { key: 'attributeType', header: 'Type', sortable: true, sortValue: (col) => col.attributeType, cell: (col) => col.attributeType },
  { key: 'requiredLevel', header: 'Required', sortable: true, sortValue: (col) => col.requiredLevel, cell: (col) => col.requiredLevel },
  { key: 'searchable', header: 'Searchable', sortable: true, sortValue: (col) => (col.isValidForRead ? 'Yes' : 'No'), cell: (col) => (col.isValidForRead ? 'Yes' : 'No') },
  { key: 'maxLength', header: 'Max Length', numeric: true, sortable: true, sortValue: (col) => col.maxLength, cell: (col) => col.maxLength || '-' },
]

interface ColumnsModalProps {
  instanceUrl: string
  logicalName: string
  displayName: string
  onClose: () => void
}

export default function ColumnsModal({ 
  instanceUrl, 
  logicalName, 
  displayName, 
  onClose 
}: ColumnsModalProps) {
  const [data, setData] = useState<ColumnsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showCreateForm, setShowCreateForm] = useState(false)
  const [showUpdateForm, setShowUpdateForm] = useState(false)
  const [createPayload, setCreatePayload] = useState('')
  const [updatePayload, setUpdatePayload] = useState('')
  const [updateLogicalName, setUpdateLogicalName] = useState('')
  const [createPublish, setCreatePublish] = useState(true)
  const [updatePublish, setUpdatePublish] = useState(true)
  const [actionLoading, setActionLoading] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionSuccess, setActionSuccess] = useState<string | null>(null)
  const busy = loading || actionLoading

  const fetchColumns = useCallback(async () => {
    try {
      setLoading(true)
      setError(null)

      const params = new URLSearchParams({
        instanceUrl,
        logicalName
      })

      const response = await fetch(`/api/power-platform/dataverse/table-columns?${params}`)

      if (!response.ok) {
        const errorData = await response.json()
        throw new Error(errorData.error || 'Failed to fetch columns')
      }

      const columnsData = await response.json()
      setData(columnsData)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [instanceUrl, logicalName])

  useEffect(() => {
    fetchColumns()
  }, [fetchColumns])

  const handleCreateColumn = async () => {
    setActionError(null)
    setActionSuccess(null)

    let payload: unknown
    try {
      payload = createPayload ? JSON.parse(createPayload) : null
    } catch {
      setActionError('Invalid JSON payload')
      return
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      setActionError('Payload must be a JSON object')
      return
    }

    setActionLoading(true)
    try {
      const response = await fetch('/api/power-platform/dataverse/column-definition', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          tableLogicalName: logicalName,
          data: payload,
          publish: createPublish,
        }),
      })

      const json = await response.json().catch(() => null)
      if (!response.ok) {
        throw new Error(json?.error || 'Failed to create column')
      }

      setActionSuccess('Column created successfully')
      setCreatePayload('')
      await fetchColumns()
    } catch (err: any) {
      setActionError(err?.message || 'Failed to create column')
    } finally {
      setActionLoading(false)
    }
  }

  const handleUpdateColumn = async () => {
    setActionError(null)
    setActionSuccess(null)

    if (!updateLogicalName.trim()) {
      setActionError('Column logical name is required')
      return
    }

    let payload: unknown
    try {
      payload = updatePayload ? JSON.parse(updatePayload) : null
    } catch {
      setActionError('Invalid JSON payload')
      return
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      setActionError('Payload must be a JSON object')
      return
    }

    setActionLoading(true)
    try {
      const response = await fetch('/api/power-platform/dataverse/column-definition', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          tableLogicalName: logicalName,
          columnLogicalName: updateLogicalName.trim(),
          data: payload,
          publish: updatePublish,
        }),
      })

      const json = await response.json().catch(() => null)
      if (!response.ok) {
        throw new Error(json?.error || 'Failed to update column')
      }

      setActionSuccess('Column updated successfully')
      setUpdatePayload('')
      await fetchColumns()
    } catch (err: any) {
      setActionError(err?.message || 'Failed to update column')
    } finally {
      setActionLoading(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent
        size="full"
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="bg-white rounded-lg shadow-xl flex flex-col"
        onEscapeKeyDown={(event) => { if (busy) event.preventDefault() }}
        onInteractOutside={(event) => { if (busy) event.preventDefault() }}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-(--portal-standard-border) flex justify-between items-center">
          <DialogTitle className="text-xl font-semibold text-(--portal-standard-text)">
            Columns - {displayName}
          </DialogTitle>
          <button
            onClick={onClose}
            disabled={busy}
            className="text-(--portal-standard-muted) hover:text-(--portal-standard-muted) transition-colors"
            aria-label="Close columns modal"
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Actions */}
        <div className="px-6 py-3 border-b border-(--portal-standard-border) bg-(--portal-standard-surface)">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowCreateForm((prev) => !prev)}
              className="px-3 py-1.5 text-xs rounded border border-(--portal-standard-border) bg-white hover:bg-(--portal-standard-border)/30"
            >
              {showCreateForm ? 'Hide Create Column' : 'Create Column'}
            </button>
            <button
              type="button"
              onClick={() => setShowUpdateForm((prev) => !prev)}
              className="px-3 py-1.5 text-xs rounded border border-(--portal-standard-border) bg-white hover:bg-(--portal-standard-border)/30"
            >
              {showUpdateForm ? 'Hide Update Column' : 'Update Column'}
            </button>
            <span className="text-xs text-(--portal-standard-muted)">See Microsoft Learn for payload shapes.</span>
          </div>
          {showCreateForm && (
            <div className="mt-3 rounded border border-(--portal-standard-border) bg-white p-3">
              <div className="text-xs text-(--portal-standard-muted) mb-2">Create column definition payload.</div>
              <textarea
                aria-label="Create column definition payload"
                value={createPayload}
                onChange={(e) => setCreatePayload(e.target.value)}
                rows={6}
                className="w-full px-3 py-2 text-xs font-mono border border-(--portal-standard-border) rounded"
                placeholder='{"AttributeType":"String","SchemaName":"new_Column","DisplayName":{"LocalizedLabels":[{"Label":"New Column","LanguageCode":1033}]},"RequiredLevel":{"Value":"None"},"MaxLength":100}'
              />
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-(--portal-standard-text)">
                  <input
                    type="checkbox"
                    checked={createPublish}
                    onChange={(e) => setCreatePublish(e.target.checked)}
                    className="rounded border-(--portal-standard-border)"
                  />
                  Publish after create
                </label>
                <button
                  type="button"
                  onClick={handleCreateColumn}
                  disabled={actionLoading}
                  className="px-3 py-1.5 text-xs rounded border border-(--portal-standard-info-text) text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg) disabled:opacity-60"
                >
                  {actionLoading ? 'Creating...' : 'Create Column'}
                </button>
              </div>
            </div>
          )}
          {showUpdateForm && (
            <div className="mt-3 rounded border border-(--portal-standard-border) bg-white p-3">
              <div className="text-xs text-(--portal-standard-muted) mb-2">Update column definition payload.</div>
              <input
                aria-label="Column logical name"
                type="text"
                value={updateLogicalName}
                onChange={(e) => setUpdateLogicalName(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-(--portal-standard-border) rounded mb-2"
                placeholder="Column logical name (e.g., new_column)"
              />
              <textarea
                aria-label="Update column definition payload"
                value={updatePayload}
                onChange={(e) => setUpdatePayload(e.target.value)}
                rows={6}
                className="w-full px-3 py-2 text-xs font-mono border border-(--portal-standard-border) rounded"
                placeholder='{"DisplayName":{"LocalizedLabels":[{"Label":"Updated Column","LanguageCode":1033}]}}'
              />
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-(--portal-standard-text)">
                  <input
                    type="checkbox"
                    checked={updatePublish}
                    onChange={(e) => setUpdatePublish(e.target.checked)}
                    className="rounded border-(--portal-standard-border)"
                  />
                  Publish after update
                </label>
                <button
                  type="button"
                  onClick={handleUpdateColumn}
                  disabled={actionLoading}
                  className="px-3 py-1.5 text-xs rounded border border-(--portal-standard-info-text) text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg) disabled:opacity-60"
                >
                  {actionLoading ? 'Updating...' : 'Update Column'}
                </button>
              </div>
            </div>
          )}
          {actionError && (
            <div className="mt-2 text-xs text-(--portal-standard-danger-text)">{actionError}</div>
          )}
          {actionSuccess && (
            <div className="mt-2 text-xs text-(--portal-standard-success-text)">{actionSuccess}</div>
          )}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-hidden flex flex-col">
          {loading ? (
            <div className="flex items-center justify-center h-full">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-(--portal-standard-info-text)"></div>
            </div>
          ) : error ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-center">
                <div className="text-(--portal-standard-danger-text) mb-2">Error loading columns</div>
                <div className="text-sm text-(--portal-standard-muted)">{error}</div>
              </div>
            </div>
          ) : data ? (
            <div className="flex-1 overflow-auto p-6">
              <ClientDataTable<Column>
                caption={`${logicalName} columns`}
                columns={COLUMN_COLUMNS}
                rows={data.columns}
                getRowKey={(col) => col.logicalName}
                searchLabel="Search columns"
                searchPlaceholder="Search columns..."
                searchValue={(col) => `${col.logicalName} ${col.displayName} ${col.schemaName}`}
                exportFileName={`${logicalName}-columns`}
                emptyMessage={data.columns.length === 0 ? 'No columns found.' : 'No columns match your search.'}
              />
            </div>
          ) : null}
        </div>

        {/* Footer */}
        {data && (
          <div className="px-6 py-4 border-t border-(--portal-standard-border) bg-(--portal-standard-surface)">
            <div className="text-sm text-(--portal-standard-muted)">Total columns: {data.columns.length}</div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
