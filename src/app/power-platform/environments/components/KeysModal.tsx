'use client'

import { useState, useEffect } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

interface KeyAttribute {
  logicalName: string
  keyRank: number
}

interface EntityKey {
  logicalName: string
  schemaName: string
  displayName: string
  keyAttributes: KeyAttribute[]
  isManaged: boolean
  isCustomizable: boolean
  entityKeyIndexStatus?: string
}

interface KeysData {
  logicalName: string
  schemaName: string
  displayName: string
  keys: EntityKey[]
}

interface KeysModalProps {
  instanceUrl: string
  logicalName: string
  displayName: string
  onClose: () => void
}

function keyAttributeNames(key: EntityKey) {
  return [...key.keyAttributes]
    .sort((a, b) => a.keyRank - b.keyRank)
    .map((attr) => attr.logicalName)
    .join(', ')
}

const KEY_COLUMNS: DataTableColumn<EntityKey>[] = [
  { key: 'displayName', header: 'Display Name', rowHeader: true, className: 'wrap-anywhere', exportValue: (key) => key.displayName ?? '', cell: (key) => key.displayName || '-' },
  { key: 'logicalName', header: 'Name', className: 'font-mono wrap-anywhere', cell: (key) => key.logicalName },
  { key: 'keyAttributes', header: 'Key Attributes', className: 'font-mono wrap-anywhere', exportValue: keyAttributeNames, cell: keyAttributeNames },
  { key: 'indexStatus', header: 'Index Status', cell: (key) => key.entityKeyIndexStatus || 'Active' },
  { key: 'managed', header: 'Managed', cell: (key) => (key.isManaged ? 'Yes' : 'No') },
  { key: 'customizable', header: 'Customizable', cell: (key) => (key.isCustomizable ? 'Yes' : 'No') },
]

export default function KeysModal({ 
  instanceUrl, 
  logicalName, 
  displayName, 
  onClose 
}: KeysModalProps) {
  const [data, setData] = useState<KeysData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const fetchKeys = async () => {
      try {
        setLoading(true)
        setError(null)
        
        const params = new URLSearchParams({
          instanceUrl,
          logicalName
        })
        
        const response = await fetch(`/api/power-platform/dataverse/table-keys?${params}`)
        
        if (!response.ok) {
          const errorData = await response.json()
          throw new Error(errorData.error || 'Failed to fetch keys')
        }
        
        const keysData = await response.json()
        setData(keysData)
      } catch (err: any) {
        setError(err.message)
      } finally {
        setLoading(false)
      }
    }
    
    fetchKeys()
  }, [instanceUrl, logicalName])

  const renderKeysTable = (keys: EntityKey[]) => (
    <div className="overflow-auto max-h-full">
      <DataTable<EntityKey>
        caption={`${logicalName} keys`}
        columns={KEY_COLUMNS}
        rows={keys}
        getRowKey={(key) => key.logicalName}
        emptyMessage="No keys found for this table"
      />
    </div>
  )

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        size="full"
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="bg-white rounded-lg shadow-xl flex flex-col"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-(--portal-standard-border) flex justify-between items-center">
          <DialogTitle className="text-xl font-semibold text-(--portal-standard-text)">
            Keys - {displayName}
          </DialogTitle>
          <button
            onClick={onClose}
            className="text-(--portal-standard-muted) hover:text-(--portal-standard-muted) transition-colors"
            aria-label="Close keys modal"
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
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
                <div className="text-(--portal-standard-danger-text) mb-2">Error loading keys</div>
                <div className="text-sm text-(--portal-standard-muted)">{error}</div>
              </div>
            </div>
          ) : data ? (
            <>
              {/* Table */}
              <div className="flex-1 overflow-hidden p-6">
                {renderKeysTable(data.keys)}
              </div>

              {/* Footer */}
              <div className="px-6 py-4 border-t border-(--portal-standard-border) bg-(--portal-standard-surface)">
                <div className="text-sm text-(--portal-standard-muted)">
                  Total keys: {data.keys.length}
                </div>
              </div>
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
