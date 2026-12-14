'use client'

import { formatCalendarDate } from '@/lib/time'
import { useEffect, useState } from 'react'
import { XMarkIcon, LinkIcon, PuzzlePieceIcon } from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

// ── Dataverse canvasapp metadata ──────────────────────────────────────────────
// Reference: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/canvasapp?view=dataverse-latest

interface CanvasAppDvMeta {
  canvasappid: string
  name?: string
  displayname?: string
  status?: number           // 0=Draft, 1=Published
  appversion?: string
  publishedappversion?: string
  publisher?: string
  description?: string
  ismanaged?: boolean
  iscdsupgraded?: boolean   // true = uses Dataverse (Common Data Service upgraded)
  bypassconsent?: boolean   // true = bypasses consent prompt (security-relevant)
  isfeaturedapp?: boolean
  isheroapp?: boolean
  createdon?: string
  modifiedon?: string
  createdbyclientversion?: string  // Power Apps Studio version
  minappversion?: string           // minimum required runtime version
  solutionid?: string
  appopenuriwebsite?: string
  documenturi?: string
}

function dvStatusLabel(status?: number): string {
  if (status === 1) return 'Published'
  if (status === 0) return 'Draft'
  return 'Unknown'
}

export interface ConnectionReference {
  displayName?: string
  /** 'derived' when the apps API built displayName from the connector slug. */
  displayNameSource?: 'provider' | 'derived'
  iconUri?: string
  id?: string
  connectionName?: string
  type?: string
  tier?: string
  apiTier?: string
  connectionType?: string
}

export interface EmbeddedAppInfo {
  siteUrl?: string
  listUrl?: string
  listId?: string
  type?: string
}

export interface AppProperties {
  displayName: string
  state: string
  appType?: string
  owner?: { id?: string; displayName?: string; email?: string }
  lastModifiedByUser?: { id?: string; displayName?: string; email?: string }
  // Normalized timestamp fields (set server-side from createdAt/lastModifiedAt)
  createdTime?: string
  lastModifiedTime?: string
  // Raw resource-query fields — used as fallback when server cache is stale
  createdAt?: string
  lastModifiedAt?: string
  createdBy?: string
  lastModifiedBy?: string
  appVersion?: string
  description?: string
  appUri?: string
  connectionReferences?: Record<string, ConnectionReference>
  sharedGroupsCount?: number
  sharedUsersCount?: number
  backgroundImageUri?: string
  iconUri?: string
  /** SharePoint site/list details, present only for apps created via "Customize forms" on a SharePoint list. */
  embeddedApp?: EmbeddedAppInfo
}

export interface App {
  id: string
  name?: string
  type?: string
  tags?: unknown
  appUris?: unknown
  _appKind?: 'Canvas' | 'ModelDriven' | 'Code' | 'Managed' | 'AppBuilder' | 'Other'
  _kind?: string
  _kindLabel?: string
  _kindDetail?: string
  properties: AppProperties
}

interface AppDetailsModalProps {
  app: App | null
  isOpen: boolean
  onClose: () => void
  /** Optional slug → iconUri map fetched from /api/power-platform/connectors */
  connectorIconMap?: Record<string, string>
  /** Optional slug → display name map fetched from /api/power-platform/connectors */
  connectorNameMap?: Record<string, string>
  /** Dataverse instance URL for the selected environment — used to enrich canvas apps */
  instanceUrl?: string | null
}

function ConnectorIcon({ iconUri, name }: { iconUri?: string; name: string }) {
  if (iconUri) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={iconUri}
        alt={name}
        className="w-5 h-5 rounded object-contain"
        onError={(e) => { (e.target as HTMLImageElement).style.display = 'none' }}
      />
    )
  }
  return <PuzzlePieceIcon className="w-5 h-5 text-(--portal-standard-info-text)" />
}

/**
 * Resolves a connection reference's display name. App metadata often omits
 * `displayName` (or the apps API derives one from the slug, such as
 * "Office365users"), so prefer the connectors catalog name over any derived label.
 */
