'use client'

import { PaginationControls } from '../PaginationControls'
import type { FlowCounts } from '../hooks/useModalStates'

interface Environment {
  id?: string
  name?: string
  properties?: {
    displayName?: string
    [key: string]: unknown
  }
  [key: string]: unknown
}

interface EnvironmentDetailsTabProps {
  // State
  envSearch: string
  setEnvSearch: (value: string) => void
  envTypeFilter: string
  setEnvTypeFilter: (value: string) => void
  sortBy: string
  setSortBy: (value: string) => void
  currentPage: number
  setCurrentPage: (value: number) => void
  expanded: Record<string, boolean>
  envTransient: Record<string, unknown>
  setEnvTransient: React.Dispatch<React.SetStateAction<Record<string, unknown>>>
  envSelectedSection: Record<string, string>
  setEnvSelectedSection: React.Dispatch<React.SetStateAction<Record<string, string>>>
  exportingStates: Record<string, boolean>
  setExportingStates: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  exportMenuOpen: Record<string, boolean>
  setExportMenuOpen: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  analyzingStates: Record<string, boolean>
  setAnalyzingStates: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  
  // Data
  paginationData: {
    paginatedEnvironments: Environment[]
    totalPages: number
    startIndex: number
    endIndex: number
    filteredCount: number
    totalCount: number
    hasAnyExpanded: boolean
  }
  
  // Counts
  flowCounts: FlowCounts
  setFlowCounts: React.Dispatch<React.SetStateAction<FlowCounts>>
  envResourceCounts: Record<string, { canvasApps?: number; modelDrivenApps?: number; agents?: number }>
  
  // Modal setters
  setFlowsModal: (modal: unknown) => void
  setAppsModal: (modal: unknown) => void
  setBotsModal: (modal: unknown) => void
  setSolutionsModal: (modal: unknown) => void
  setTablesModal: (modal: unknown) => void
  setConversationModal: (modal: unknown) => void
  setAuditModal: (modal: unknown) => void
  setTeamsModal: any
  setInventoryModal: any
  setPowerPagesModal: any
  setConnectorsModal: any
  setTenantAppsModal: any
  
  // Functions
  ensureEnvDetails: (env: any) => Promise<void>
  toggleExpanded: (key: string) => void
  formatBytes: (bytes: number) => string
  displayDatabaseType: (val: any) => string
  toDataverseApiUrl: (url: string) => string
  fetchConversationTranscripts: (url: string) => Promise<void>
  fetchJson: (url: string) => Promise<any>
  deleteEnvironment: (env: any, props: any) => Promise<void>
  
  // Session
  session: any
  
  // Utils
  canDelete: (session: any) => boolean
  getReadOnlyMessage: (session: any) => string
  isDevelopment: boolean
}

export default function EnvironmentDetailsTab(props: EnvironmentDetailsTabProps) {
  const {
    envSearch,
    setEnvSearch,
    envTypeFilter,
    setEnvTypeFilter,
    sortBy,
    setSortBy,
    currentPage,
    setCurrentPage,
    paginationData,
  } = props

  return (
    <>
      {/* Search and filtered results */}
      <div className="mb-4 flex flex-col sm:flex-row items-start sm:items-center gap-3">
        <div className="flex items-center gap-2 flex-1 w-full sm:w-auto">
          <label htmlFor="env-search" className="sr-only">Search environments</label>
          <input
            id="env-search"
            type="text"
            value={envSearch}
            onChange={(e) => setEnvSearch(e.target.value)}
            placeholder="Search environments by name"
            className="px-3 py-2 border rounded w-full max-w-md text-(--portal-standard-text) bg-(--portal-standard-panel) placeholder:text-(--portal-standard-muted)"
          />
          {envSearch ? (
            <button type="button" className="px-3 py-2 border rounded text-sm" onClick={() => setEnvSearch('')} aria-label="Clear search">Clear</button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="env-type-filter" className="text-sm font-medium text-(--portal-standard-text) whitespace-nowrap">
            Type:
          </label>
          <select
            id="env-type-filter"
            value={envTypeFilter}
            onChange={(e) => setEnvTypeFilter(e.target.value)}
            className="px-3 py-2 border rounded text-sm text-(--portal-standard-text) bg-(--portal-standard-panel)"
          >
            <option value="all">All Types</option>
            <option value="Production">Production</option>
            <option value="Sandbox">Sandbox</option>
            <option value="Trial">Trial</option>
            <option value="Developer">Developer</option>
            <option value="Default">Default</option>
            <option value="Teams">Teams</option>
            <option value="SubscriptionBasedTrial">Subscription Trial</option>
          </select>
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="env-sort" className="text-sm font-medium text-(--portal-standard-text) whitespace-nowrap">
            Sort:
          </label>
          <select
            id="env-sort"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            className="px-3 py-2 border rounded text-sm text-(--portal-standard-text) bg-(--portal-standard-panel)"
          >
            <option value="default">Default First</option>
            <option value="name">Name (A-Z)</option>
            <option value="storage">Storage (High-Low)</option>
            <option value="type">Type</option>
          </select>
        </div>
      </div>

      <PaginationControls
        currentPage={currentPage}
        totalPages={paginationData.totalPages}
        startIndex={paginationData.startIndex}
        endIndex={paginationData.endIndex}
        filteredCount={paginationData.filteredCount}
        totalCount={paginationData.totalCount}
        onPageChange={setCurrentPage}
      />
      
      <div className={`grid gap-4 ${paginationData.hasAnyExpanded ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-2'}`}>
        {/* PLACEHOLDER - Full environment cards implementation will go here */}
        {paginationData.paginatedEnvironments.map((environment, index) => {
          const envKey = environment.id || environment.name || String(index)
          return (
            <div key={envKey} className="p-4 border rounded">
              Environment Card Placeholder: {environment.properties?.displayName || environment.name}
            </div>
          )
        })}
      </div>
    </>
  )
}
