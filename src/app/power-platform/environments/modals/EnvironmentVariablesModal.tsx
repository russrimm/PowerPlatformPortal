'use client'

import { useState } from 'react'
import { PencilIcon, CheckIcon, XMarkIcon, TrashIcon, ArrowDownTrayIcon, ArrowUpTrayIcon } from '@heroicons/react/24/outline'
import { useConfirm } from '@/components/ui/use-confirm'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

interface EnvironmentVariable {
  id?: string
  displayName?: string
  schemaName?: string
  type?: string
  typeCode?: number
  statecode?: number
  defaultValue?: string
  currentValue?: string
  valueId?: string | null
  description?: string
  isrequired?: boolean
  iscustomizable?: boolean
  stateFormatted?: string
}

interface EnvironmentVariablesModalProps {
  isOpen: boolean
  onClose: () => void
  items: EnvironmentVariable[]
  title: string
  loading: boolean
  error: string | null
  instanceUrl?: string | null
  onRefresh?: () => void
}

// Type mappings for environment variables
const VARIABLE_TYPES: Record<number, string> = {
  100000000: 'String',
  100000001: 'Number',
  100000002: 'Boolean',
  100000003: 'JSON',
  100000004: 'Data Source',
  100000005: 'Secret',
}

// State mappings
const STATE_LABELS: Record<number, { label: string; color: string }> = {
  0: { label: 'Active', color: 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)' },
  1: { label: 'Inactive', color: 'bg-(--portal-standard-surface) text-(--portal-standard-text)' },
}

function getTypeLabel(type?: string, typeCode?: number): string {
  // Prefer the formatted type string from API
  if (type) return type
  if (typeCode === undefined || typeCode === null) return '—'
  return VARIABLE_TYPES[typeCode] || `Type ${typeCode}`
}

function getStateInfo(statecode?: number) {
  if (statecode === undefined || statecode === null) return STATE_LABELS[0]
  return STATE_LABELS[statecode] || { label: `State ${statecode}`, color: 'bg-(--portal-standard-surface) text-(--portal-standard-text)' }
}

