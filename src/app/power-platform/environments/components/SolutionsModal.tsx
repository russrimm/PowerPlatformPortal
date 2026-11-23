'use client'

import { useState, type ReactNode } from 'react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { ColumnsButton } from '@/components/ui/columns-button'
import { formatAbsoluteDateTime, formatCalendarDate } from '@/lib/time'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import SolutionHistoryModal from './SolutionHistoryModal'
import SolutionALMModal from './SolutionALMModal'
import SolutionActionButtons from './SolutionActionButtons'
import { buildNativePortalLink } from '@/lib/nativePortalLinks'
import { Callout } from '../../readiness/components/Severity'

interface Solution {
  solutionid?: string
  solutionidunique?: string
  uniquename: string
  friendlyname?: string
  description?: string
  version?: string
  ismanaged?: boolean
  isapimanaged?: boolean
  createdon?: string
  modifiedon?: string
  installedon?: string
  createdby?: { fullname?: string }
  modifiedby?: { fullname?: string }
  publisherid?: { friendlyname?: string; uniquename?: string; customizationprefix?: string }
  _parentsolutionid_value?: string
  enabledforsourcecontrolintegration?: boolean
  sourcecontrolsyncstatus?: number | string
  [key: string]: any
}

interface ExportState {
  progress?: number
}

type PowerPlatformEnvironment = {
  name?: string
  properties?: {
    displayName?: string
    linkedEnvironmentMetadata?: {
      instanceUrl?: string
    }
  }
}

interface SolutionsModalProps {
  open: boolean
  items: Solution[]
  title: string
  instanceUrl: string | null
  environmentId?: string | null
  environments: PowerPlatformEnvironment[]
  searchTerm?: string
  showColPicker?: boolean
  visibleCols?: Record<string, boolean>
  /** True when the environment rejected the extended columns, so publisher and description are unavailable. */
  metadataLimited?: boolean
  exportingStates: Record<string, ExportState>
  analyzingStates: Record<string, any>
  exportMenuOpen: Record<string, boolean>
  onClose: () => void
  onUpdateModal: (updates: Partial<SolutionsModalProps>) => void
  onDeploySolution: (solution: Solution, targetEnvironmentOrgUrl: string, sourceAppAction: SourceAppAction) => void
  onAnalyzeSolution: (solution: Solution, managed: boolean) => void
  onToggleExportMenu: (uniquename: string) => void
  onCloseExportMenu: (uniquename: string) => void
  onManageEnvironmentVariables: () => void
}

type SourceAppAction = 'keep' | 'quarantine' | 'delete'

