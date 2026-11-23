'use client'

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { ClientDataTable } from '@/components/ui/client-data-table'
import type { DataTableColumn } from '@/components/ui/data-table'
import { formatAbsoluteDateTime } from '@/lib/time'

interface ConnectionStatus {
  status?: string
  error?: { code?: string; message?: string }
}

interface ConnectionUser {
  id?: string
  displayName?: string
  email?: string
  name?: string
}

interface ConnectionMetadata {
  allowSharing?: boolean
  brandColor?: string
  source?: string
  version?: { current?: string; previous?: string }
}

interface ConnectionProperties {
  displayName?: string
  createdTime?: string
  changedTime?: string
  expirationTime?: string
  iconUri?: string
  iconBrandColor?: string
  publisher?: string
  tier?: string
  isCustomApi?: boolean
  isOnPremiseConnection?: boolean
  capabilities?: string[]
  statuses?: ConnectionStatus[]
  authenticatedUser?: { name?: string; email?: string }
  createdBy?: ConnectionUser
  updatedBy?: ConnectionUser
  description?: string
  apiVersion?: string
  primaryRuntimeUrl?: string
  runtimeUrls?: string[]
  connectorId?: string
  connectionReferenceCount?: number
  accountName?: string
  rateLimit?: number
  releaseTag?: string
  metadata?: ConnectionMetadata
}

interface Connection {
  id: string
  name?: string
  properties?: ConnectionProperties
}

interface ConnectionsModalProps {
  open: boolean
  title: string
  items: Connection[]
  loading: boolean
  error: string | null
  environmentId: string | null
  onClose: () => void
}

function fmtDate(iso?: string) {
  return formatAbsoluteDateTime(iso, '—')
}

function getConnectionStatus(statuses?: ConnectionStatus[]): { label: string; ok: boolean; error?: string } {
  if (!statuses || statuses.length === 0) return { label: 'Unknown', ok: false }
  const first = statuses[0]
  const s = first?.status?.toLowerCase() ?? ''
  const ok = s === 'connected'
  return { label: first?.status || 'Unknown', ok, error: first?.error?.message }
}

function connectionDisplayName(c: Connection) {
  return c.properties?.displayName || c.name || c.id
}

function connectedAsOf(c: Connection) {
  const p = c.properties
  return p?.authenticatedUser?.name || p?.authenticatedUser?.email || p?.accountName
}

function createdByOf(c: Connection) {
  return c.properties?.createdBy?.displayName || c.properties?.createdBy?.email
}

function connectionSearchText(c: Connection) {
  const p = c.properties
  return [
    p?.displayName || c.name || '',
    p?.publisher || '',
    p?.description || '',
    p?.authenticatedUser?.name || p?.authenticatedUser?.email || '',
  ].join(' ')
}

