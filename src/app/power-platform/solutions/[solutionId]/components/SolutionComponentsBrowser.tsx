'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RectangleStackIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { buildNativePortalLink } from '@/lib/nativePortalLinks'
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
import SolutionActionButtons, { type SolutionTargetEnvironment, type SourceAppAction } from '../../../environments/components/SolutionActionButtons'
import SolutionHistoryModal from '../../../environments/components/SolutionHistoryModal'
import SolutionALMModal from '../../../environments/components/SolutionALMModal'
import AnalysisModal from '../../../environments/modals/AnalysisModal'
import type { AnalysisModalState } from '../../../environments/hooks/useModalStates'
import * as handlers from '../../../environments/services/handlers'
import { formatAbsoluteDateTime } from '@/lib/time'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import {
  summarizeDeploymentReadiness,
  type ComponentItem,
  type SolutionComponents,
  type SolutionDetails,
} from '@/lib/power-platform/solution-metadata'
import { Callout, SeverityBadge } from '../../../readiness/components/Severity'
import SolutionOverview from './SolutionOverview'

type ApiResponse = SolutionComponents

interface Props {
  solutionId: string
  instanceUrl: string
  environmentId: string | null
  solutionName: string | null
}

type ManagedFilter = 'all' | 'managed' | 'unmanaged'

function formatDate(value?: string) {
  if (!value) return null
  return formatAbsoluteDateTime(value, '')
}

function makerLinkForType(
  environmentId: string | null,
  componentType: number,
  item: ComponentItem,
): string | null {
  if (!environmentId) return null
  switch (componentType) {
    case 1: // Table
      return buildNativePortalLink('powerApps.table', { environmentId, tableId: item.id }).href
    case 300: // Canvas app
      return buildNativePortalLink('powerApps.environmentApps', { environmentId }).href
    case 80: // Model-driven app
      return buildNativePortalLink('powerApps.environmentApps', { environmentId }).href
    case 29: // Workflow / cloud flow
      return buildNativePortalLink('powerApps.environmentFlows', { environmentId }).href
    case 371: // Connection reference
      return buildNativePortalLink('powerApps.environmentConnections', { environmentId }).href
    case 10112: // Bot / agent
      return buildNativePortalLink('copilotStudio.agent', { environmentId, botId: item.id }).href
    case 380: // Environment variable
      return buildNativePortalLink('powerApps.environmentSolutions', { environmentId }).href
    default:
      return null
  }
}

