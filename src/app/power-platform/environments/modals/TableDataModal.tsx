'use client'

import React, { useState } from 'react'
import { PencilIcon, CheckIcon, XMarkIcon, TrashIcon, ArrowDownTrayIcon, ArrowUpTrayIcon } from '@heroicons/react/24/outline'
import RelationshipsModal from '../components/RelationshipsModal'
import ColumnsModal from '../components/ColumnsModal'
import KeysModal from '../components/KeysModal'
import EntityDefinitionModal from '../components/EntityDefinitionModal'
import { useConfirm } from '@/components/ui/use-confirm'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

interface TableDataModalProps {
  isOpen: boolean
  onClose: () => void
  items: Array<Record<string, unknown>>
  columns: string[]
  title: string
  loading: boolean
  error: string | null
  instanceUrl?: string | null
  logicalName?: string | null
  entitySetName?: string | null
  displayName?: string | null
  onRefresh?: () => void
}

interface BulkUpdateField {
  field: string
  value: string
}

function formatCellValue(val: unknown): string {
  if (val === null || val === undefined) return '-'
  if (typeof val === 'boolean') return val ? 'Yes' : 'No'
  if (typeof val === 'object') return JSON.stringify(val)
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(val)) {
    try {
      return new Date(val).toLocaleString()
    } catch {
      return String(val)
    }
  }
  return String(val)
}

