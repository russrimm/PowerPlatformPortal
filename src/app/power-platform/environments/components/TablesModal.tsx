'use client'

import { useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { ColumnsButton } from '@/components/ui/columns-button'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { loadTableData } from '../services/tableDataLoader'


interface TableItem {
  logicalName?: string
  displayName?: string
  schemaName?: string
  isActivity?: boolean
  ownershipType?: number
  primaryIdAttribute?: string
  primaryNameAttribute?: string
  description?: string
  logicalCollectionName?: string
  tableType?: string
  entitySetName?: string
  canEnableTTL?: boolean
}

interface TablesModalState {
  open: boolean
  items: TableItem[]
  title: string
  visibleCols?: Record<string, boolean>
  showColPicker?: boolean
  searchText?: string
  instanceUrl?: string
  environmentId?: string | null
  nextLink?: string
  previousLinks?: string[]
  currentPage?: number
  loading?: boolean
}

interface TablesModalProps {
  modal: TablesModalState
  setModal: (state: TablesModalState | ((prev: TablesModalState) => TablesModalState)) => void
  setConversationModal: (state: any) => void
  setTableDataModal: (state: any) => void
  toDataverseApiUrl: (url: string) => string
  fetchJson: (url: string) => Promise<any>
}

interface TableCreateFormState {
  logicalName: string
  schemaName: string
  displayName: string
  displayCollectionName: string
  description: string
  ownershipType: 'UserOwned' | 'OrganizationOwned'
}

const DEFAULT_CREATE_FORM: TableCreateFormState = {
  logicalName: '',
  schemaName: '',
  displayName: '',
  displayCollectionName: '',
  description: '',
  ownershipType: 'UserOwned',
}

function toEntityDefinitionPayload(form: TableCreateFormState) {
  const payload: Record<string, unknown> = {
    LogicalName: form.logicalName.trim(),
    SchemaName: form.schemaName.trim(),
    DisplayName: {
      LocalizedLabels: [{ Label: form.displayName.trim(), LanguageCode: 1033 }],
    },
    DisplayCollectionName: {
      LocalizedLabels: [{ Label: form.displayCollectionName.trim(), LanguageCode: 1033 }],
    },
    OwnershipType: form.ownershipType,
  }

  if (form.description.trim()) {
    payload.Description = {
      LocalizedLabels: [{ Label: form.description.trim(), LanguageCode: 1033 }],
    }
  }

  return payload
}

function toLogicalNameInput(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/__+/g, '_')
    .replace(/^_+|_+$/g, '')
}