function buildComponentColumns(environmentId: string | null, componentType: number): DataTableColumn<ComponentItem>[] {
  return [
    {
      key: 'name',
      header: 'Name',
      rowHeader: true,
      className: 'align-top font-normal',
      cell: (item) => (
        <div className="font-medium text-(--portal-standard-text) break-words">{item.displayName || item.id}</div>
      ),
      exportValue: (item) => item.displayName || item.id,
    },
    {
      key: 'details',
      header: 'Details',
      className: 'align-top text-xs text-(--portal-standard-muted) break-words',
      cell: (item) => (
        <>
          {item.secondary || ''}
          {item.state && (
            <span className="ml-1 inline-block text-[10px] px-1.5 py-0.5 rounded bg-(--portal-standard-surface) text-(--portal-standard-muted)">
              {item.state}
            </span>
          )}
          {item.readiness && (
            <div className="mt-1">
              <SeverityBadge
                severity={item.readiness.status === 'ready' ? 'ok' : item.readiness.status === 'needs-attention' ? 'warning' : 'unknown'}
                label={item.readiness.reason ?? (item.readiness.status === 'ready' ? 'Ready' : 'Needs attention')}
              />
            </div>
          )}
        </>
      ),
    },
    {
      key: 'managed',
      header: 'Managed',
      width: '6rem',
      className: 'align-top text-xs',
      cell: (item) => (typeof item.managed === 'boolean' ? (item.managed ? 'Yes' : 'No') : '–'),
    },
    {
      key: 'modifiedOn',
      header: 'Modified',
      width: '11rem',
      className: 'align-top text-xs text-(--portal-standard-muted)',
      cell: (item) => formatDate(item.modifiedOn) || '–',
    },
    {
      key: 'actions',
      header: 'Actions',
      width: '8rem',
      numeric: true,
      className: 'align-top',
      exportable: false,
      cell: (item) => {
        const maker = makerLinkForType(environmentId, componentType, item)
        return maker ? (
          <a
            href={maker}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${item.displayName || item.id} in the maker portal (opens in a new tab)`}
            className="text-xs text-(--portal-standard-info-text) hover:underline"
          >
            Open ↗
          </a>
        ) : (
          <span className="text-xs text-(--portal-standard-muted)" title={item.id}>
            {item.id.slice(0, 8)}…
          </span>
        )
      },
    },
  ]
}

export default function SolutionComponentsBrowser({
  solutionId,
  instanceUrl,
  environmentId,
  solutionName,
}: Props) {
  const router = useRouter()
  const [data, setData] = useState<ApiResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [details, setDetails] = useState<SolutionDetails | null>(null)
  const [detailsError, setDetailsError] = useState<string | null>(null)
  const [dependenciesLoading, setDependenciesLoading] = useState(false)
  const [refreshStatus, setRefreshStatus] = useState('')
  const nextRequestRef = useRef(0)
  const activeRequestRef = useRef(0)
  const [search, setSearch] = useState('')
  const [managedFilter, setManagedFilter] = useState<ManagedFilter>('all')
  const [showEmpty, setShowEmpty] = useState(false)
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({})

  // Solution-level lifecycle actions (mirrors the solutions list action column).
  const [targetEnvironments, setTargetEnvironments] = useState<SolutionTargetEnvironment[]>([])
  const [exportingStates, setExportingStates] = useState<Record<string, { progress?: number }>>({})
  const [analyzingStates, setAnalyzingStates] = useState<Record<string, unknown>>({})
  const [exportMenuOpen, setExportMenuOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [almOpen, setAlmOpen] = useState(false)
  const [analysisModal, setAnalysisModal] = useState<AnalysisModalState>({ open: false, analysis: '', metadata: null, loading: false, error: null })
  const [deleteConfirm, setDeleteConfirm] = useState<{ open: boolean; deleting: boolean; error: string | null }>({
    open: false,
    deleting: false,
    error: null,
  })

  const solutionApiBase = `/api/power-platform/dataverse/solutions/${encodeURIComponent(solutionId)}`

  // Components and metadata load independently so a failure in one never hides the other.
  // A refresh asks the server to bypass its cache; a newer request supersedes an older one.
  const loadAll = useCallback(async (refresh: boolean) => {
    const requestId = ++nextRequestRef.current
    activeRequestRef.current = requestId
    const isStale = () => activeRequestRef.current !== requestId
    const query = `?instanceUrl=${encodeURIComponent(instanceUrl)}${refresh ? '&refresh=true' : ''}`
    const read = async <T,>(path: string): Promise<T> => {
      const res = await fetch(`${solutionApiBase}/${path}${query}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`)
      return json as T
    }

    setLoading(true)
    setError(null)
    setDetailsError(null)
    if (refresh) setRefreshStatus('Refreshing solution…')

    const [components, metadata] = await Promise.allSettled([
      read<ApiResponse>('components'),
      read<SolutionDetails>('details'),
    ])
    if (isStale()) return

    if (components.status === 'fulfilled') {
      setData(components.value)
      // Collapse very long categories by default to keep the page scannable.
      const next: Record<number, boolean> = {}
      for (const cat of components.value.categories) {
        if (cat.count > 50) next[cat.componentType] = true
      }
      setCollapsed(next)
    } else {
      setError(components.reason instanceof Error ? components.reason.message : 'Failed to load components')
    }
    if (metadata.status === 'fulfilled') {
      setDetails(metadata.value)
    } else {
      setDetailsError(metadata.reason instanceof Error ? metadata.reason.message : 'Failed to load solution details')
    }
    setLoading(false)
    if (refresh) {
      setRefreshStatus(
        components.status === 'fulfilled' && metadata.status === 'fulfilled'
          ? 'Solution refreshed.'
          : 'Refresh finished with errors. Data that could not be refreshed is shown as last loaded.',
      )
    }
  }, [instanceUrl, solutionApiBase])

  useEffect(() => {
    void loadAll(false)
    return () => {
      // Responses that arrive after unmount or a change of solution are ignored.
      activeRequestRef.current = -1
    }
  }, [loadAll])

  const checkDependencies = useCallback(async () => {
    setDependenciesLoading(true)
    setDetailsError(null)
    try {
      const res = await fetch(`${solutionApiBase}/details?instanceUrl=${encodeURIComponent(instanceUrl)}&include=dependencies&refresh=true`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`)
      setDetails(json as SolutionDetails)
    } catch (err) {
      setDetailsError(err instanceof Error ? err.message : 'Failed to check dependencies')
    } finally {
      setDependenciesLoading(false)
    }
  }, [instanceUrl, solutionApiBase])

  // Deploy targets: every other Dataverse-backed environment in the tenant.
  useEffect(() => {
    let cancelled = false
    fetch('/api/power-platform/environments')
      .then(async (res) => {
        if (!res.ok) return null
        return res.json().catch(() => null)
      })
      .then((json) => {
        if (cancelled || !json) return
        const list = Array.isArray(json.value) ? json.value : []
        const targets = list
          .map((env: { name?: string; properties?: { displayName?: string; linkedEnvironmentMetadata?: { instanceUrl?: string } } }) => {
            const orgUrl = env?.properties?.linkedEnvironmentMetadata?.instanceUrl
            const displayName = env?.properties?.displayName || env?.name || orgUrl || 'Environment'
            return { orgUrl, displayName }
          })
          .filter((e: { orgUrl?: string }): e is SolutionTargetEnvironment => !!e.orgUrl && e.orgUrl !== instanceUrl)
        setTargetEnvironments(targets)
      })
      .catch(() => { /* deploy picker simply shows no targets */ })
    return () => {
      cancelled = true
    }
  }, [instanceUrl])

  const solution = data?.solution ?? null
  const uniquename = solution?.uniquename || ''
  const friendlyname = solution?.friendlyname || solutionName || uniquename
  const actionsReady = !!uniquename

  const isExporting = !!exportingStates[`${uniquename}_managed`] || !!exportingStates[`${uniquename}_unmanaged`]
  const exportProgress =
    exportingStates[`${uniquename}_managed`]?.progress ?? exportingStates[`${uniquename}_unmanaged`]?.progress ?? 0
  const isAnalyzing = !!analyzingStates[`${uniquename}_unmanaged_analysis`]

  const handleDeploy = useCallback(
    async (targetEnvironmentOrgUrl: string, sourceAppAction: SourceAppAction) => {
      if (!solution?.uniquename) return
      await handlers.handleExportSolution(
        {
          solutionid: solution.solutionid,
          solutionidunique: solution.solutionidunique,
          uniquename: solution.uniquename,
          friendlyname: solution.friendlyname || solution.uniquename,
        },
        true,
        instanceUrl,
        setExportingStates,
        targetEnvironmentOrgUrl,
        environmentId ?? undefined,
        sourceAppAction,
      )
    },
    [solution, instanceUrl, environmentId],
  )

  const handleAnalyze = useCallback(async () => {
    if (!solution?.uniquename) return
    await handlers.handleAnalyzeSolution(
      { uniquename: solution.uniquename, friendlyname: solution.friendlyname },
      false,
      instanceUrl,
      setAnalyzingStates,
      setAnalysisModal,
    )
  }, [solution, instanceUrl])

  const handleDelete = useCallback(async () => {
    const targetId = solution?.solutionid || solution?.solutionidunique || solutionId
    if (!targetId) return
    setDeleteConfirm((prev) => ({ ...prev, deleting: true, error: null }))
    try {
      const res = await fetch('/api/power-platform/dataverse/solutions/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instanceUrl, solutionId: targetId, solutionName: friendlyname }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setDeleteConfirm((prev) => ({ ...prev, deleting: false, error: json.error || 'Delete failed' }))
        return
      }
      setDeleteConfirm({ open: false, deleting: false, error: null })
      router.push('/power-platform/environments')
    } catch (e) {
      setDeleteConfirm((prev) => ({
        ...prev,
        deleting: false,
        error: e instanceof Error ? e.message : 'Delete failed',
      }))
    }
  }, [solution, solutionId, instanceUrl, friendlyname, router])

  const filtered = useMemo(() => {
    if (!data) return null
    const q = search.trim().toLowerCase()
    const result = data.categories.map((cat) => {
      let items = cat.items
      if (managedFilter !== 'all') {
        const wantManaged = managedFilter === 'managed'
        items = items.filter((i) => (typeof i.managed === 'boolean' ? i.managed : false) === wantManaged)
      }
      if (q) {
        items = items.filter((i) =>
          (i.displayName || '').toLowerCase().includes(q) ||
          (i.secondary || '').toLowerCase().includes(q) ||
          i.id.toLowerCase().includes(q),
        )
      }
      return { ...cat, filteredCount: items.length, filteredItems: items }
    })
    const totalShown = result.reduce((sum, c) => sum + c.filteredCount, 0)
    return { categories: result, totalShown }
  }, [data, search, managedFilter])

  const visibleCategories = useMemo(() => {
    if (!filtered) return []
    return filtered.categories.filter((cat) => showEmpty || cat.filteredCount > 0)
  }, [filtered, showEmpty])

  const hiddenEmptyCount = useMemo(() => {
    if (!filtered) return 0
    return filtered.categories.filter((c) => c.filteredCount === 0).length
  }, [filtered])

  const headerTitle = friendlyname || solutionName || 'Solution details'
  const solutionMakerLink = environmentId
    ? buildNativePortalLink('powerApps.solution', { environmentId, solutionId }).href
    : null
  const readiness = useMemo(() => (data ? summarizeDeploymentReadiness(data.categories) : null), [data])
  const refreshing = loading && data !== null

  return (
    <div className="portal-surface min-h-screen">
      <div className="max-w-7xl mx-auto px-4 py-6 space-y-6">
        <nav aria-label="Breadcrumb" className="text-xs text-(--portal-standard-muted)">
          <Link href="/power-platform/environments" className="hover:underline">
            Environment management
          </Link>
          <span className="mx-1" aria-hidden="true">/</span>
          <span aria-current="page">Solution details</span>
        </nav>
        <PageHeader
          eyebrow="Power Platform"
          title={headerTitle}
          icon={RectangleStackIcon}
          accent="blue"
          className="mb-0"
          description={
            <>
              <span className="block truncate" title={instanceUrl}>{instanceUrl}</span>
              {solution && (
                <span className="block">
                  {solution.uniquename}
                  {solution.version ? ` · v${solution.version}` : ''}
                  {typeof solution.ismanaged === 'boolean' ? (solution.ismanaged ? ' · Managed' : ' · Unmanaged') : ''}
                </span>
              )}
            </>
          }
          actions={
            <div className="flex flex-col items-start gap-3 sm:items-end">
              {actionsReady && (
                <SolutionActionButtons
                  solutionKey={uniquename}
                  isExporting={isExporting}
                  exportProgress={exportProgress}
                  exportMenuOpen={exportMenuOpen}
                  isAnalyzing={isAnalyzing}
                  targetEnvironments={targetEnvironments}
                  onToggleExportMenu={() => setExportMenuOpen((v) => !v)}
                  onCloseExportMenu={() => setExportMenuOpen(false)}
                  onDeploy={handleDeploy}
                  onHistory={() => setHistoryOpen(true)}
                  onAnalyze={handleAnalyze}
                  onAlm={() => setAlmOpen(true)}
                  onDelete={() => setDeleteConfirm({ open: true, deleting: false, error: null })}
                />
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadAll(true)}
                  disabled={loading}
                  className="portal-btn portal-btn-secondary"
                >
                  {refreshing ? 'Refreshing…' : 'Refresh'}
                </button>
                {solutionMakerLink && (
                  <a
                    href={solutionMakerLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="portal-btn portal-btn-secondary"
                  >
                    Open in maker portal
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                )}
              </div>
              <p role="status" aria-live="polite" className="text-xs text-[color:var(--portal-standard-muted)]">{refreshStatus}</p>
            </div>
          }
        />

        <SolutionOverview
          details={details}
          loading={loading && !details}
          error={detailsError}
          readiness={readiness}
          componentsTruncated={data?.truncated ?? false}
          dependenciesLoading={dependenciesLoading}
          onRetry={() => void loadAll(true)}
          onCheckDependencies={() => void checkDependencies()}
          onOpenHistory={() => setHistoryOpen(true)}
        />

        {loading && !data && (
          <div className="portal-card rounded-lg p-8 text-center text-sm text-(--portal-standard-muted)" role="status">
            Loading components…
          </div>
        )}

        {error && (
          <div className="portal-card rounded-lg p-4 border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) text-sm text-(--portal-standard-danger-text)" role="alert">
            <div className="font-semibold mb-1">Failed to load components</div>
            <div>{error}</div>
            {data && <div className="mt-1">The list below is the last copy that loaded and may be out of date.</div>}
          </div>
        )}

        {data?.truncated && (
          <Callout severity="warning" role="status" prefix="The component list is incomplete.">
            This solution has more components than the {data.total.toLocaleString('en-US')} that could be read. Counts and
            filters below cover only those components.
          </Callout>
        )}

        {data && filtered && (
          <>
            <section className="portal-card rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="text-sm text-(--portal-standard-text)">
                  <span className="font-semibold">{filtered.totalShown}</span>
                  <span className="text-(--portal-standard-muted)"> of {data.total} components shown</span>
                  <span className="mx-2 text-(--portal-standard-muted)" aria-hidden="true">·</span>
                  <span className="text-(--portal-standard-muted)">{data.categoryCount} categories</span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex-1 min-w-[240px] relative">
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search by name, schema, or ID across every category…"
                    className="w-full px-3 py-2 text-sm border border-(--portal-standard-border) rounded-lg bg-(--portal-standard-panel) text-(--portal-standard-text) placeholder:text-(--portal-standard-muted) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-(--portal-standard-info-text)"
                    aria-label="Search components"
                  />
                </div>
                <div className="flex items-center gap-1" role="group" aria-label="Managed filter">
                  {(['all', 'managed', 'unmanaged'] as ManagedFilter[]).map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setManagedFilter(opt)}
                      aria-pressed={managedFilter === opt}
                      className={`px-2.5 py-1 text-xs rounded border transition-colors ${
                        managedFilter === opt
                          ? 'bg-(--portal-standard-action) border-(--portal-standard-info-text) text-white'
                          : 'border-(--portal-standard-border) text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30'
                      }`}
                    >
                      {opt === 'all' ? 'All' : opt === 'managed' ? 'Managed' : 'Unmanaged'}
                    </button>
                  ))}
                </div>
                {hiddenEmptyCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowEmpty((v) => !v)}
                    aria-pressed={showEmpty}
                    className="px-2.5 py-1 text-xs rounded border border-(--portal-standard-border) text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30"
                  >
                    {showEmpty ? `Hide empty (${hiddenEmptyCount})` : `Show empty (${hiddenEmptyCount})`}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1" aria-label="Category summary">
                {data.categories.slice(0, 18).map((cat) => (
                  <a
                    key={cat.componentType}
                    href={`#cat-${cat.componentType}`}
                    className="portal-pill text-xs px-2 py-1 rounded border border-(--portal-standard-border) hover:bg-(--portal-standard-border)/30"
                  >
                    {cat.label}{' '}
                    <span className="text-(--portal-standard-muted)">({cat.count})</span>
                  </a>
                ))}
              </div>
            </section>

            {visibleCategories.length === 0 && (
              <div className="portal-card rounded-lg p-6 text-center text-sm text-(--portal-standard-muted)">
                No components match the current filters.
              </div>
            )}

            {visibleCategories.map((cat) => {
              const isCollapsed = collapsed[cat.componentType]
              return (
                <section
                  key={cat.componentType}
                  id={`cat-${cat.componentType}`}
                  className="portal-card rounded-lg overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsed((prev) => ({ ...prev, [cat.componentType]: !prev[cat.componentType] }))
                    }
                    aria-expanded={!isCollapsed}
                    aria-controls={`cat-body-${cat.componentType}`}
                    className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-(--portal-standard-border)/30 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span
                        aria-hidden="true"
                        className={`inline-block w-3 transition-transform ${isCollapsed ? '' : 'rotate-90'}`}
                      >
                        ▶
                      </span>
                      <span className="font-semibold text-(--portal-standard-text) truncate">{cat.label}</span>
                      <span className="text-xs text-(--portal-standard-muted)">
                        {cat.filteredCount === cat.count
                          ? cat.count
                          : `${cat.filteredCount} of ${cat.count}`}
                      </span>
                      {!cat.hydrated && (
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded border border-(--portal-standard-border) text-(--portal-standard-muted)"
                          title="Friendly names not available for this component type — showing object IDs."
                        >
                          IDs only
                        </span>
                      )}
                      {cat.hydrated && cat.resolvedCount < cat.count && (
                        <span
                          className="portal-pill text-[10px]"
                          title={cat.hydrationFailed
                            ? 'The name lookup failed for some components, so they show only an ID.'
                            : 'Dataverse returned no details for some components, so they show only an ID.'}
                        >
                          {cat.count - cat.resolvedCount} unresolved
                        </span>
                      )}
                    </div>
                    <span className="text-xs text-(--portal-standard-muted)">type {cat.componentType}</span>
                  </button>
                  {!isCollapsed && (
                    <div id={`cat-body-${cat.componentType}`} className="border-t border-(--portal-standard-border)">
                      {cat.filteredItems.length === 0 ? (
                        <div className="px-4 py-3 text-sm text-(--portal-standard-muted)">
                          No items match current filters.
                        </div>
                      ) : (
                        <DataTable
                          caption={`${cat.label} components`}
                          columns={buildComponentColumns(environmentId, cat.componentType)}
                          rows={cat.filteredItems}
                          getRowKey={(item) => item.id}
                        />
                      )}
                    </div>
                  )}
                </section>
              )
            })}
          </>
        )}
      </div>

      {/* Solution History */}
      <SolutionHistoryModal
        open={historyOpen}
        solutionName={friendlyname}
        solutionId={solution?.solutionid || solutionId}
        instanceUrl={instanceUrl}
        onClose={() => setHistoryOpen(false)}
      />

      {/* Solution ALM */}
      <SolutionALMModal
        open={almOpen}
        instanceUrl={instanceUrl}
        solution={solution && solution.uniquename ? { ...solution, uniquename: solution.uniquename } : null}
        onClose={() => setAlmOpen(false)}
        onRefresh={() => void loadAll(true)}
      />

      {/* AI Analysis Results */}
      <AnalysisModal
        isOpen={analysisModal.open}
        onClose={() => setAnalysisModal({ open: false, analysis: '', metadata: null, loading: false, error: null })}
        analysis={analysisModal.analysis}
        metadata={analysisModal.metadata}
        loading={analysisModal.loading}
        error={analysisModal.error}
      />

      {/* Delete Confirmation */}
      <AlertDialog
        open={deleteConfirm.open}
        onOpenChange={(open) => {
          if (!open && !deleteConfirm.deleting) {
            setDeleteConfirm({ open: false, deleting: false, error: null })
          }
        }}
      >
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
                  Delete solution
                </AlertDialogTitle>
                <AlertDialogDescription className="mt-1 text-sm text-(--portal-standard-muted)">
                  Permanently delete{' '}
                  <span className="font-semibold text-(--portal-standard-text)">{friendlyname}</span>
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
                  setDeleteConfirm({ open: false, deleting: false, error: null })
                }}
                disabled={deleteConfirm.deleting}
              >
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={(event) => {
                  event.preventDefault()
                  void handleDelete()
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
                ) : 'Delete solution'}
              </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
