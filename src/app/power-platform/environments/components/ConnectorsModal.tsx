'use client'

import { useMemo, useState } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { ClientDataTable } from '@/components/ui/client-data-table'
import type { DataTableColumn } from '@/components/ui/data-table'
import DateTime from '@/app/components/DateTime'

interface ConnectorProperties {
  displayName?: string
  publisher?: string
  tier?: string
  createdTime?: string
  changedTime?: string
  iconUri?: string
}

interface Connector {
  id: string
  name?: string
  properties?: ConnectorProperties
}

interface ConnectorsModalProps {
  open: boolean
  title: string
  items: Connector[]
  loading: boolean
  error: string | null
  environmentId: string | null
  onClose: () => void
  onConnectorClick: (connector: Connector, environmentId: string | null) => void
}

function connectorName(connector: Connector) {
  return connector.properties?.displayName || connector.name || ''
}

function connectorKey(connector: Connector) {
  return connector.name || connector.id
}

function timeValue(iso?: string) {
  return iso ? new Date(iso).getTime() : 0
}

function buildConnectorColumns(
  onConnectorClick: (connector: Connector, environmentId: string | null) => void,
  environmentId: string | null,
): DataTableColumn<Connector>[] {
  return [
    {
      key: 'name',
      header: 'Display Name',
      sortable: true,
      sortValue: (c) => connectorName(c).toLowerCase(),
      exportValue: (c) => connectorName(c),
      rowHeader: true,
      cell: (c) => (
        <button
          type="button"
          onClick={() => onConnectorClick(c, environmentId)}
          className="flex items-center gap-2 text-left"
        >
          {c.properties?.iconUri && <img src={c.properties.iconUri} alt="" className="w-5 h-5" />}
          <span className="wrap-anywhere">{connectorName(c) || '-'}</span>
        </button>
      ),
    },
    {
      key: 'publisher',
      header: 'Publisher',
      sortable: true,
      sortValue: (c) => (c.properties?.publisher || '').toLowerCase(),
      exportValue: (c) => c.properties?.publisher ?? '',
      cell: (c) => c.properties?.publisher || '-',
    },
    {
      key: 'tier',
      header: 'Tier',
      sortable: true,
      sortValue: (c) => (c.properties?.tier || '').toLowerCase(),
      exportValue: (c) => c.properties?.tier ?? '',
      cell: (c) => {
        const tier = c.properties?.tier
        return (
          <span className={`inline-block px-2 py-0.5 text-xs font-medium rounded-full ${
            tier === 'Premium' ? 'bg-portal-accent-purple-bg text-portal-accent-purple-fg' :
            tier === 'Standard' ? 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)' :
            'bg-(--portal-standard-surface) text-(--portal-standard-text)'
          }`}>
            {tier || '-'}
          </span>
        )
      },
    },
    {
      key: 'created',
      header: 'Created',
      sortable: true,
      sortValue: (c) => timeValue(c.properties?.createdTime),
      exportValue: (c) => c.properties?.createdTime ?? '',
      className: 'whitespace-nowrap text-xs',
      cell: (c) => <DateTime value={c.properties?.createdTime} fallback="-" />,
    },
    {
      key: 'modified',
      header: 'Modified',
      sortable: true,
      sortValue: (c) => timeValue(c.properties?.changedTime),
      exportValue: (c) => c.properties?.changedTime ?? '',
      className: 'whitespace-nowrap text-xs',
      cell: (c) => <DateTime value={c.properties?.changedTime} fallback="-" />,
    },
    {
      key: 'id',
      header: 'Connector ID',
      exportValue: connectorKey,
      className: 'font-mono text-xs wrap-anywhere',
      cell: connectorKey,
    },
  ]
}