export default function EnvironmentVariablesModal({ 
  isOpen, 
  onClose, 
  items, 
  title, 
  loading, 
  error,
  instanceUrl,
  onRefresh
}: EnvironmentVariablesModalProps) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editValue, setEditValue] = useState<string>('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null)
  const confirm = useConfirm()

  // Bulk operations state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkMode, setBulkMode] = useState(false)
  const [bulkValue, setBulkValue] = useState<string>('')
  const [bulkProcessing, setBulkProcessing] = useState(false)
  const [showBulkInput, setShowBulkInput] = useState(false)

  if (!isOpen) return null

  const columns: DataTableColumn<EnvironmentVariable>[] = [
    {
      key: 'displayName',
      header: 'Display Name',
      sortable: true,
      sortValue: (variable) => (variable.displayName || '').toLowerCase(),
      exportValue: (variable) => variable.displayName ?? '',
      rowHeader: true,
      className: 'text-xs font-medium wrap-anywhere',
      cell: (variable) => variable.displayName || '—',
    },
    {
      key: 'schemaName',
      header: 'Schema Name',
      sortable: true,
      sortValue: (variable) => (variable.schemaName || '').toLowerCase(),
      exportValue: (variable) => variable.schemaName ?? '',
      className: 'text-xs font-mono wrap-anywhere',
      cell: (variable) => variable.schemaName || '—',
    },
    {
      key: 'type',
      header: 'Type',
      sortable: true,
      sortValue: (variable) => getTypeLabel(variable.type, variable.typeCode),
      className: 'text-xs',
      cell: (variable) => (
        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)">
          {getTypeLabel(variable.type, variable.typeCode)}
        </span>
      ),
    },
    {
      key: 'currentValue',
      header: 'Current Value',
      exportValue: (variable) => variable.currentValue || variable.defaultValue || '',
      className: 'text-xs max-w-xs',
      cell: (variable) => editingId === variable.id ? (
        <input
          type="text"
          aria-label={`Current value for ${variable.displayName || variable.schemaName || 'environment variable'}`}
          value={editValue}
          onChange={(e) => setEditValue(e.target.value)}
          className="w-full px-2 py-1 border border-(--portal-standard-border) rounded bg-(--portal-standard-panel) text-(--portal-standard-text) focus:ring-2 focus:ring-[color:var(--portal-standard-focus)] focus:border-transparent"
          autoFocus
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              handleSaveEdit(variable)
            } else if (e.key === 'Escape') {
              handleCancelEdit()
            }
          }}
        />
      ) : (
        <span className="block wrap-anywhere" title={variable.currentValue || variable.defaultValue}>
          {variable.currentValue || variable.defaultValue || '—'}
        </span>
      ),
    },
    {
      key: 'defaultValue',
      header: 'Default Value',
      exportValue: (variable) => variable.defaultValue ?? '',
      className: 'text-xs max-w-xs wrap-anywhere',
      cell: (variable) => <span title={variable.defaultValue}>{variable.defaultValue || '—'}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      sortable: true,
      sortValue: (variable) => getStateInfo(variable.statecode).label,
      className: 'text-xs',
      cell: (variable) => {
        const stateInfo = getStateInfo(variable.statecode)
        return (
          <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${stateInfo.color}`}>
            {stateInfo.label}
          </span>
        )
      },
    },
    {
      key: 'required',
      header: 'Required',
      sortable: true,
      sortValue: (variable) => (variable.isrequired ? 'Yes' : 'No'),
      exportValue: (variable) => (variable.isrequired ? 'Yes' : 'No'),
      className: 'text-xs',
      cell: (variable) => variable.isrequired ? (
        <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)">
          <span aria-hidden="true">✓</span>
          <span className="sr-only">Required</span>
        </span>
      ) : (
        <span className="text-(--portal-standard-muted)">
          <span aria-hidden="true">—</span>
          <span className="sr-only">Not required</span>
        </span>
      ),
    },
  ]
  if (!bulkMode) {
    columns.push({
      key: 'actions',
      header: 'Actions',
      exportable: false,
      className: 'text-xs',
      cell: (variable) => editingId === variable.id ? (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleSaveEdit(variable)}
            disabled={saving}
            className="p-1.5 text-(--portal-standard-success-text) hover:text-(--portal-standard-success-text) hover:bg-(--portal-standard-success-bg) rounded transition-colors disabled:opacity-50"
            title="Save"
            aria-label="Save value"
          >
            {saving ? (
              <div className="animate-spin h-5 w-5 border-2 border-(--portal-standard-success-text) border-t-transparent rounded-full"></div>
            ) : (
              <CheckIcon className="h-5 w-5" />
            )}
          </button>
          <button
            type="button"
            onClick={handleCancelEdit}
            disabled={saving}
            className="p-1.5 text-(--portal-standard-danger-text) hover:text-(--portal-standard-danger-text) hover:bg-(--portal-standard-danger-bg) rounded transition-colors disabled:opacity-50"
            title="Cancel"
            aria-label="Cancel editing"
          >
            <XMarkIcon className="h-5 w-5" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => handleEditClick(variable)}
          className="p-1.5 text-portal-accent-indigo-fg hover:text-portal-accent-indigo-fg hover:bg-black/5 dark:hover:bg-white/10 rounded transition-colors"
          title="Edit value"
          aria-label={`Edit value for ${variable.displayName || variable.schemaName || 'environment variable'}`}
        >
          <PencilIcon className="h-5 w-5" />
        </button>
      ),
    })
  }

  const handleBulkUpdate = async () => {
    if (!instanceUrl || selectedIds.size === 0 || !bulkValue.trim()) return

    setBulkProcessing(true)
    setSaveError(null)

    const selectedVars = items.filter(v => v.id && selectedIds.has(v.id))
    let successCount = 0
    let errorCount = 0
    const batchSize = 5 // Process 5 at a time to avoid overwhelming the API

    try {
      // Process in batches
      for (let i = 0; i < selectedVars.length; i += batchSize) {
        const batch = selectedVars.slice(i, i + batchSize)
        
        await Promise.all(
          batch.map(async (variable) => {
            try {
              const response = await fetch('/api/power-platform/environment-variables/update', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  instanceUrl,
                  definitionId: variable.id,
                  value: bulkValue,
                  valueId: variable.valueId
                })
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
        setSaveSuccess(`Successfully updated ${successCount} environment variables`)
        setSelectedIds(new Set())
        setBulkValue('')
        setShowBulkInput(false)
        setTimeout(() => {
          setSaveSuccess(null)
          if (onRefresh) onRefresh()
        }, 1500)
      } else {
        setSaveError(`Updated ${successCount} variables, failed ${errorCount}`)
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Bulk update failed')
    } finally {
      setBulkProcessing(false)
    }
  }

  const handleExportConfig = () => {
    const selectedVars = items.filter(v => v.id && selectedIds.has(v.id))
    const config = {
      exported: new Date().toISOString(),
      instanceUrl,
      variables: selectedVars.map(v => ({
        schemaName: v.schemaName,
        displayName: v.displayName,
        type: v.type,
        currentValue: v.currentValue,
        defaultValue: v.defaultValue,
        description: v.description
      }))
    }
    
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `env-vars-${new Date().toISOString().split('T')[0]}.json`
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
        
        if (!config.variables || !Array.isArray(config.variables)) {
          throw new Error('Invalid configuration file')
        }

        setBulkProcessing(true)
        let successCount = 0
        let errorCount = 0

        for (const varConfig of config.variables) {
          const existing = items.find(v => v.schemaName === varConfig.schemaName)
          if (!existing?.id) {
            errorCount++
            continue
          }

          try {
            const response = await fetch('/api/power-platform/environment-variables/update', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                instanceUrl,
                definitionId: existing.id,
                value: varConfig.currentValue || varConfig.defaultValue,
                valueId: existing.valueId
              })
            })

            if (response.ok) successCount++
            else errorCount++
          } catch {  
            errorCount++
          }
        }

        setSaveSuccess(`Imported ${successCount} variables${errorCount > 0 ? `, ${errorCount} failed` : ''}`)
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

  const handleBulkDelete = async () => {
    if (!(await confirm({
      title: `Reset ${selectedIds.size} environment variable${selectedIds.size !== 1 ? 's' : ''}?`,
      description: 'This will remove their current values.',
      destructive: true,
      confirmText: 'Reset',
    }))) {
      return
    }

    // Note: Deletion would require a DELETE endpoint in the API
    // For now, this would set values to empty/null
    setSaveError('Bulk delete not yet implemented')
  }

  const handleEditClick = (variable: EnvironmentVariable) => {
    setEditingId(variable.id || null)
    setEditValue(variable.currentValue || variable.defaultValue || '')
    setSaveError(null)
    setSaveSuccess(null)
  }

  const handleCancelEdit = () => {
    setEditingId(null)
    setEditValue('')
    setSaveError(null)
  }

  const handleSaveEdit = async (variable: EnvironmentVariable) => {
    if (!instanceUrl || !variable.id) return

    try {
      setSaving(true)
      setSaveError(null)

      const response = await fetch('/api/power-platform/environment-variables/update', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          instanceUrl,
          definitionId: variable.id,
          value: editValue,
          valueId: variable.valueId
        })
      })

      const result = await response.json()

      if (!response.ok) {
        throw new Error(result.error || 'Failed to update environment variable')
      }

      setSaveSuccess(`Successfully ${result.updated ? 'updated' : 'created'} value`)
      setEditingId(null)
      setEditValue('')
      
      // Refresh the list after 1 second
      setTimeout(() => {
        setSaveSuccess(null)
        if (onRefresh) {
          onRefresh()
        }
      }, 1000)

    } catch (err) {
      console.error('Error saving environment variable:', err)
      setSaveError(err instanceof Error ? err.message : 'Unknown error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent
        size="full"
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="bg-(--portal-standard-panel) rounded-lg shadow-2xl overflow-hidden flex flex-col"
        onEscapeKeyDown={(event) => { if (saving) event.preventDefault() }}
        onInteractOutside={(event) => { if (saving) event.preventDefault() }}
      >
        <div className="bg-gradient-to-r from-portal-accent-indigo-solid to-portal-accent-indigo-solid-hover dark:to-portal-accent-indigo-solid-hover text-white px-6 py-2.5">
          <div className="flex items-center justify-between mb-3">
            <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
            <button
              type="button"
              onClick={onClose}
              className="text-white hover:text-gray-200 text-2xl leading-none"
              aria-label="Close"
            >
              ×
            </button>
          </div>
          
          {/* Bulk Operations Toolbar */}
          {items.length > 0 && (
            <div className="flex items-center gap-2 text-sm">
              <button
                onClick={() => {
                  setBulkMode(!bulkMode)
                  setSelectedIds(new Set())
                  setShowBulkInput(false)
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
                        className="px-3 py-1.5 bg-(--portal-standard-danger-text)/80 hover:bg-red-500 rounded transition-colors disabled:opacity-50 flex items-center gap-1"
                      >
                        <TrashIcon className="h-4 w-4" />
                        Reset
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
            <div className="mt-3 flex items-center gap-2">
              <input
                type="text"
                aria-label="Bulk value"
                value={bulkValue}
                onChange={(e) => setBulkValue(e.target.value)}
                placeholder="Enter value to apply to all selected variables"
                className="flex-1 px-3 py-2 rounded bg-white/10 border border-white/30 text-white placeholder-white/60 focus:outline-none focus:ring-2 focus:ring-white/50"
              />
              <button
                onClick={handleBulkUpdate}
                disabled={!bulkValue.trim() || bulkProcessing}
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
                    Apply to {selectedIds.size} variable{selectedIds.size !== 1 ? 's' : ''}
                  </>
                )}
              </button>
              <button
                aria-label="Cancel bulk update"
                onClick={() => {
                  setShowBulkInput(false)
                  setBulkValue('')
                }}
                className="px-3 py-2 bg-red-600 hover:bg-red-700 rounded transition-colors"
              >
                <XMarkIcon aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>
          )}
        </div>
        <div className="flex-1 overflow-auto p-6">
          {saveSuccess && (
            <div className="mb-4 bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 text-(--portal-standard-success-text) px-4 py-3 rounded flex items-center">
              <CheckIcon className="h-5 w-5 mr-2" />
              <span>{saveSuccess}</span>
            </div>
          )}
          {saveError && (
            <div className="mb-4 bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 text-(--portal-standard-danger-text) px-4 py-3 rounded">
              <div className="font-semibold mb-1">Error saving environment variable</div>
              <div className="text-sm">{saveError}</div>
            </div>
          )}
          {loading && (
            <div className="flex items-center justify-center py-12">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-portal-accent-indigo-border"></div>
            </div>
          )}
          {error && (
            <div className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 text-(--portal-standard-danger-text) px-4 py-3 rounded">
              <div className="font-semibold mb-1">Error loading environment variables</div>
              <div className="text-sm">{error}</div>
            </div>
          )}
          {!loading && !error && items.length === 0 && (
            <div className="text-center py-12 text-(--portal-standard-muted)">
              No environment variables found
            </div>
          )}
          {!loading && !error && items.length > 0 && (
            <div>
              <DataTable<EnvironmentVariable>
                caption="Environment variables"
                columns={columns}
                rows={items}
                getRowKey={(variable, idx) => variable.id || `row-${idx}`}
                search={{
                  label: 'Search environment variables',
                  labelVisuallyHidden: true,
                  placeholder: 'Search by display name, schema name, or value...',
                  searchValue: (variable) => [variable.displayName, variable.schemaName, variable.currentValue, variable.defaultValue].filter(Boolean).join(' '),
                }}
                exportFileName="environment-variables"
                selection={bulkMode ? {
                  selectedKeys: Array.from(selectedIds),
                  onSelectionChange: (keys) => setSelectedIds(new Set(keys.filter((key) => items.some((variable) => variable.id === key)))),
                  rowLabel: (variable) => variable.displayName || variable.schemaName || 'environment variable',
                } : undefined}
              />
              {items.some(v => v.description) && (
                <div className="mt-6 space-y-3">
                  <h4 className="text-sm font-semibold text-(--portal-standard-text)">Descriptions</h4>
                  {items.filter(v => v.description).map((variable, idx) => (
                    <div key={variable.id || idx} className="bg-(--portal-standard-surface) rounded-lg p-3">
                      <div className="font-mono text-sm text-portal-accent-indigo-fg mb-1">
                        {variable.schemaName}
                      </div>
                      <div className="text-sm text-(--portal-standard-text)">
                        {variable.description}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