const CONNECTION_COLUMNS: DataTableColumn<Connection>[] = [
  {
    key: 'icon',
    header: 'Connector icon',
    headerVisuallyHidden: true,
    exportable: false,
    width: '2.5rem',
    cell: (c) => {
      const p = c.properties
      return p?.iconUri ? (
        <img
          src={p.iconUri}
          alt=""
          className="w-6 h-6 rounded object-contain"
          style={p.iconBrandColor ? { background: p.iconBrandColor } : undefined}
          onError={e => { (e.target as HTMLImageElement).style.display = 'none' }}
        />
      ) : (
        <span className="text-base" aria-hidden="true">🔗</span>
      )
    },
  },
  {
    key: 'name',
    header: 'Display Name',
    sortable: true,
    sortValue: connectionDisplayName,
    rowHeader: true,
    exportValue: connectionDisplayName,
    className: 'font-medium max-w-xs',
    cell: (c) => (
      <span className="flex items-center gap-1.5 flex-wrap">
        <span className="text-(--portal-standard-text) wrap-anywhere">{connectionDisplayName(c)}</span>
        {c.properties?.isCustomApi && (
          <span className="inline-flex items-center px-1.5 py-0 rounded text-xs font-medium bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)">Custom</span>
        )}
        {c.properties?.isOnPremiseConnection && (
          <span className="inline-flex items-center px-1.5 py-0 rounded text-xs font-medium bg-(--portal-standard-surface) text-(--portal-standard-muted)">On-Prem</span>
        )}
      </span>
    ),
  },
  {
    key: 'status',
    header: 'Status',
    sortable: true,
    sortValue: (c) => c.properties?.statuses?.[0]?.status || '',
    exportValue: (c) => (c.properties?.statuses ? getConnectionStatus(c.properties.statuses).label : ''),
    cell: (c) => {
      const p = c.properties
      if (!p?.statuses) return <span className="text-(--portal-standard-muted) text-xs">—</span>
      const { label, ok, error: statusError } = getConnectionStatus(p.statuses)
      return (
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${
            ok
              ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
              : label === 'Unknown'
              ? 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
              : 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)'
          }`}
          title={statusError}
        >
          <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-current" />
          {label}
        </span>
      )
    },
  },
  {
    key: 'connectedAs',
    header: 'Connected As',
    exportValue: (c) => connectedAsOf(c) ?? '',
    className: 'text-(--portal-standard-muted) max-w-[12rem]',
    cell: (c) => <span className="wrap-anywhere" title={connectedAsOf(c)}>{connectedAsOf(c) || '—'}</span>,
  },
  {
    key: 'created',
    header: 'Created',
    sortable: true,
    sortValue: (c) => c.properties?.createdTime || '',
    exportValue: (c) => c.properties?.createdTime ?? '',
    className: 'text-(--portal-standard-muted) whitespace-nowrap text-xs',
    cell: (c) => fmtDate(c.properties?.createdTime),
  },
  {
    key: 'createdBy',
    header: 'Created By',
    exportValue: (c) => createdByOf(c) ?? '',
    className: 'text-(--portal-standard-muted) max-w-[10rem]',
    cell: (c) => <span className="wrap-anywhere" title={createdByOf(c)}>{createdByOf(c) || '—'}</span>,
  },
  {
    key: 'expires',
    header: 'Expires At',
    exportValue: (c) => c.properties?.expirationTime ?? '',
    className: 'text-(--portal-standard-muted) whitespace-nowrap text-xs',
    cell: (c) => fmtDate(c.properties?.expirationTime),
  },
]
export default function ConnectionsModal({
  open,
  title,
  items,
  loading,
  error,
  onClose,
}: ConnectionsModalProps) {
  if (!open) return null

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        className="bg-(--portal-standard-panel) rounded-xl shadow-2xl w-full max-w-6xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-(--portal-standard-border) shrink-0">
          <div>
            <DialogTitle className="text-lg font-semibold text-(--portal-standard-text)">{title}</DialogTitle>
            <DialogDescription className="text-sm text-(--portal-standard-muted) mt-0.5">
              {!loading && !error
                ? `${items.length} connection${items.length !== 1 ? 's' : ''}`
                : 'Review environment connections.'}
            </DialogDescription>
          </div>
          <button type="button" onClick={onClose} className="text-(--portal-standard-muted) hover:text-(--portal-standard-muted) text-xl leading-none" aria-label="Close">✕</button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-auto">
          {loading && (
            <div className="flex items-center justify-center py-16 gap-2 text-sm text-(--portal-standard-muted)">
              <div className="w-4 h-4 border-2 border-(--portal-standard-info-text) border-t-transparent rounded-full animate-spin" />
              Loading connections…
            </div>
          )}
          {error && (
            <div className="p-6 text-sm text-(--portal-standard-danger-text)">{error}</div>
          )}
          {!loading && !error && (
            <ClientDataTable<Connection>
              caption="Connections"
              columns={CONNECTION_COLUMNS}
              rows={items}
              getRowKey={(c, i) => c.id || String(i)}
              searchLabel="Search connections"
              searchPlaceholder="Search by name, publisher, or user…"
              searchValue={connectionSearchText}
              defaultSort={{ key: 'name', direction: 'asc' }}
              exportFileName="connections"
              emptyMessage={items.length === 0 ? 'No connections found in this environment.' : 'No connections match your search.'}
              expandable={{
                rowLabel: connectionDisplayName,
                renderExpandedRow: (c) => {
                  const p = c.properties
                  const { error: statusError } = getConnectionStatus(p?.statuses)
                  return (
                            <div className="grid grid-cols-2 md:grid-cols-3 gap-x-8 gap-y-2 text-sm">
                              {p?.description && (
                                <div className="col-span-2 md:col-span-3">
                                  <span className="text-(--portal-standard-muted)">Description: </span>
                                  <span className="text-(--portal-standard-text)">{p.description}</span>
                                </div>
                              )}
                              {c.name && (
                                <div>
                                  <span className="text-(--portal-standard-muted)">Internal Name: </span>
                                  <span className="text-(--portal-standard-text) font-mono text-xs break-all">{c.name}</span>
                                </div>
                              )}
                              {p?.connectorId && (
                                <div>
                                  <span className="text-(--portal-standard-muted)">Connector ID: </span>
                                  <span className="text-(--portal-standard-text) font-mono text-xs break-all">{p.connectorId.split('/').pop()}</span>
                                </div>
                              )}
                              {p?.apiVersion && (
                                <div>
                                  <span className="text-(--portal-standard-muted)">API Version: </span>
                                  <span className="text-(--portal-standard-text)">{p.apiVersion}</span>
                                </div>
                              )}
                              {(p?.createdBy?.displayName || p?.createdBy?.email) && (
                                <div>
                                  <span className="text-(--portal-standard-muted)">Created By: </span>
                                  <span className="text-(--portal-standard-text)">{p.createdBy?.displayName || p.createdBy?.email}</span>
                                </div>
                              )}
                              {(p?.updatedBy?.displayName || p?.updatedBy?.email) && (
                                <div>
                                  <span className="text-(--portal-standard-muted)">Updated By: </span>
                                  <span className="text-(--portal-standard-text)">{p.updatedBy?.displayName || p.updatedBy?.email}</span>
                                </div>
                              )}
                              {p?.expirationTime && (
                                <div>
                                  <span className="text-(--portal-standard-muted)">Expires: </span>
                                  <span className="text-(--portal-standard-text)">{fmtDate(p.expirationTime)}</span>
                                </div>
                              )}
                              {p?.connectionReferenceCount !== undefined && (
                                <div>
                                  <span className="text-(--portal-standard-muted)">Connection Refs: </span>
                                  <span className="text-(--portal-standard-text)">{p.connectionReferenceCount}</span>
                                </div>
                              )}
                              {p?.rateLimit !== undefined && (
                                <div>
                                  <span className="text-(--portal-standard-muted)">Rate Limit: </span>
                                  <span className="text-(--portal-standard-text)">{p.rateLimit}</span>
                                </div>
                              )}
                              {p?.releaseTag && (
                                <div>
                                  <span className="text-(--portal-standard-muted)">Release Tag: </span>
                                  <span className="text-(--portal-standard-text)">{p.releaseTag}</span>
                                </div>
                              )}
                              {p?.metadata?.source && (
                                <div>
                                  <span className="text-(--portal-standard-muted)">Source: </span>
                                  <span className="text-(--portal-standard-text)">{p.metadata.source}</span>
                                </div>
                              )}
                              {p?.metadata?.allowSharing !== undefined && (
                                <div>
                                  <span className="text-(--portal-standard-muted)">Allow Sharing: </span>
                                  <span className="text-(--portal-standard-text)">{p.metadata.allowSharing ? 'Yes' : 'No'}</span>
                                </div>
                              )}
                              {p?.metadata?.version?.current && (
                                <div>
                                  <span className="text-(--portal-standard-muted)">Connector Version: </span>
                                  <span className="text-(--portal-standard-text)">{p.metadata.version.current}</span>
                                </div>
                              )}
                              {p?.capabilities && p.capabilities.length > 0 && (
                                <div className="col-span-2 md:col-span-3">
                                  <span className="text-(--portal-standard-muted)">Capabilities: </span>
                                  <span className="text-(--portal-standard-text)">{p.capabilities.join(', ')}</span>
                                </div>
                              )}
                              {p?.primaryRuntimeUrl && (
                                <div className="col-span-2 md:col-span-3">
                                  <span className="text-(--portal-standard-muted)">Runtime URL: </span>
                                  <span className="text-(--portal-standard-text) font-mono text-xs break-all">{p.primaryRuntimeUrl}</span>
                                </div>
                              )}
                              {statusError && (
                                <div className="col-span-2 md:col-span-3">
                                  <span className="text-(--portal-standard-danger-text)">Status Error: </span>
                                  <span className="text-(--portal-standard-text)">{statusError}</span>
                                </div>
                              )}
                            </div>
                  )
                },
              }}
            />
          )}
        </div>

        {/* Footer */}
        {!loading && !error && (
          <div className="flex items-center justify-between px-6 py-3 border-t border-(--portal-standard-border) shrink-0">
            <span className="text-xs text-(--portal-standard-muted)">
              {items.length.toLocaleString()} connection{items.length !== 1 ? 's' : ''} loaded
            </span>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-sm rounded-lg border border-(--portal-standard-border) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30"
            >
              Close
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