export default function TablesModal({
  modal,
  setModal,
  setConversationModal,
  setTableDataModal,
  toDataverseApiUrl,
  fetchJson
}: TablesModalProps) {
  const [showCreateTable, setShowCreateTable] = useState(false)
  const [createForm, setCreateForm] = useState<TableCreateFormState>(DEFAULT_CREATE_FORM)
  const [schemaNameTouched, setSchemaNameTouched] = useState(false)
  const [createPublish, setCreatePublish] = useState(true)
  const [createLoading, setCreateLoading] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [createSuccess, setCreateSuccess] = useState<string | null>(null)

  const currentPage = modal.currentPage || 1
  const hasNextPage = !!modal.nextLink
  const hasPreviousPage = currentPage > 1

  const refreshTables = async () => {
    if (!modal.instanceUrl) return
    try {
      const res = await fetch(`/api/power-platform/dataverse/tables?instanceUrl=${encodeURIComponent(modal.instanceUrl)}&refresh=true`)
      const json = await res.json()
      if (!res.ok) {
        throw new Error(json?.error || 'Failed to refresh tables')
      }
      const items = Array.isArray(json?.value) ? json.value : []
      const sorted = [...items].sort((a, b) => (a?.logicalName || '').localeCompare(b?.logicalName || ''))
      setModal(prev => ({
        ...prev,
        items: sorted,
        nextLink: json['@odata.nextLink'] || json.nextLink,
        previousLinks: [],
        currentPage: 1,
      }))
    } catch (e: any) {
      console.error('Failed to refresh tables:', e)
    }
  }

  const handleCreateTable = async () => {
    if (!modal.instanceUrl) return
    setCreateError(null)
    setCreateSuccess(null)

    const logicalName = createForm.logicalName.trim()
    const schemaName = createForm.schemaName.trim()
    const displayName = createForm.displayName.trim()
    const displayCollectionName = createForm.displayCollectionName.trim()

    if (!logicalName || !schemaName || !displayName || !displayCollectionName) {
      setCreateError('Logical name, schema name, singular display name, and plural display name are required')
      return
    }

    if (!/^[a-z][a-z0-9_]*$/.test(logicalName)) {
      setCreateError('Logical name must start with a letter and contain only lowercase letters, numbers, and underscores')
      return
    }

    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(schemaName)) {
      setCreateError('Schema name must start with a letter and contain only letters, numbers, and underscores')
      return
    }

    const payload = toEntityDefinitionPayload(createForm)

    setCreateLoading(true)
    try {
      const response = await fetch('/api/power-platform/dataverse/entity-definition', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl: modal.instanceUrl,
          data: payload,
          publish: createPublish,
          logicalName,
        }),
      })

      const json = await response.json().catch(() => null)
      if (!response.ok) {
        throw new Error(json?.error || 'Failed to create table')
      }

      setCreateSuccess('Table created successfully')
      setCreateForm(DEFAULT_CREATE_FORM)
      setSchemaNameTouched(false)
      await refreshTables()
    } catch (e: any) {
      setCreateError(e?.message || 'Failed to create table')
    } finally {
      setCreateLoading(false)
    }
  }
  
  // Debug logging when modal renders
  if (process.env.NODE_ENV === 'development' && modal.items.length > 0) {
    console.log('[Tables Modal Render]', {
      itemCount: modal.items.length,
      currentPage,
      hasNextPage,
      nextLink: modal.nextLink ? modal.nextLink.substring(0, 100) + '...' : null
    })
  }
  
  // Handler to load next page
  const loadNextPage = async () => {
    if (!modal.nextLink || !modal.instanceUrl) return
    
    setModal(prev => ({ ...prev, loading: true }))
    try {
      const response = await fetchJson(`/api/power-platform/dataverse/tables?instanceUrl=${encodeURIComponent(modal.instanceUrl)}&nextLink=${encodeURIComponent(modal.nextLink)}`)
      const items = Array.isArray(response?.value) ? response.value : []
      const sorted = [...items].sort((a, b) => (a?.logicalName || '').localeCompare(b?.logicalName || ''))
      
      // Track previous links for back navigation
      const previousLinks = [...(modal.previousLinks || [])]
      if (modal.nextLink) {
        previousLinks.push(modal.nextLink)
      }
      
      setModal(prev => ({
        ...prev,
        items: sorted,
        nextLink: response['@odata.nextLink'] || response.nextLink,
        previousLinks,
        currentPage: (prev.currentPage || 1) + 1,
        loading: false
      }))
    } catch (e) {
      console.error('Failed to load next page:', e)
      setModal(prev => ({ ...prev, loading: false }))
    }
  }
  
  // Handler to load previous page
  const loadPreviousPage = async () => {
    if (currentPage <= 1 || !modal.instanceUrl) return
    
    setModal(prev => ({ ...prev, loading: true }))
    try {
      // For first page, just reload without skiptoken
      if (currentPage === 2) {
        const response = await fetchJson(`/api/power-platform/dataverse/tables?instanceUrl=${encodeURIComponent(modal.instanceUrl)}`)
        const items = Array.isArray(response?.value) ? response.value : []
        const sorted = [...items].sort((a, b) => (a?.logicalName || '').localeCompare(b?.logicalName || ''))
        
        setModal(prev => ({
          ...prev,
          items: sorted,
          nextLink: response['@odata.nextLink'] || response.nextLink,
          previousLinks: [],
          currentPage: 1,
          loading: false
        }))
      } else {
        // For other pages, we would need to track the skiptoken history
        // For now, just go back to page 1
        const response = await fetchJson(`/api/power-platform/dataverse/tables?instanceUrl=${encodeURIComponent(modal.instanceUrl)}`)
        const items = Array.isArray(response?.value) ? response.value : []
        const sorted = [...items].sort((a, b) => (a?.logicalName || '').localeCompare(b?.logicalName || ''))
        
        setModal(prev => ({
          ...prev,
          items: sorted,
          nextLink: response['@odata.nextLink'] || response.nextLink,
          previousLinks: [],
          currentPage: 1,
          loading: false
        }))
      }
    } catch (e) {
      console.error('Failed to load previous page:', e)
      setModal(prev => ({ ...prev, loading: false }))
    }
  }

  if (!modal.open) return null

  return (
    <Dialog open={modal.open} onOpenChange={(open) => { if (!open) setModal({ open: false, items: [], title: '', visibleCols: {}, showColPicker: false }) }}>
      <DialogContent
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="w-full max-w-[96vw] xl:max-w-[92vw] max-h-[calc(100vh-2rem)] flex flex-col rounded-lg bg-(--portal-standard-panel) shadow-xl"
      >
        <div className="flex-shrink-0 flex items-center justify-between px-4 py-3 border-b border-(--portal-standard-border)">
          <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">
            {modal.title}
          </DialogTitle>
          <button
            type="button"
            className="px-2 py-1 text-sm rounded border"
            onClick={() => setModal({ open: false, items: [], title: '', visibleCols: {}, showColPicker: false })}
            aria-label="Close"
          >
            Close
          </button>
        </div>
        <div className="flex flex-col flex-1 min-h-0">
          {modal.items.length === 0 ? (
            <div className="text-sm text-(--portal-standard-muted) p-4">No tables found.</div>
          ) : (
            <>
              <div className="p-4 pb-2">
                {showCreateTable && (
                  <div className="mb-3 rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-surface) p-3">
                    <div className="text-xs text-(--portal-standard-muted) mb-3">
                      Fill out the form below and the EntityDefinition payload will be generated automatically.
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <label className="flex flex-col gap-1 text-xs text-(--portal-standard-text)">
                        Logical Name
                        <input
                          type="text"
                          value={createForm.logicalName}
                          onChange={(e) => {
                            const logicalName = toLogicalNameInput(e.target.value)
                            setCreateForm((prev) => ({
                              ...prev,
                              logicalName,
                              schemaName: schemaNameTouched ? prev.schemaName : logicalName,
                            }))
                          }}
                          className="px-3 py-2 text-sm border border-(--portal-standard-border) rounded bg-white dark:bg-(--portal-standard-border)/60"
                          placeholder="new_customtable"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-xs text-(--portal-standard-text)">
                        Schema Name
                        <input
                          type="text"
                          value={createForm.schemaName}
                          onChange={(e) => {
                            setSchemaNameTouched(true)
                            setCreateForm((prev) => ({ ...prev, schemaName: e.target.value }))
                          }}
                          className="px-3 py-2 text-sm border border-(--portal-standard-border) rounded bg-white dark:bg-(--portal-standard-border)/60"
                          placeholder="new_customtable"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-xs text-(--portal-standard-text)">
                        Display Name (Singular)
                        <input
                          type="text"
                          value={createForm.displayName}
                          onChange={(e) => setCreateForm((prev) => ({ ...prev, displayName: e.target.value }))}
                          className="px-3 py-2 text-sm border border-(--portal-standard-border) rounded bg-white dark:bg-(--portal-standard-border)/60"
                          placeholder="Custom Table"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-xs text-(--portal-standard-text)">
                        Display Name (Plural)
                        <input
                          type="text"
                          value={createForm.displayCollectionName}
                          onChange={(e) => setCreateForm((prev) => ({ ...prev, displayCollectionName: e.target.value }))}
                          className="px-3 py-2 text-sm border border-(--portal-standard-border) rounded bg-white dark:bg-(--portal-standard-border)/60"
                          placeholder="Custom Tables"
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-xs text-(--portal-standard-text)">
                        Ownership Type
                        <select
                          value={createForm.ownershipType}
                          onChange={(e) => setCreateForm((prev) => ({ ...prev, ownershipType: e.target.value as TableCreateFormState['ownershipType'] }))}
                          className="px-3 py-2 text-sm border border-(--portal-standard-border) rounded bg-white dark:bg-(--portal-standard-border)/60"
                        >
                          <option value="UserOwned">User Owned</option>
                          <option value="OrganizationOwned">Organization Owned</option>
                        </select>
                      </label>
                      <label className="md:col-span-2 flex flex-col gap-1 text-xs text-(--portal-standard-text)">
                        Description (Optional)
                        <input
                          type="text"
                          value={createForm.description}
                          onChange={(e) => setCreateForm((prev) => ({ ...prev, description: e.target.value }))}
                          className="px-3 py-2 text-sm border border-(--portal-standard-border) rounded bg-white dark:bg-(--portal-standard-border)/60"
                          placeholder="Stores custom records for ..."
                        />
                      </label>
                    </div>
                    <div className="mt-3">
                      <div className="text-[11px] text-(--portal-standard-muted) mb-1">Generated EntityDefinition JSON preview</div>
                      <pre className="max-h-40 overflow-auto px-3 py-2 text-[11px] border border-(--portal-standard-border) rounded bg-white dark:bg-(--portal-standard-border)/60 text-(--portal-standard-text)">
{JSON.stringify(toEntityDefinitionPayload(createForm), null, 2)}
                      </pre>
                    </div>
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
                        onClick={handleCreateTable}
                        disabled={createLoading}
                        className="px-3 py-1.5 text-xs rounded border border-(--portal-standard-info-text) text-(--portal-standard-info-text) hover:bg-(--portal-standard-info-bg) disabled:opacity-60"
                      >
                        {createLoading ? 'Creating...' : 'Create Table'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowCreateTable(false)
                          setCreateError(null)
                          setCreateSuccess(null)
                          setCreateForm(DEFAULT_CREATE_FORM)
                          setSchemaNameTouched(false)
                        }}
                        className="px-3 py-1.5 text-xs rounded border border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
                      >
                        Cancel
                      </button>
                    </div>
                    {createError && (
                      <div className="mt-2 text-xs text-(--portal-standard-danger-text)">{createError}</div>
                    )}
                    {createSuccess && (
                      <div className="mt-2 text-xs text-(--portal-standard-success-text)">{createSuccess}</div>
                    )}
                  </div>
                )}
                <div className="relative">
                  <ColumnsButton
                    aria-expanded={Boolean(modal.showColPicker)}
                    onClick={() => setModal(prev => ({ ...prev, showColPicker: !prev.showColPicker }))}
                  />
                  {modal.showColPicker ? (
                    <div className="absolute z-50 mt-2 right-0 w-72 max-w-[80vw] bg-(--portal-standard-panel) border border-(--portal-standard-border) rounded shadow-lg p-3">
                      {(() => {
                        const allCols = [
                          { key: 'logicalName', label: 'Logical Name' },
                          { key: 'displayName', label: 'Display Name' },
                          { key: 'schemaName', label: 'Schema Name' },
                          { key: 'tableType', label: 'Storage Type' },
                          { key: 'isActivity', label: 'Is Activity' },
                          { key: 'ownershipType', label: 'Ownership Type' },
                          { key: 'primaryIdAttribute', label: 'Primary ID' },
                          { key: 'primaryNameAttribute', label: 'Primary Name' },
                          { key: 'description', label: 'Description' },
                        ]
                        const vis = modal.visibleCols || {}
                        return (
                          <>
                            <div className="flex items-center justify-between mb-2">
                              <span className="text-xs font-medium text-(--portal-standard-text)">Columns</span>
                              <button
                                type="button"
                                className="text-xs text-(--portal-standard-muted) hover:text-(--portal-standard-text)"
                                aria-label="Close column picker"
                                onClick={() => setModal(prev => ({ ...prev, showColPicker: false }))}
                              >✕</button>
                            </div>
                            <div className="grid grid-cols-1 gap-1 max-h-56 overflow-y-auto pr-1">
                              {allCols.map(c => (
                                <label key={c.key} className="inline-flex items-center gap-2 text-xs text-(--portal-standard-text)">
                                  <input
                                    type="checkbox"
                                    className="rounded border-(--portal-standard-border)"
                                    checked={!!vis[c.key]}
                                    onChange={(e) => setModal(prev => ({ ...prev, visibleCols: { ...(prev.visibleCols || {}), [c.key]: e.target.checked } }))}
                                  />
                                  {c.label}
                                </label>
                              ))}
                            </div>
                            <div className="mt-2 flex gap-2">
                              <button
                                type="button"
                                className="px-2 py-1 rounded border text-xs"
                                onClick={() => setModal(prev => ({ ...prev, visibleCols: { logicalName: true, displayName: true, schemaName: true, tableType: true, canEnableTTL: true, isActivity: true, ownershipType: true, primaryIdAttribute: true, primaryNameAttribute: true, description: true } }))}
                              >Select all</button>
                              <button
                                type="button"
                                className="px-2 py-1 rounded border text-xs"
                                onClick={() => setModal(prev => ({ ...prev, visibleCols: {} }))}
                              >Clear</button>
                            </div>
                          </>
                        )
                      })()}
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="overflow-x-auto overflow-y-auto flex-1 min-h-0 px-4 pb-4">
                {(() => {
                  const cols = [
                    { key: 'logicalName', label: 'Logical Name', render: (t: TableItem) => t.logicalName || '-' },
                    { key: 'displayName', label: 'Display Name', render: (t: TableItem) => t.displayName || t.logicalName || '-' },
                    { key: 'schemaName', label: 'Schema Name', render: (t: TableItem) => t.schemaName || '-' },
                    { key: 'tableType', label: 'Storage Type', render: (t: TableItem) => t.tableType || 'Standard' },
                    { key: 'canEnableTTL', label: 'TTL Enabled', render: (t: TableItem) => {
                      // Show TTL status for Elastic tables
                      if (t.tableType === 'Elastic' || (t.logicalName && (t.logicalName.startsWith('adx_') || t.logicalName.startsWith('msft_')))) {
                        return typeof t.canEnableTTL === 'boolean' ? (t.canEnableTTL ? 'Yes' : 'No') : 'Unknown'
                      }
                      return '-'
                    } },
                    { key: 'isActivity', label: 'Is Activity', render: (t: TableItem) => (typeof t.isActivity === 'boolean' ? (t.isActivity ? 'Yes' : 'No') : '-') },
                    { key: 'ownershipType', label: 'Ownership Type', render: (t: TableItem) => {
                      const map: Record<number, string> = { 0: 'None', 1: 'User or Team', 2: 'Business Unit', 4: 'Organization' }
                      const val = t.ownershipType
                      return (typeof val === 'number' && map[val]) ? map[val] : (val || '-')
                    } },
                    { key: 'primaryIdAttribute', label: 'Primary ID', render: (t: TableItem) => t.primaryIdAttribute || '-' },
                    { key: 'primaryNameAttribute', label: 'Primary Name', render: (t: TableItem) => t.primaryNameAttribute || '-' },
                    { key: 'description', label: 'Description', render: (t: TableItem) => t.description || '-' },
                  ]
                  const visMap = modal.visibleCols || {}
                  const visCols = cols.filter(c => visMap[c.key])
                  
                  // Apply search filter
                  const searchText = (modal.searchText || '').toLowerCase().trim()
                  const filteredItems = searchText
                    ? modal.items.filter(t => 
                        (t.logicalName || '').toLowerCase().includes(searchText) ||
                        (t.displayName || '').toLowerCase().includes(searchText)
                      )
                    : modal.items

                  const activateTable = async (t: TableItem) => {
                              // Any Elastic table opens in the generic elastic log viewer,
                              // scoped to the table that was clicked.
                              const isElastic = t.tableType === 'Elastic' ||
                                (t.logicalName && (t.logicalName.startsWith('adx_') || t.logicalName.startsWith('msft_')))
                              const shouldOpenViewer = t.logicalName === 'flowlog' || isElastic
                              if (shouldOpenViewer && modal.instanceUrl) {
                                const params = new URLSearchParams()
                                if (modal.environmentId) {
                                  params.set('environmentId', modal.environmentId)
                                } else {
                                  params.set('instanceUrl', modal.instanceUrl)
                                }
                                if (t.logicalName) params.set('table', t.logicalName)
                                window.location.href = `/power-platform/elastic-logs?${params.toString()}`
                                return
                              }

                              // If this is conversationtranscript table, show special conversation viewer
                              if (t.logicalName === 'conversationtranscript' && modal.instanceUrl) {
                                setConversationModal({ open: true, items: [], title: 'Conversation Transcripts', loading: true, error: null })
                                try {
                                  const apiUrl = toDataverseApiUrl(modal.instanceUrl)
                                  const params = new URLSearchParams({
                                    instanceUrl: apiUrl,
                                    entitySet: 'conversationtranscripts',
                                    '$select': 'conversationtranscriptid,name,content,createdon',
                                    '$orderby': 'createdon desc',
                                    '$top': '50'
                                  })
                                  const json = await fetchJson(`/api/power-platform/dataverse/query?${params.toString()}`)
                                  const items = Array.isArray(json?.value) ? json.value : []
                                    setConversationModal({ open: true, items, title: 'Conversation Transcripts', loading: false, error: null })
                                  } catch (e: any) {
                                    setConversationModal({ open: true, items: [], title: 'Conversation Transcripts', loading: false, error: e.message })
                                  }
                                return
                              }

                              if (t.logicalName && modal.instanceUrl) {
                                // For all other tables, show generic data viewer
                                await loadTableData({
                                  table: { ...t, logicalName: t.logicalName },
                                  instanceUrl: modal.instanceUrl,
                                  toDataverseApiUrl,
                                  fetchJson,
                                  setTableDataModal,
                                })
                              }
                  }

                  const tableColumns: DataTableColumn<TableItem>[] = visCols.map((c, colIdx) => ({
                    key: c.key,
                    header: c.label,
                    className: 'whitespace-nowrap',
                    rowHeader: colIdx === 0,
                    cell: colIdx === 0
                      ? (t) => (
                        <button type="button" className="text-left w-full" onClick={() => { void activateTable(t) }}>
                          {c.render(t)}
                        </button>
                      )
                      : c.render,
                    exportValue: (t) => c.render(t),
                  }))

                  return (
                    <DataTable<TableItem>
                      caption="Dataverse tables"
                      columns={tableColumns}
                      rows={filteredItems}
                      loadedCount={modal.items.length}
                      getRowKey={(t, i) => t.logicalName || String(i)}
                      search={{
                        value: modal.searchText || '',
                        onChange: (value) => setModal(prev => ({ ...prev, searchText: value })),
                        label: 'Search tables',
                        labelVisuallyHidden: true,
                        placeholder: 'Search by Logical Name or Display Name...',
                      }}
                      exportFileName="dataverse-tables"
                      emptyMessage="No tables match your search."
                      onRowClick={(t) => { void activateTable(t) }}
                      actions={(
                        <button
                          type="button"
                          onClick={() => setShowCreateTable((prev) => !prev)}
                          className="px-3 py-2 text-sm rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) hover:bg-(--portal-standard-border)/30"
                          disabled={!modal.instanceUrl}
                          title="Create a new Dataverse table"
                        >
                          {showCreateTable ? 'Hide Create Table' : 'Create Table'}
                        </button>
                      )}
                    />
                  )
                })()}
              </div>
              
              {/* Pagination Controls - Fixed at bottom, outside scroll area */}
              {(hasNextPage || hasPreviousPage) && (
                <div className="px-4 py-3 border-t border-(--portal-standard-border) bg-(--portal-standard-surface) flex items-center justify-between">
                  <div className="flex items-center gap-3 text-sm text-(--portal-standard-muted)">
                    <span>Page {currentPage}</span>
                    <span className="text-xs">({modal.items.length} tables shown)</span>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={loadPreviousPage}
                      disabled={!hasPreviousPage || modal.loading}
                      className="px-3 py-1.5 text-sm rounded border border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30 disabled:opacity-50 disabled:cursor-not-allowed transition-colors bg-(--portal-standard-panel)"
                    >
                      ← Previous
                    </button>
                    <button
                      type="button"
                      onClick={loadNextPage}
                      disabled={!hasNextPage || modal.loading}
                      className="px-3 py-1.5 text-sm rounded border border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30 disabled:opacity-50 disabled:cursor-not-allowed transition-colors bg-(--portal-standard-panel) font-medium"
                    >
                      {modal.loading ? 'Loading...' : 'Next 100 →'}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