export default function TableDataModal({ 
  isOpen, 
  onClose, 
  items, 
  columns, 
  title, 
  loading, 
  error,
  instanceUrl,
  logicalName,
  entitySetName,
  displayName,
  onRefresh
}: TableDataModalProps) {
  const [relationshipsModal, setRelationshipsModal] = useState({ open: false })
  const [columnsModal, setColumnsModal] = useState({ open: false })
  const [keysModal, setKeysModal] = useState({ open: false })
  const [entityMetadataModal, setEntityMetadataModal] = useState({ open: false })
  const confirm = useConfirm()
  
  // Bulk operations state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkMode, setBulkMode] = useState(false)
  const [bulkFields, setBulkFields] = useState<BulkUpdateField[]>([])
  const [bulkProcessing, setBulkProcessing] = useState(false)
  const [showBulkInput, setShowBulkInput] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null)

  // Create row state
  const [showCreateInput, setShowCreateInput] = useState(false)
  const [createPayload, setCreatePayload] = useState('{}')
  const [createProcessing, setCreateProcessing] = useState(false)

  if (!isOpen) return null

  // Get primary key field (usually the first column ending with 'id')
  const primaryKeyField = columns.find(col => col.toLowerCase().endsWith('id')) || columns[0]

  const dataColumns: DataTableColumn<Record<string, unknown>>[] = columns.map((col, index) => ({
    key: col,
    header: col,
    rowHeader: index === 0,
    sortable: true,
    sortValue: (row) => {
      const val = row[col]
      return typeof val === 'number' ? val : formatCellValue(val)
    },
    exportValue: (row) => formatCellValue(row[col]),
    className: 'max-w-md wrap-anywhere',
    cell: (row) => <span title={String(row[col] || '')}>{formatCellValue(row[col])}</span>,
  }))

  const handleAddBulkField = () => {
    setBulkFields([...bulkFields, { field: columns[0], value: '' }])
  }

  const handleRemoveBulkField = (index: number) => {
    setBulkFields(bulkFields.filter((_, i) => i !== index))
  }

  const handleBulkFieldChange = (index: number, key: 'field' | 'value', value: string) => {
    const updated = [...bulkFields]
    updated[index][key] = value
    setBulkFields(updated)
  }

  const handleBulkUpdate = async () => {
    if (!instanceUrl || !logicalName || selectedIds.size === 0 || bulkFields.length === 0) return

    // Validate that all fields have values
    if (bulkFields.some(f => !f.value.trim())) {
      setSaveError('All fields must have a value')
      return
    }

    setBulkProcessing(true)
    setSaveError(null)

    const selectedRecords = items.filter(item => {
      const recordId = String(item[primaryKeyField] || '')
      return selectedIds.has(recordId)
    })

    let successCount = 0
    let errorCount = 0
    const batchSize = 5 // Process 5 at a time to avoid overwhelming the API

    try {
      // Process in batches
      for (let i = 0; i < selectedRecords.length; i += batchSize) {
        const batch = selectedRecords.slice(i, i + batchSize)
        
        await Promise.all(
          batch.map(async (record) => {
            try {
              const recordId = String(record[primaryKeyField] || '')
              if (!recordId) {
                errorCount++
                return
              }

              const updateData: Record<string, string> = {}
              bulkFields.forEach(field => {
                updateData[field.field] = field.value
              })

              const response = await fetch('/api/power-platform/table-data/update', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  instanceUrl,
                  logicalName,
                  recordId,
                  data: updateData
                })
              })

              if (response.ok) {
                successCount++
              } else {
                errorCount++
              }
            } catch (err) {
              console.error('Error updating record:', err)
              errorCount++
            }
          })
        )
      }

      if (errorCount === 0) {
        setSaveSuccess(`Successfully updated ${successCount} records`)
        setSelectedIds(new Set())
        setBulkFields([])
        setShowBulkInput(false)
        setTimeout(() => {
          setSaveSuccess(null)
          if (onRefresh) onRefresh()
        }, 1500)
      } else {
        setSaveError(`Updated ${successCount} records, failed ${errorCount}`)
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Bulk update failed')
    } finally {
      setBulkProcessing(false)
    }
  }

  const handleBulkDelete = async () => {
    if (!instanceUrl || selectedIds.size === 0 || (!entitySetName && !logicalName)) return

    const confirmed = await confirm({
      title: `Delete ${selectedIds.size} record${selectedIds.size !== 1 ? 's' : ''}?`,
      description: `This permanently deletes ${selectedIds.size} selected record${selectedIds.size !== 1 ? 's' : ''} from ${displayName || logicalName || 'this Dataverse table'} and cannot be undone.`,
      destructive: true,
      confirmText: 'Delete',
    })
    if (!confirmed) return

    setBulkProcessing(true)
    setSaveError(null)
    setSaveSuccess(null)

    const selectedRecords = items.filter((item) => {
      const recordId = String(item[primaryKeyField] || '')
      return selectedIds.has(recordId)
    })

    let successCount = 0
    let errorCount = 0
    const batchSize = 5

    try {
      for (let i = 0; i < selectedRecords.length; i += batchSize) {
        const batch = selectedRecords.slice(i, i + batchSize)

        await Promise.all(
          batch.map(async (record) => {
            try {
              const recordId = String(record[primaryKeyField] || '')
              if (!recordId) {
                errorCount++
                return
              }

              const response = await fetch('/api/power-platform/table-data/delete', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  instanceUrl,
                  logicalName,
                  entitySetName,
                  recordId,
                }),
              })

              if (response.ok) {
                successCount++
              } else {
                errorCount++
              }
            } catch {
              errorCount++
            }
          })
        )
      }

      if (errorCount === 0) {
        setSaveSuccess(`Successfully deleted ${successCount} records`)
      } else {
        setSaveError(`Deleted ${successCount} records, failed ${errorCount}`)
      }

      setSelectedIds(new Set())
      setShowBulkInput(false)
      setBulkFields([])

      setTimeout(() => {
        setSaveSuccess(null)
        if (onRefresh) onRefresh()
      }, 1500)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Bulk delete failed')
    } finally {
      setBulkProcessing(false)
    }
  }

  const handleExportConfig = () => {
    const selectedRecords = items.filter(item => {
      const recordId = String(item[primaryKeyField] || '')
      return selectedIds.has(recordId)
    })
    
    const config = {
      exported: new Date().toISOString(),
      instanceUrl,
      logicalName,
      displayName,
      primaryKey: primaryKeyField,
      records: selectedRecords
    }
    
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${logicalName}-${new Date().toISOString().split('T')[0]}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleImportConfig = async () => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json'
    input.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0]
      if (!file) return

      try {
        const text = await file.text()
        const config = JSON.parse(text)
        
        if (!config.records || !Array.isArray(config.records)) {
          throw new Error('Invalid configuration file')
        }

        setBulkProcessing(true)
        let successCount = 0
        let errorCount = 0

        for (const record of config.records) {
          const recordId = String(record[config.primaryKey || primaryKeyField] || '')
          if (!recordId) {
            errorCount++
            continue
          }

          try {
            const response = await fetch('/api/power-platform/table-data/update', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                instanceUrl,
                logicalName,
                recordId,
                data: record
              })
            })

            if (response.ok) successCount++
            else errorCount++
          } catch {
            errorCount++
          }
        }

        setSaveSuccess(`Imported ${successCount} records${errorCount > 0 ? `, ${errorCount} failed` : ''}`)
        setTimeout(() => {
          setSaveSuccess(null)
          if (onRefresh) onRefresh()
        }, 2000)
      } catch (err) {
        setSaveError(err instanceof Error ? err.message : 'Import failed')
      } finally {
        setBulkProcessing(false)
      }
    }
    input.click()
  }

  const handleCreateRow = async () => {
    if (!instanceUrl || (!entitySetName && !logicalName)) return

    setSaveError(null)
    setSaveSuccess(null)

    let data: unknown
    try {
      data = JSON.parse(createPayload)
    } catch {
      setSaveError('Invalid JSON payload')
      return
    }

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      setSaveError('Payload must be a JSON object')
      return
    }

    setCreateProcessing(true)
    try {
      const response = await fetch('/api/power-platform/table-data/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          logicalName,
          entitySetName,
          data,
        }),
      })

      const json = await response.json().catch(() => null)
      if (!response.ok) {
        setSaveError(json?.error || 'Create failed')
        return
      }

      setSaveSuccess('Row created successfully')
      setShowCreateInput(false)
      setCreatePayload('{}')
      setTimeout(() => {
        setSaveSuccess(null)
        if (onRefresh) onRefresh()
      }, 1500)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Create failed')
    } finally {
      setCreateProcessing(false)
    }
  }

  return (
    <>
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !createProcessing) onClose() }}>
      <DialogContent
        size="full" unstyled
        showClose={false}
        aria-describedby={undefined}
        className="rounded-lg bg-(--portal-standard-panel) shadow-xl flex flex-col"
        onEscapeKeyDown={(event) => { if (createProcessing) event.preventDefault() }}
        onInteractOutside={(event) => { if (createProcessing) event.preventDefault() }}
      >
        <div className="bg-gradient-to-r from-blue-500 to-blue-600 dark:from-blue-700 dark:to-blue-800 text-white px-6 py-4">
          <div className="flex items-center justify-between mb-3">
            <DialogTitle className="text-xl font-semibold">
              {title}
            </DialogTitle>
            <button
              type="button"
              className="text-white hover:text-gray-200 text-2xl leading-none"
              onClick={onClose}
              aria-label="Close"
            >
              ×
            </button>
          </div>

          {/* Bulk Operations Toolbar */}
          {items.length > 0 && !loading && (
            <div className="flex items-center gap-2 text-sm">
              {instanceUrl && (entitySetName || logicalName) && (
                <button
                  onClick={() => {
                    setShowCreateInput(!showCreateInput)
                    setSaveError(null)
                    setSaveSuccess(null)
                  }}
                  disabled={createProcessing}
                  className="px-3 py-1.5 bg-white/20 hover:bg-white/30 rounded transition-colors disabled:opacity-50"
                >
                  {showCreateInput ? 'Cancel Add Row' : 'Add Row'}
                </button>
              )}

              <button
                onClick={() => {
                  setBulkMode(!bulkMode)
                  setSelectedIds(new Set())
                  setShowBulkInput(false)
                  setBulkFields([])
                }}
                className="px-3 py-1.5 bg-white/20 hover:bg-white/30 rounded transition-colors"
              >
                {bulkMode ? 'Exit Bulk Mode' : 'Bulk Mode'}
              </button>
              
              {bulkMode && (
                <>
                  <span className="text-white/80">
                    {selectedIds.size} selected
                  </span>
                  
                  {selectedIds.size > 0 && (
                    <>
                      <button
                        onClick={() => setShowBulkInput(!showBulkInput)}
                        disabled={bulkProcessing}
                        className="px-3 py-1.5 bg-(--portal-standard-success-text)/80 hover:bg-green-500 rounded transition-colors disabled:opacity-50 flex items-center gap-1"
                      >
                        <PencilIcon className="h-4 w-4" />
                        Bulk Update
                      </button>
                      
                      <button
                        onClick={handleExportConfig}
                        className="px-3 py-1.5 bg-(--portal-standard-info-text)/80 hover:bg-blue-500 rounded transition-colors flex items-center gap-1"
                      >
                        <ArrowDownTrayIcon className="h-4 w-4" />
                        Export
                      </button>

                      <button
                        onClick={handleBulkDelete}
                        disabled={bulkProcessing}
                        className="px-3 py-1.5 bg-(--portal-standard-danger-text)/90 hover:bg-red-600 rounded transition-colors disabled:opacity-50 flex items-center gap-1"
                      >
                        <TrashIcon className="h-4 w-4" />
                        Delete Selected
                      </button>
                    </>
                  )}
                  
                  <button
                    onClick={handleImportConfig}
                    disabled={bulkProcessing}
                    className="px-3 py-1.5 bg-portal-accent-purple-solid text-white hover:bg-portal-accent-purple-solid-hover rounded transition-colors disabled:opacity-50 flex items-center gap-1 ml-auto"
                  >
                    <ArrowUpTrayIcon className="h-4 w-4" />
                    Import Config
                  </button>
                </>
              )}
            </div>
          )}
          
          {/* Bulk Update Input */}
          {showBulkInput && selectedIds.size > 0 && (
            <div className="mt-3 space-y-2">
              <div className="text-sm font-medium">Update {selectedIds.size} record{selectedIds.size !== 1 ? 's' : ''}</div>
              {bulkFields.map((field, index) => (
                <div key={index} className="flex items-center gap-2">
                  <select
                    aria-label={`Bulk update field ${index + 1}`}
                    value={field.field}
                    onChange={(e) => handleBulkFieldChange(index, 'field', e.target.value)}
                    className="px-3 py-2 rounded bg-white/10 border border-white/30 text-white focus:outline-none focus:ring-2 focus:ring-white/50"
                  >
                    {columns.map((col) => (
                      <option key={col} value={col} className="text-(--portal-standard-text)">{col}</option>
                    ))}
                  </select>
                  <input
                    type="text"
                    aria-label={`Bulk update value ${index + 1}`}
                    value={field.value}
                    onChange={(e) => handleBulkFieldChange(index, 'value', e.target.value)}
                    placeholder="New value"
                    className="flex-1 px-3 py-2 rounded bg-white/10 border border-white/30 text-white placeholder-white/60 focus:outline-none focus:ring-2 focus:ring-white/50"
                  />
                  <button
                    aria-label={`Remove bulk field ${index + 1}`}
                    onClick={() => handleRemoveBulkField(index)}
                    className="px-3 py-2 bg-red-600 hover:bg-red-700 rounded transition-colors"
                  >
                    <XMarkIcon aria-hidden="true" className="h-4 w-4" />
                  </button>
                </div>
              ))}
              <div className="flex items-center gap-2">
                <button
                  onClick={handleAddBulkField}
                  className="px-3 py-2 bg-white/20 hover:bg-white/30 rounded transition-colors text-sm"
                >
                  + Add Field
                </button>
                {bulkFields.length > 0 && (
                  <button
                    onClick={handleBulkUpdate}
                    disabled={bulkProcessing}
                    className="px-4 py-2 bg-green-600 hover:bg-green-700 rounded transition-colors disabled:opacity-50 flex items-center gap-2"
                  >
                    {bulkProcessing ? (
                      <>
                        <div className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full"></div>
                        Processing...
                      </>
                    ) : (
                      <>
                        <CheckIcon className="h-4 w-4" />
                        Apply Updates
                      </>
                    )}
                  </button>
                )}
                <button
                  onClick={() => {
                    setShowBulkInput(false)
                    setBulkFields([])
                  }}
                  className="px-3 py-2 bg-red-600 hover:bg-red-700 rounded transition-colors ml-auto"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Create Row Input */}
          {showCreateInput && instanceUrl && (entitySetName || logicalName) && (
            <div className="mt-3 space-y-2">
              <div className="text-sm font-medium">Create new row</div>
              <div className="text-xs text-white/80">
                Provide a Dataverse Web API JSON payload. For lookups, use <span className="font-mono">@odata.bind</span>.
              </div>
              <textarea
                aria-label="Create row JSON payload"
                value={createPayload}
                onChange={(e) => setCreatePayload(e.target.value)}
                rows={6}
                className="w-full px-3 py-2 rounded bg-white/10 border border-white/30 text-white placeholder-white/60 focus:outline-none focus:ring-2 focus:ring-white/50 font-mono text-xs"
                placeholder='{"name":"Example"}'
              />
              <div className="flex items-center gap-2">
                <button
                  onClick={handleCreateRow}
                  disabled={createProcessing}
                  className="px-4 py-2 bg-green-600 hover:bg-green-700 rounded transition-colors disabled:opacity-50 flex items-center gap-2"
                >
                  {createProcessing ? (
                    <>
                      <div className="animate-spin h-4 w-4 border-2 border-white border-t-transparent rounded-full"></div>
                      Creating...
                    </>
                  ) : (
                    <>
                      <CheckIcon className="h-4 w-4" />
                      Create
                    </>
                  )}
                </button>
                <button
                  onClick={() => {
                    setShowCreateInput(false)
                    setCreatePayload('{}')
                  }}
                  className="px-3 py-2 bg-red-600 hover:bg-red-700 rounded transition-colors ml-auto"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
        
        {/* Schema section - only show if we have instanceUrl and logicalName */}
        {instanceUrl && logicalName && (
          <div className="px-4 py-3 border-b border-(--portal-standard-border) bg-(--portal-standard-surface)">
            <div className="flex items-center gap-4">
              <span className="text-sm font-medium text-(--portal-standard-text)">Schema</span>
              <button
                onClick={() => setEntityMetadataModal({ open: true })}
                className="inline-flex items-center gap-2 px-3 py-1.5 text-sm text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 rounded transition-colors"
                type="button"
                title="Entity metadata (EntityDefinitions)"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 3h6m-6 4h6m-7 4h8m-9 4h10m-11 4h12" />
                </svg>
                Entity Metadata
              </button>
              <button
                onClick={() => setRelationshipsModal({ open: true })}
                className="inline-flex items-center gap-2 px-3 py-1.5 text-sm text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 rounded transition-colors"
                type="button"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                </svg>
                Relationships
              </button>
              <button
                onClick={() => setColumnsModal({ open: true })}
                className="inline-flex items-center gap-2 px-3 py-1.5 text-sm text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 rounded transition-colors"
                type="button"
                title="Columns"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                Columns
              </button>
              <button
                onClick={() => setKeysModal({ open: true })}
                className="inline-flex items-center gap-2 px-3 py-1.5 text-sm text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 rounded transition-colors"
                type="button"
                title="Keys"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
                </svg>
                Keys
              </button>
            </div>
          </div>
        )}
        
        <div className="overflow-auto flex-1 p-4">
          {saveSuccess && (
            <div className="mb-4 bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 text-(--portal-standard-success-text) px-4 py-3 rounded flex items-center">
              <CheckIcon className="h-5 w-5 mr-2" />
              <span>{saveSuccess}</span>
            </div>
          )}
          {saveError && (
            <div className="mb-4 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 text-(--portal-standard-danger-text) px-4 py-3 rounded">
              {saveError}
            </div>
          )}
          {loading ? (
            <div className="text-sm text-(--portal-standard-muted) text-center py-8">Loading table data...</div>
          ) : error ? (
            <div className="text-sm text-(--portal-standard-danger-text)">Error: {error}</div>
          ) : items.length === 0 ? (
            <div className="text-sm text-(--portal-standard-muted) text-center py-8">No records found in this table.</div>
          ) : (
            <DataTable<Record<string, unknown>>
              caption="Table data"
              columns={dataColumns}
              rows={items}
              getRowKey={(row, idx) => String(row[primaryKeyField] || '') || `row-${idx}`}
              search={{
                label: 'Search records',
                labelVisuallyHidden: true,
                placeholder: 'Search loaded records...',
                searchValue: (row) => columns.map((col) => formatCellValue(row[col])).join(' '),
              }}
              exportFileName={`${logicalName || 'table'}-data`}
              selection={bulkMode ? {
                selectedKeys: Array.from(selectedIds),
                onSelectionChange: (keys) => setSelectedIds(new Set(keys.filter((key) => items.some((row) => String(row[primaryKeyField] || '') === key)))),
                rowLabel: (row) => String(row[primaryKeyField] || '') || 'record',
              } : undefined}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
      
      {/* Relationships Modal */}
      {relationshipsModal.open && instanceUrl && logicalName && (
        <RelationshipsModal
          instanceUrl={instanceUrl}
          logicalName={logicalName}
          displayName={displayName || logicalName}
          onClose={() => setRelationshipsModal({ open: false })}
        />
      )}
      
      {/* Columns Modal */}
      {columnsModal.open && instanceUrl && logicalName && (
        <ColumnsModal
          instanceUrl={instanceUrl}
          logicalName={logicalName}
          displayName={displayName || logicalName}
          onClose={() => setColumnsModal({ open: false })}
        />
      )}
      
      {/* Keys Modal */}
      {keysModal.open && instanceUrl && logicalName && (
        <KeysModal
          instanceUrl={instanceUrl}
          logicalName={logicalName}
          displayName={displayName || logicalName}
          onClose={() => setKeysModal({ open: false })}
        />
      )}

      {/* Entity Metadata Modal */}
      {entityMetadataModal.open && instanceUrl && logicalName && (
        <EntityDefinitionModal
          open={entityMetadataModal.open}
          instanceUrl={instanceUrl}
          logicalName={logicalName}
          title={`Entity Metadata: ${displayName || logicalName}`}
          onClose={() => setEntityMetadataModal({ open: false })}
        />
      )}
    </>
  )
}
