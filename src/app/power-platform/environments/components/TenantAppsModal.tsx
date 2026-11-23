'use client'

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import DateTime from '@/app/components/DateTime'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

interface AppProperties {
  displayName?: string
  uniqueName?: string
  name?: string
  applicationVersion?: string
  version?: string
  publisherName?: string
  publisher?: string
  applicationType?: string
  state?: string
  status?: string
  createdTime?: string
  lastModifiedTime?: string
  modifiedTime?: string
}

interface TenantApp {
  name?: string
  id?: string
  displayName?: string
  uniqueName?: string
  type?: string
  properties?: AppProperties
}

interface TenantAppsModalProps {
  isOpen: boolean
  onClose: () => void
  apps?: TenantApp[]
  title?: string
  loading?: boolean
  error?: string | null
}

const appDisplayName = (app: TenantApp) => app.properties?.displayName || app.displayName || '-'
const appUniqueName = (app: TenantApp) =>
  app.properties?.uniqueName || app.uniqueName || app.properties?.name || app.name || '-'
const appVersion = (app: TenantApp) => app.properties?.applicationVersion || app.properties?.version || '-'
const appPublisher = (app: TenantApp) => app.properties?.publisherName || app.properties?.publisher || '-'
const appType = (app: TenantApp) => app.properties?.applicationType || app.type || '-'
const appStatus = (app: TenantApp) => app.properties?.state || app.properties?.status || '-'
const appCreated = (app: TenantApp) => app.properties?.createdTime
const appModified = (app: TenantApp) => app.properties?.lastModifiedTime || app.properties?.modifiedTime

function textColumn(key: string, header: string, value: (app: TenantApp) => string, className?: string): DataTableColumn<TenantApp> {
  return { key, header, sortable: true, sortValue: value, exportValue: value, className, cell: value }
}

function dateColumn(key: string, header: string, value: (app: TenantApp) => string | undefined): DataTableColumn<TenantApp> {
  return {
    key,
    header,
    sortable: true,
    sortValue: (app) => {
      const time = value(app)
      return time ? new Date(time) : null
    },
    exportValue: (app) => value(app) ?? '',
    className: 'whitespace-nowrap text-xs',
    cell: (app) => <DateTime value={value(app)} fallback="-" />,
  }
}

const APP_COLUMNS: DataTableColumn<TenantApp>[] = [
  { ...textColumn('displayName', 'Display name', appDisplayName), rowHeader: true, disableHiding: true },
  textColumn('uniqueName', 'Unique name', appUniqueName, 'font-mono text-xs'),
  textColumn('version', 'Version', appVersion, 'text-xs'),
  textColumn('publisher', 'Publisher', appPublisher, 'text-xs'),
  textColumn('applicationType', 'Application type', appType, 'text-xs'),
  textColumn('status', 'Status', appStatus, 'text-xs'),
  dateColumn('created', 'Created', appCreated),
  dateColumn('modified', 'Modified', appModified),
]

/**
 * Tenant Apps Modal Component
 * Displays environment-level application packages with their metadata
 */
export default function TenantAppsModal({ 
  isOpen, 
  onClose, 
  apps = [], 
  title = 'Environment Apps', 
  loading = false, 
  error = null 
}: TenantAppsModalProps) {
  if (!isOpen) return null

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        unstyled
        showClose={false}
        aria-describedby={undefined}
        className="w-full max-w-6xl md:max-w-7xl h-[85vh] flex flex-col rounded-lg bg-(--portal-standard-panel) shadow-xl"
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
        <div className="p-4 flex-1 overflow-y-auto">
          <DataTable<TenantApp>
            caption="Environment apps"
            columns={APP_COLUMNS}
            rows={apps}
            getRowKey={(app, index) => app.name || app.id || String(index)}
            state={loading ? 'loading' : error ? 'error' : undefined}
            errorMessage={
              <span className="block text-left">
                <span className="block font-medium">Error loading environment apps</span>
                <span className="block">{error}</span>
                <span className="block text-xs opacity-80">
                  Tip: Ensure you have permission to view application packages in this environment.
                </span>
              </span>
            }
            emptyMessage="No environment apps found."
            filteredEmptyMessage="No environment apps match your search."
            search={{
              label: 'Search environment apps',
              labelVisuallyHidden: true,
              placeholder: 'Search by name, publisher, or status…',
              searchValue: (app) =>
                [appDisplayName(app), appUniqueName(app), appPublisher(app), appStatus(app)].join(' '),
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  )
}