export default function SolutionsModal({
  open,
  items,
  title,
  instanceUrl,
  environmentId,
  environments,
  searchTerm = '',
  showColPicker = false,
  visibleCols = {},
  metadataLimited = false,
  exportingStates,
  analyzingStates,
  exportMenuOpen,
  onClose,
  onUpdateModal,
  onDeploySolution,
  onAnalyzeSolution,
  onToggleExportMenu,
  onCloseExportMenu,
  onManageEnvironmentVariables,
}: SolutionsModalProps) {
  const [historyModal, setHistoryModal] = useState<{
    open: boolean
    solutionName: string
    solutionId: string
  }>({ open: false, solutionName: '', solutionId: '' })

  const [almModal, setAlmModal] = useState<{
    open: boolean
    solution: Solution | null
  }>({ open: false, solution: null })

  const [deleteConfirm, setDeleteConfirm] = useState<{
    open: boolean
    solution: Solution | null
    deleting: boolean
    error: string | null
  }>({ open: false, solution: null, deleting: false, error: null })

  const [managedFilter, setManagedFilter] = useState<'all' | 'yes' | 'no'>('all')
  const [refreshError, setRefreshError] = useState<string | null>(null)

  async function handleDeleteSolution() {
    const s = deleteConfirm.solution
    if (!s || !instanceUrl) return
    const solutionId = s.solutionid || s.solutionidunique
    if (!solutionId) return

    setDeleteConfirm(prev => ({ ...prev, deleting: true, error: null }))
    try {
      const res = await fetch('/api/power-platform/dataverse/solutions/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instanceUrl,
          solutionId,
          solutionName: s.friendlyname || s.uniquename,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setDeleteConfirm(prev => ({ ...prev, deleting: false, error: data.error || 'Delete failed' }))
        return
      }
      // Remove from local list
      onUpdateModal({ items: items.filter(item => (item.solutionid || item.solutionidunique) !== solutionId) })
      setDeleteConfirm({ open: false, solution: null, deleting: false, error: null })
    } catch (e) {
      setDeleteConfirm(prev => ({ ...prev, deleting: false, error: e instanceof Error ? e.message : 'Delete failed' }))
    }
  }

  /** Re-read the list after an ALM change; the server drops its cached copy on `refresh`. */
  async function refreshItems() {
    if (!instanceUrl) return
    try {
      const res = await fetch(`/api/power-platform/dataverse/solutions?instanceUrl=${encodeURIComponent(instanceUrl)}&refresh=true`)
      const json = await res.json().catch(() => null)
      if (!res.ok || !Array.isArray(json?.value)) {
        setRefreshError('The list could not be refreshed. The rows below may be out of date.')
        return
      }
      setRefreshError(null)
      const sorted = [...json.value].sort((a: Solution, b: Solution) => (a?.friendlyname || '').localeCompare(b?.friendlyname || ''))
      onUpdateModal({ items: sorted, metadataLimited: Boolean(json.metadataLimited) })
    } catch {
      setRefreshError('The list could not be refreshed. The rows below may be out of date.')
    }
  }

  if (!open) return null

  const allCols = [
    { key: 'friendlyname', label: 'Display Name' },
    { key: 'publisher', label: 'Publisher' },
    { key: 'kind', label: 'Kind' },
    { key: 'description', label: 'Description' },
    { key: 'version', label: 'Version' },
    { key: 'ismanaged', label: 'Managed' },
    { key: 'createdon', label: 'Created' },
    { key: 'modifiedon', label: 'Modified' },
    { key: 'installedon', label: 'Installed' },
    { key: 'createdby', label: 'Created By' },
    { key: 'modifiedby', label: 'Modified By' },
    { key: 'enabledforsourcecontrolintegration', label: 'Source Control' },
    { key: 'sourcecontrolsyncstatus', label: 'Sync Status' },
  ]

  // Filter solutions by search term and managed status
  const filteredSolutions = items.filter(s => {
    if (searchTerm) {
      const searchLower = searchTerm.toLowerCase()
      const haystack = [s.friendlyname, s.uniquename, s.publisherid?.friendlyname, s.publisherid?.uniquename, s.description]
        .map(value => (value || '').toLowerCase())
      if (!haystack.some(value => value.includes(searchLower))) return false
    }
    if (managedFilter !== 'all') {
      const isManaged = typeof s.ismanaged === 'boolean'
        ? s.ismanaged
        : (s['ismanaged@OData.Community.Display.V1.FormattedValue'] || '').toLowerCase() === 'yes'
      if (managedFilter === 'yes' && !isManaged) return false
      if (managedFilter === 'no' && isManaged) return false
    }
    return true
  })

  const cols: Array<{ key: string; label: string; widthClass?: string; render: (s: Solution) => ReactNode }> = [
    { key: 'friendlyname', label: 'Display Name', render: (s: Solution) => {
      const name = s.friendlyname || s.uniquename || '-'
      const solutionId = s.solutionid || s.solutionidunique
      if (solutionId && instanceUrl) {
        const browseParams = new URLSearchParams({ instanceUrl, solutionName: name })
        if (environmentId) browseParams.set('environmentId', environmentId)
        const browseHref = `/power-platform/solutions/${solutionId}/components?${browseParams.toString()}`
        const makerHref = environmentId
          ? buildNativePortalLink('powerApps.solution', { environmentId, solutionId }).href
          : null
        return (
          <span className="inline-flex items-center gap-2">
            <a
              href={browseHref}
              className="text-(--portal-standard-info-text) hover:underline"
              title={`Browse components in ${name}`}
            >
              {name}
            </a>
            {makerHref && (
              <a
                href={makerHref}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[10px] text-(--portal-standard-muted) hover:text-(--portal-standard-info-text)"
                title={`Open ${name} in Power Apps`}
              >
                maker ↗
              </a>
            )}
            {environmentId && <a
              href={`/power-platform/readiness?${new URLSearchParams({ sourceEnvironmentId: environmentId, solutionId })}`}
              className="portal-btn portal-btn-secondary min-h-11 text-xs"
              aria-label={`Review deployment readiness for ${name}`}
            >Readiness</a>}
          </span>
        )
      }
      return <>{name}</>
    }},
    { key: 'version', label: 'Version', widthClass: 'w-24', render: (s: Solution) => s.version || '-' },
    { key: 'publisher', label: 'Publisher', widthClass: 'w-40', render: (s: Solution) => {
      if (metadataLimited) return 'Unavailable'
      const p = s.publisherid
      if (!p) return '-'
      return `${p.friendlyname || p.uniquename || '-'}${p.customizationprefix ? ` (${p.customizationprefix})` : ''}`
    } },
    { key: 'kind', label: 'Kind', widthClass: 'w-28', render: (s: Solution) => {
      if (metadataLimited) return 'Unavailable'
      return s._parentsolutionid_value ? 'Patch' : 'Solution'
    } },
    { key: 'description', label: 'Description', widthClass: 'w-64', render: (s: Solution) => {
      if (metadataLimited) return 'Unavailable'
      return s.description || '-'
    } },
    { key: 'ismanaged', label: 'Managed', widthClass: 'w-28', render: (s: Solution) => (typeof s.ismanaged === 'boolean' ? (s.ismanaged ? 'Yes' : 'No') : (s['ismanaged@OData.Community.Display.V1.FormattedValue'] || '-')) },
    { key: 'createdon', label: 'Created', widthClass: 'w-40', render: (s: Solution) => (s.createdon ? formatAbsoluteDateTime(s.createdon) : (s['createdon@OData.Community.Display.V1.FormattedValue'] || '-')) },
    { key: 'modifiedon', label: 'Modified', widthClass: 'w-40', render: (s: Solution) => (s.modifiedon ? formatAbsoluteDateTime(s.modifiedon) : (s['modifiedon@OData.Community.Display.V1.FormattedValue'] || '-')) },
    { key: 'installedon', label: 'Installed', widthClass: 'w-28', render: (s: Solution) => (s.installedon ? formatCalendarDate(s.installedon) : (s['installedon@OData.Community.Display.V1.FormattedValue'] || '-')) },
    { key: 'createdby', label: 'Created By', widthClass: 'w-40', render: (s: Solution) => (s.createdby?.fullname || s['createdby@OData.Community.Display.V1.FormattedValue'] || '-') },
    { key: 'modifiedby', label: 'Modified By', widthClass: 'w-40', render: (s: Solution) => {
      if (metadataLimited) return 'Unavailable'
      return s.modifiedby?.fullname || '-'
    } },
    { key: 'enabledforsourcecontrolintegration', label: 'Source Control', widthClass: 'w-28', render: (s: Solution) => (typeof s.enabledforsourcecontrolintegration === 'boolean' ? (s.enabledforsourcecontrolintegration ? 'Yes' : 'No') : (s['enabledforsourcecontrolintegration@OData.Community.Display.V1.FormattedValue'] || '-')) },
    { key: 'sourcecontrolsyncstatus', label: 'Sync Status', widthClass: 'w-32', render: (s: Solution) => {
      const map: Record<number, string> = { 0: 'Not started', 1: 'Initial sync in progress', 2: 'Errors in initial sync', 3: 'Pending changes to be committed', 4: 'Committed' }
      const raw = s.sourcecontrolsyncstatus
      const key = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN
      if (!Number.isNaN(key) && map[key] !== undefined) return map[key]
      return s['sourcecontrolsyncstatus@OData.Community.Display.V1.FormattedValue'] || '-'
    } },
  ]

  const visCols = cols.filter(c => visibleCols[c.key])

  const tableColumns: DataTableColumn<Solution>[] = [
    ...visCols.map((c, index): DataTableColumn<Solution> => {
      const wrap = c.key === 'createdby' || c.key === 'friendlyname'
      return {
        key: c.key,
        header: c.label,
        rowHeader: index === 0,
        className: `${wrap ? 'wrap-anywhere' : 'whitespace-nowrap'} ${c.widthClass || ''}`.trim(),
        exportValue: c.key === 'friendlyname' ? (s) => s.friendlyname || s.uniquename || '' : undefined,
        cell: c.render,
      }
    }),
    {
      key: 'actions',
      header: 'Actions',
      exportable: false,
      className: 'whitespace-nowrap w-96',
      cell: (s) => {
        const unmanagedState = exportingStates[`${s.uniquename}_unmanaged`]
        const managedState = exportingStates[`${s.uniquename}_managed`]
        const unmanagedAnalysisState = analyzingStates[`${s.uniquename}_unmanaged_analysis`]
        const isExporting = !!unmanagedState || !!managedState
        const exportProgress = unmanagedState?.progress ?? managedState?.progress ?? 0
        return (
          <SolutionActionButtons
            solutionKey={s.uniquename}
            isExporting={isExporting}
            exportProgress={exportProgress}
            exportMenuOpen={!!exportMenuOpen[s.uniquename]}
            isAnalyzing={!!unmanagedAnalysisState}
            targetEnvironments={targetEnvironments}
            onToggleExportMenu={() => {
              if (isExporting) return
              onToggleExportMenu(s.uniquename)
            }}
            onCloseExportMenu={() => onCloseExportMenu(s.uniquename)}
            onDeploy={(target, sourceAppAction) => onDeploySolution(s, target, sourceAppAction)}
            onHistory={() => setHistoryModal({
              open: true,
              solutionName: s.friendlyname || s.uniquename,
              solutionId: s.solutionid || s.solutionidunique || ''
            })}
            onAnalyze={() => onAnalyzeSolution(s, false)}
            onAlm={() => setAlmModal({ open: true, solution: s })}
            onDelete={() => setDeleteConfirm({ open: true, solution: s, deleting: false, error: null })}
          />
        )
      },
    },
  ]

  const targetEnvironments = (environments || [])
    .map((env) => {
      const orgUrl = env?.properties?.linkedEnvironmentMetadata?.instanceUrl
      const displayName = env?.properties?.displayName || env?.name || orgUrl || 'Environment'
      return { orgUrl, displayName }
    })
    .filter((e): e is { orgUrl: string; displayName: string } => !!e.orgUrl && e.orgUrl !== instanceUrl)

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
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
          {items.length === 0 ? (
            <div className="text-sm text-(--portal-standard-muted)">No solutions found.</div>
          ) : (
            <div className="space-y-3">
              {metadataLimited && (
                <Callout severity="warning" role="status" prefix="Some columns are unavailable.">
                  This environment did not accept the extended solution columns, so publisher, kind, description and modified-by are unavailable.
                </Callout>
              )}
              {refreshError && (
                <Callout severity="critical" role="alert" prefix="Refresh failed.">{refreshError}</Callout>
              )}
              <div className="relative">
                <ColumnsButton
                  aria-expanded={Boolean(showColPicker)}
                  onClick={() => onUpdateModal({ showColPicker: !showColPicker })}
                />
                {showColPicker ? (
                  <div className="absolute z-50 mt-2 right-0 w-72 max-w-[80vw] bg-(--portal-standard-panel) border border-(--portal-standard-border) rounded shadow-lg p-3">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-medium text-(--portal-standard-text)">Columns</span>
                      <button
                        type="button"
                        className="text-xs text-(--portal-standard-muted) hover:text-(--portal-standard-text)"
                        aria-label="Close column picker"
                        onClick={() => onUpdateModal({ showColPicker: false })}
                      >✕</button>
                    </div>
                    <div className="grid grid-cols-1 gap-1 max-h-56 overflow-y-auto pr-1">
                      {allCols.map(c => (
                        <label key={c.key} className="inline-flex items-center gap-2 text-xs text-(--portal-standard-text)">
                          <input
                            type="checkbox"
                            className="rounded border-(--portal-standard-border)"
                            checked={!!visibleCols[c.key]}
                            onChange={(e) => onUpdateModal({ visibleCols: { ...visibleCols, [c.key]: e.target.checked } })}
                          />
                          {c.label}
                        </label>
                      ))}
                    </div>
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        className="px-2 py-1 rounded border text-xs"
                        onClick={() => onUpdateModal({ visibleCols: { friendlyname: true, uniquename: true, publisher: true, kind: true, description: true, version: true, ismanaged: true, createdon: true, modifiedon: true, installedon: true, createdby: true, modifiedby: true, enabledforsourcecontrolintegration: true, sourcecontrolsyncstatus: true } })}
                      >Select all</button>
                      <button
                        type="button"
                        className="px-2 py-1 rounded border text-xs"
                        onClick={() => onUpdateModal({ visibleCols: {} })}
                      >Clear</button>
                    </div>
                  </div>
                ) : null}
              </div>

              <DataTable<Solution>
                caption="Solutions"
                columns={tableColumns}
                rows={filteredSolutions}
                loadedCount={items.length}
                getRowKey={(s, i) => String(s.solutionid || s.solutionidunique || i)}
                search={{
                  value: searchTerm,
                  onChange: (value) => onUpdateModal({ searchTerm: value }),
                  label: 'Search solutions',
                  labelVisuallyHidden: true,
                  placeholder: 'Search by name, publisher or description...',
                }}
                exportFileName="solutions"
                emptyMessage="No solutions match the current search or filters."
                actions={(
                  <>
                    <div role="group" aria-label="Filter by managed status" className="flex items-center gap-0.5">
                      <span className="mr-1 text-xs text-(--portal-standard-muted)">Managed</span>
                      {(['all', 'yes', 'no'] as const).map(opt => (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => setManagedFilter(opt)}
                          aria-pressed={managedFilter === opt}
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-normal normal-case tracking-normal transition-colors ${
                            managedFilter === opt
                              ? 'bg-(--portal-standard-action) border-(--portal-standard-info-text) text-white'
                              : 'border-(--portal-standard-border) text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30'
                          }`}
                        >
                          {opt === 'all' ? 'All' : opt === 'yes' ? 'Yes' : 'No'}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={onManageEnvironmentVariables}
                      className="px-3 py-2 text-xs rounded border border-portal-accent-indigo-border text-portal-accent-indigo-fg hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                      title="View and update environment variable values"
                    >
                      Manage Environment Variables
                    </button>
                    <button
                      type="button"
                      onClick={() => setAlmModal({ open: true, solution: null })}
                      className="px-3 py-2 text-xs rounded border border-(--portal-standard-success-text) text-(--portal-standard-success-text) hover:bg-(--portal-standard-success-bg) transition-colors"
                      title="Import solutions, publish all, and other lifecycle operations"
                    >
                      Solution ALM
                    </button>
                  </>
                )}
              />
            </div>
          )}
        </div>

      {/* Solution History Modal */}
      <SolutionHistoryModal
        open={historyModal.open}
        solutionName={historyModal.solutionName}
        solutionId={historyModal.solutionId}
        instanceUrl={instanceUrl || ''}
        onClose={() => setHistoryModal({ open: false, solutionName: '', solutionId: '' })}
      />

      {/* Solution ALM Modal */}
      <SolutionALMModal
        open={almModal.open}
        instanceUrl={instanceUrl || ''}
        solution={almModal.solution}
        onClose={() => setAlmModal({ open: false, solution: null })}
        onRefresh={() => void refreshItems()}
      />

      {/* Delete Confirmation Dialog */}
      <AlertDialog
        open={deleteConfirm.open && !!deleteConfirm.solution}
        onOpenChange={(next) => {
          if (!next && !deleteConfirm.deleting) {
            setDeleteConfirm({ open: false, solution: null, deleting: false, error: null })
          }
        }}
      >
        {deleteConfirm.solution && (
          <AlertDialogContent>
            <AlertDialogHeader>
            <div className="flex items-start gap-3">
              <div className="flex-shrink-0 rounded-full bg-(--portal-standard-danger-bg) p-2">
                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-5 h-5 text-(--portal-standard-danger-text)">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                </svg>
              </div>
              <div className="min-w-0">
                <AlertDialogTitle className="text-base font-semibold text-(--portal-standard-text)">
                  Delete Solution
                </AlertDialogTitle>
                <AlertDialogDescription className="mt-1 text-sm text-(--portal-standard-muted)">
                  Permanently delete{' '}
                  <span className="font-semibold text-(--portal-standard-text)">
                    {deleteConfirm.solution.friendlyname || deleteConfirm.solution.uniquename}
                  </span>
                  {' '}from this environment? This action cannot be undone.
                </AlertDialogDescription>
              </div>
            </div>
            </AlertDialogHeader>

            {deleteConfirm.error && (
              <div className="mb-4 rounded-md bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 px-3 py-2 text-sm text-(--portal-standard-danger-text)">
                {deleteConfirm.error}
              </div>
            )}

            <AlertDialogFooter>
              <AlertDialogCancel
                onClick={(event) => {
                  if (deleteConfirm.deleting) {
                    event.preventDefault()
                    return
                  }
                  setDeleteConfirm({ open: false, solution: null, deleting: false, error: null })
                }}
                disabled={deleteConfirm.deleting}
              >
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={(event) => {
                  event.preventDefault()
                  void handleDeleteSolution()
                }}
                disabled={deleteConfirm.deleting}
                className="portal-btn portal-btn-danger disabled:opacity-50 transition-colors flex items-center gap-2"
              >
                {deleteConfirm.deleting ? (
                  <>
                    <svg className="animate-spin h-4 w-4" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                    </svg>
                    Deleting…
                  </>
                ) : 'Delete Solution'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}