export function connectorDisplayName(
  key: string,
  ref: ConnectionReference,
  connectorNameMap: Record<string, string> = {},
): string {
  if (ref.displayName && ref.displayNameSource !== 'derived') return ref.displayName
  const segment = key.split('/').pop() ?? key
  const idSegment = ref.id?.split('/').pop()
  const catalogName = connectorNameMap[key] || connectorNameMap[segment] ||
    (ref.id ? connectorNameMap[ref.id] : undefined) || (idSegment ? connectorNameMap[idSegment] : undefined)
  if (catalogName) return catalogName
  if (ref.displayName) return ref.displayName
  return segment
    .replace(/^shared_/, '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

export default function AppDetailsModal({ app, isOpen, onClose, connectorIconMap = {}, connectorNameMap = {}, instanceUrl }: AppDetailsModalProps) {
  const [dvMeta, setDvMeta] = useState<CanvasAppDvMeta | null>(null)
  const [dvLoading, setDvLoading] = useState(false)

  // Fetch Dataverse canvasapp metadata when the modal opens for a Canvas app
  useEffect(() => {
    if (!isOpen || !app || !instanceUrl || app._appKind !== 'Canvas') {
      setDvMeta(null)
      return
    }
    const canvasappid = app.name   // resource query name == canvasappid GUID
    if (!canvasappid) { setDvMeta(null); return }

    let cancelled = false
    setDvLoading(true)
    setDvMeta(null)
    fetch(`/api/power-platform/dataverse/canvasapps?instanceUrl=${encodeURIComponent(instanceUrl)}&canvasappid=${encodeURIComponent(canvasappid)}`)
      .then(r => (r.ok ? r.json() : null))
      .then(data => { if (!cancelled) setDvMeta(data ?? null) })
      .catch(() => { if (!cancelled) setDvMeta(null) })
      .finally(() => { if (!cancelled) setDvLoading(false) })

    return () => { cancelled = true }
  }, [isOpen, app, instanceUrl])

  if (!isOpen || !app) return null

  const connectors = app.properties.connectionReferences
    ? Object.entries(app.properties.connectionReferences)
    : []

  return (
    <Dialog open={isOpen && !!app} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        size="full"
        unstyled
        showClose={false}
        className="portal-card border rounded-xl shadow-2xl flex flex-col"
      >
        {/* Header */}
        <div className="flex items-start justify-between p-6 border-b border-(--portal-standard-border)">
          <div className="pr-4">
            <DialogTitle className="text-xl font-semibold text-(--portal-standard-text) dark:text-white leading-tight">
              {app.properties.displayName}
            </DialogTitle>
            <DialogDescription className="text-sm text-(--portal-standard-muted) mt-1">
              {app.properties.appType || app._kindLabel || (app._appKind === 'ModelDriven' ? 'Model-driven app' : 'Canvas App')}
            </DialogDescription>
          </div>
          <button
            onClick={onClose}
            className="text-(--portal-standard-muted) hover:text-(--portal-standard-muted) transition-colors shrink-0"
            aria-label="Close"
          >
            <XMarkIcon className="w-6 h-6" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="overflow-y-auto flex-1 p-6 space-y-6">
          {/* Status badge */}
          <div className="flex items-center gap-2">
            <span className={`px-2.5 py-1 text-xs font-medium rounded-full ${
              app.properties.state === 'Ready'
                ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
                : 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
            }`}>
              {app.properties.state}
            </span>
            {app.properties.appVersion && (
              <span className="text-xs text-(--portal-standard-muted)">v{app.properties.appVersion}</span>
            )}
          </div>

          {/* Description */}
          {app.properties.description && (
            <div>
              <h3 className="text-sm font-medium text-(--portal-standard-text) mb-1">Description</h3>
              <p className="text-sm text-(--portal-standard-muted)">{app.properties.description}</p>
            </div>
          )}

          {/* Details grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <p className="text-xs text-(--portal-standard-muted) uppercase tracking-wide mb-0.5">Owner</p>
              <p className="text-sm text-(--portal-standard-text)">
                {app.properties.owner?.displayName || app.properties.owner?.id || app.properties.createdBy || 'Unknown'}
              </p>
              {app.properties.owner?.email && (
                <p className="text-xs text-(--portal-standard-muted)">{app.properties.owner.email}</p>
              )}
            </div>
            <div>
              <p className="text-xs text-(--portal-standard-muted) uppercase tracking-wide mb-0.5">Created</p>
              <p className="text-sm text-(--portal-standard-text)">
                {formatCalendarDate(app.properties.createdTime || app.properties.createdAt, '—')}
              </p>
            </div>
            <div>
              <p className="text-xs text-(--portal-standard-muted) uppercase tracking-wide mb-0.5">Last Modified</p>
              <p className="text-sm text-(--portal-standard-text)">
                {formatCalendarDate(app.properties.lastModifiedTime || app.properties.lastModifiedAt, '—')}
              </p>
              {(app.properties.lastModifiedByUser || app.properties.lastModifiedBy) && (
                <p className="text-xs text-(--portal-standard-muted)">
                  by {app.properties.lastModifiedByUser?.displayName
                    || app.properties.lastModifiedByUser?.id
                    || app.properties.lastModifiedBy}
                </p>
              )}
            </div>
            {(app.properties.sharedUsersCount !== undefined || app.properties.sharedGroupsCount !== undefined) && (
              <div>
                <p className="text-xs text-(--portal-standard-muted) uppercase tracking-wide mb-0.5">Shared With</p>
                <p className="text-sm text-(--portal-standard-text)">
                  {app.properties.sharedUsersCount ?? 0} users, {app.properties.sharedGroupsCount ?? 0} groups
                </p>
              </div>
            )}
          </div>

          {/* Connectors */}
          <div>
            <h3 className="text-sm font-medium text-(--portal-standard-text) mb-3 flex items-center gap-1.5">
              <PuzzlePieceIcon className="w-4 h-4" />
              Connectors ({connectors.length})
            </h3>
            {connectors.length === 0 ? (
              <p className="text-sm text-(--portal-standard-muted) italic">No connectors detected</p>
            ) : (
              <ul className="space-y-2">
                {connectors.map(([key, ref]) => {
                  // Prefer icon from the connectors API map (versioned CDN URL) over
                  // the static fallback embedded in ref (may be unversioned/broken URL)
                  const iconUri = connectorIconMap[key] || ref.iconUri
                  return (
                  <li
                    key={key}
                    className="flex items-center gap-3 px-3 py-2 rounded-lg bg-(--portal-standard-surface) border border-(--portal-standard-border)"
                  >
                    <ConnectorIcon iconUri={iconUri} name={key} />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-(--portal-standard-text) wrap-anywhere">
                        {connectorDisplayName(key, ref, connectorNameMap)}
                      </p>
                      {ref.id && (
                        <p className="text-xs text-(--portal-standard-muted) truncate">{ref.id}</p>
                      )}
                    </div>
                  </li>
                  )
                })}
              </ul>
            )}
          </div>

          {/* SharePoint site/list details — apps created via "Customize forms" on a SharePoint list */}
          {app.properties.embeddedApp && (app.properties.embeddedApp.siteUrl || app.properties.embeddedApp.listUrl) && (
            <div>
              <h3 className="text-sm font-medium text-(--portal-standard-text) mb-3 flex items-center gap-1.5">
                <LinkIcon className="w-4 h-4" />
                SharePoint list
              </h3>
              <dl className="space-y-2 text-sm">
                {app.properties.embeddedApp.siteUrl && (
                  <div>
                    <dt className="text-xs text-(--portal-standard-muted) uppercase tracking-wide mb-0.5">Site</dt>
                    <dd>
                      <a
                        href={app.properties.embeddedApp.siteUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-(--portal-standard-info-text) hover:underline break-all"
                      >
                        {app.properties.embeddedApp.siteUrl}
                      </a>
                    </dd>
                  </div>
                )}
                {app.properties.embeddedApp.listUrl && (
                  <div>
                    <dt className="text-xs text-(--portal-standard-muted) uppercase tracking-wide mb-0.5">List URL</dt>
                    <dd>
                      <a
                        href={app.properties.embeddedApp.listUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-(--portal-standard-info-text) hover:underline break-all"
                      >
                        {app.properties.embeddedApp.listUrl}
                      </a>
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          )}

          {/* App URI link */}
          {app.properties.appUri && (
            <div>
              <a
                href={app.properties.appUri}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-(--portal-standard-info-text) hover:underline"
              >
                <LinkIcon className="w-4 h-4" />
                Open app
              </a>
            </div>
          )}

          {/* ── Dataverse metadata ── */}
          {app._appKind === 'Canvas' && instanceUrl && (
            <div className="border-t border-(--portal-standard-border) pt-4">
              <h3 className="text-xs font-semibold text-(--portal-standard-muted) uppercase tracking-wider mb-3">
                App Metadata
                {dvLoading && <span className="ml-2 font-normal normal-case text-(--portal-standard-muted) animate-pulse">Loading…</span>}
              </h3>

              {dvMeta && (
                <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">

                  {/* Publication status */}
                  <div>
                    <dt className="text-xs text-(--portal-standard-muted) mb-0.5">Status</dt>
                    <dd>
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                        dvMeta.status === 1
                          ? 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
                          : 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
                      }`}>
                        {dvStatusLabel(dvMeta.status)}
                      </span>
                    </dd>
                  </div>

                  {/* Solution type */}
                  {dvMeta.ismanaged !== undefined && dvMeta.ismanaged !== null && (
                    <div>
                      <dt className="text-xs text-(--portal-standard-muted) mb-0.5">Solution</dt>
                      <dd>
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                          dvMeta.ismanaged
                            ? 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
                            : 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
                        }`}>
                          {dvMeta.ismanaged ? 'Managed' : 'Unmanaged'}
                        </span>
                      </dd>
                    </div>
                  )}

                  {/* Bypass consent — security-relevant */}
                  {dvMeta.bypassconsent !== undefined && dvMeta.bypassconsent !== null && (
                    <div>
                      <dt className="text-xs text-(--portal-standard-muted) mb-0.5">Bypass consent</dt>
                      <dd>
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                          dvMeta.bypassconsent
                            ? 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
                            : 'bg-(--portal-standard-surface) text-(--portal-standard-muted)'
                        }`}>
                          {dvMeta.bypassconsent ? 'Yes — consent skipped' : 'No'}
                        </span>
                      </dd>
                    </div>
                  )}

                  {/* Uses Dataverse */}
                  {dvMeta.iscdsupgraded !== undefined && dvMeta.iscdsupgraded !== null && (
                    <div>
                      <dt className="text-xs text-(--portal-standard-muted) mb-0.5">Uses Dataverse</dt>
                      <dd className="text-(--portal-standard-text) text-xs">
                        {dvMeta.iscdsupgraded ? 'Yes' : 'No'}
                      </dd>
                    </div>
                  )}

                  {/* Publisher */}
                  {dvMeta.publisher && (
                    <div>
                      <dt className="text-xs text-(--portal-standard-muted) mb-0.5">Publisher</dt>
                      <dd className="text-(--portal-standard-text) text-xs truncate">{dvMeta.publisher}</dd>
                    </div>
                  )}

                  {/* Published version */}
                  {dvMeta.publishedappversion && (
                    <div>
                      <dt className="text-xs text-(--portal-standard-muted) mb-0.5">Published version</dt>
                      <dd className="text-(--portal-standard-text) text-xs font-mono">{dvMeta.publishedappversion}</dd>
                    </div>
                  )}

                  {/* Studio version used to create */}
                  {dvMeta.createdbyclientversion && (
                    <div>
                      <dt className="text-xs text-(--portal-standard-muted) mb-0.5">Created with Studio</dt>
                      <dd className="text-(--portal-standard-text) text-xs font-mono">{dvMeta.createdbyclientversion}</dd>
                    </div>
                  )}

                  {/* Minimum runtime version */}
                  {dvMeta.minappversion && (
                    <div>
                      <dt className="text-xs text-(--portal-standard-muted) mb-0.5">Min runtime version</dt>
                      <dd className="text-(--portal-standard-text) text-xs font-mono">{dvMeta.minappversion}</dd>
                    </div>
                  )}

                  {/* Featured / Hero flags */}
                  {(dvMeta.isfeaturedapp || dvMeta.isheroapp) && (
                    <div className="col-span-2 flex gap-2">
                      {dvMeta.isfeaturedapp && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-portal-accent-violet-bg text-portal-accent-violet-fg">
                          ⭐ Featured
                        </span>
                      )}
                      {dvMeta.isheroapp && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-portal-accent-violet-bg text-portal-accent-violet-fg">
                          🦸 Hero App
                        </span>
                      )}
                    </div>
                  )}

                  {/* Web launch URI from Dataverse (if different from app URI above) */}
                  {dvMeta.appopenuriwebsite && dvMeta.appopenuriwebsite !== app.properties.appUri && (
                    <div className="col-span-2">
                      <dt className="text-xs text-(--portal-standard-muted) mb-0.5">Launch URL</dt>
                      <dd>
                        <a
                          href={dvMeta.appopenuriwebsite}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs text-(--portal-standard-info-text) hover:underline truncate block"
                        >
                          {dvMeta.appopenuriwebsite}
                        </a>
                      </dd>
                    </div>
                  )}

                </dl>
              )}

              {!dvMeta && !dvLoading && (
                <p className="text-xs text-(--portal-standard-muted) italic">
                  Dataverse metadata not available for this app.
                </p>
              )}
            </div>
          )}

        </div>{/* end scrollable body */}

        {/* Footer */}
        <div className="border-t border-(--portal-standard-border) px-6 py-4 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-(--portal-standard-text) bg-(--portal-standard-surface) hover:bg-(--portal-standard-border)/30 rounded-lg transition-colors"
          >
            Close
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