export default function ConnectorsModal({
  open,
  title,
  items,
  loading,
  error,
  environmentId,
  onClose,
  onConnectorClick
}: ConnectorsModalProps) {
  const [showRecentOnly, setShowRecentOnly] = useState(false)
  const columns = useMemo(() => buildConnectorColumns(onConnectorClick, environmentId), [onConnectorClick, environmentId])

  // Recent = created or modified within the last 30 days.
  const recentItems = useMemo(() => {
    if (!showRecentOnly) return items
    const thirtyDaysAgo = new Date()
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30)
    return items.filter((connector) => {
      const props = connector.properties || {}
      const dateStr = props.createdTime || props.changedTime
      return Boolean(dateStr) && new Date(dateStr as string) >= thirtyDaysAgo
    })
  }, [items, showRecentOnly])

  if (!open) return null

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent
        size="full" unstyled
        showClose={false}
        aria-describedby={undefined}
        className="rounded-lg bg-(--portal-standard-panel) shadow-xl flex flex-col"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-(--portal-standard-border)">
          <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">
            {title}
          </DialogTitle>
          <button
            type="button"
            className="px-2 py-1 text-sm rounded border"
            onClick={onClose}
            aria-label="Close"
          >
            Close
          </button>
        </div>
        <div className="flex flex-col flex-1 min-h-0">
          {loading ? (
            <div className="flex items-center gap-3 p-4">
              <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-portal-accent-purple-border"></div>
              <span className="text-(--portal-standard-muted)">Loading connectors...</span>
            </div>
          ) : error ? (
            <div className="text-sm text-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded p-3 m-4">
              <div className="font-medium mb-1">Error loading connectors</div>
              <div className="mb-1">{error}</div>
              <div className="text-xs opacity-80">Tip: Ensure you have permission to view connectors in this environment.</div>
            </div>
          ) : items.length === 0 ? (
            <div className="text-sm text-(--portal-standard-muted) p-4">No connectors found in this environment.</div>
          ) : (
            <>
              <div className="bg-(--portal-standard-panel) px-4 pt-4 pb-3 border-b border-(--portal-standard-border) space-y-3">
                <div className="text-sm text-(--portal-standard-muted)">
                  Total connectors: <span className="font-semibold text-(--portal-standard-text)">{items.length.toLocaleString()}</span>
                  {recentItems.length !== items.length ? (
                    <span className="text-(--portal-standard-muted)"> (showing {recentItems.length.toLocaleString()})</span>
                  ) : null}
                </div>
                {showRecentOnly && (
                  <div className="text-xs text-(--portal-standard-info-text) flex items-center gap-1">
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    Showing only connectors created in the last 30 days
                  </div>
                )}
              </div>
              <div className="overflow-y-auto flex-1 p-4">
                <ClientDataTable<Connector>
                  caption="Connectors"
                  columns={columns}
                  rows={recentItems}
                  getRowKey={(connector, i) => connector.name || connector.id || String(i)}
                  searchLabel="Search connectors"
                  searchPlaceholder="Search by Connector Display Name..."
                  searchValue={(connector) => {
                    const props = connector.properties || {}
                    return `${props.displayName || connector.name || ''} ${props.publisher || ''} ${props.tier || ''}`
                  }}
                  defaultSort={{ key: 'name', direction: 'asc' }}
                  exportFileName="connectors"
                  emptyMessage={recentItems.length > 0
                    ? 'No connectors match your search.'
                    : showRecentOnly ? 'No connectors were created or modified in the last 30 days.' : 'No connectors found in this environment.'}
                  onRowClick={(connector) => onConnectorClick(connector, environmentId)}
                  actions={(
                    <button
                      type="button"
                      onClick={() => setShowRecentOnly(!showRecentOnly)}
                      aria-pressed={showRecentOnly}
                      className={`px-4 py-2 rounded-md font-medium text-sm whitespace-nowrap transition-colors ${
                        showRecentOnly
                          ? 'bg-(--portal-standard-action) text-white hover:bg-(--portal-standard-action-hover)'
                          : 'bg-(--portal-standard-surface) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30'
                      }`}
                    >
                      {showRecentOnly ? '✓ Last 30 Days' : 'Last 30 Days'}
                    </button>
                  )}
                />
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
