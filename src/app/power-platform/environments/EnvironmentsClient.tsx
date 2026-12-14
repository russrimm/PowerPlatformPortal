'use client'

import { useApiData } from '@/lib/apiClient'
import { canDelete, canUpdate, getReadOnlyMessage } from '@/lib/permissions'
import { CloudIcon, PlusIcon } from '@heroicons/react/24/outline'
import PageHeader from '../../components/PageHeader'
import { showResultDialog } from '@/app/components/Toast'
import DeleteEnvironmentModal from './components/DeleteEnvironmentModal'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useSession } from 'next-auth/react'
import dynamicImport from 'next/dynamic'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
const FlowDiagram = dynamicImport(() => import('../../components/FlowDiagram'), { ssr: false, loading: () => null })
import PageErrorBoundary from '../../components/PageErrorBoundary'
import EnvironmentDetailsCards from './components/EnvironmentDetailsCards'
import { EnvironmentDetailsSection } from './components/EnvironmentDetailsSection'
import { EnvironmentEmptyState } from './components/EnvironmentEmptyState'
import EnvironmentGroupsTab from './components/EnvironmentGroupsTab'
import { SummarySkeleton } from './components/EnvironmentLoadingSkeletons'
import { EnvironmentTabs } from './components/EnvironmentTabs'

const InventoryModal = dynamicImport(() => import('./components/InventoryModal'), {
  ssr: false,
  loading: () => null,
})
import { useDebouncedExpansion } from './hooks/useDebouncedExpansion'
import { useEnvironmentSummary } from './hooks/useEnvironmentSummary'
import { useFilterStates } from './hooks/useFilterStates'
import { useEnvironmentListViewModel } from './hooks/useEnvironmentListViewModel'
import { useDataverseModalActions } from './hooks/useDataverseModalActions'
import { useModalStates } from './hooks/useModalStates'
import { useSummaryInventory } from './hooks/useSummaryInventory'
import { dynamicImportWithChunkRetry } from './services/chunkRetryImport'
import EnvironmentSummaryTab from './tabs/EnvironmentSummaryTab'
import overviewStyles from './environmentOverview.module.css'

// Dynamic import for modals - lazy loaded only when opened
const AppsModal = dynamicImport(() => import('./components/AppsModal'), { ssr: false, loading: () => null })
const ConnectorDetailsModal = dynamicImport(() => import('./components/ConnectorDetailsModal'), { ssr: false, loading: () => null })
const ConnectionsModal = dynamicImport(() => import('./components/ConnectionsModal'), { ssr: false, loading: () => null })
const ConnectorsModal = dynamicImport(() => import('./components/ConnectorsModal'), { ssr: false, loading: () => null })
const ConversationModal = dynamicImport(() => import('./components/ConversationModal'), { ssr: false, loading: () => null })
const FlowsModal = dynamicImport(() => import('./components/FlowsModal'), { ssr: false, loading: () => null })
const PowerPagesModal = dynamicImport(() => import('./components/PowerPagesModal'), { ssr: false, loading: () => null })
const SolutionsModal = dynamicImport(() => import('./components/SolutionsModal'), { ssr: false, loading: () => null })
const TenantSolutions = dynamicImport(() => import('./components/TenantSolutions'), {
  ssr: false, loading: () => <span role="status">Loading cross-tenant solutions...</span>,
})
const TablesModal = dynamicImport(() => import('./components/TablesModal'), { ssr: false, loading: () => null })
const TeamsModal = dynamicImport(() => import('./components/TeamsModal'), { ssr: false, loading: () => null })
const TenantAppsModal = dynamicImport(() => import('./components/TenantAppsModal'), { ssr: false, loading: () => null })
const BotsModal = dynamicImport(() => import('./modals/BotsModal'), { ssr: false, loading: () => null })
const MembersModal = dynamicImport(() => import('./modals/MembersModal'), { ssr: false, loading: () => null })
const TeamRolesModal = dynamicImport(() => import('./components/TeamRolesModal'), { ssr: false, loading: () => null })
const AnalysisModal = dynamicImport(() => import('./modals/AnalysisModal'), { ssr: false, loading: () => null })
const FlowRunsModal = dynamicImport(() => import('./modals/FlowRunsModal'), { ssr: false, loading: () => null })
const TableDataModal = dynamicImport(() => import('./modals/TableDataModal'), { ssr: false, loading: () => null })
const AuditModal = dynamicImport(() => import('./modals/AuditModal'), { ssr: false, loading: () => null })
const EnvironmentVariablesModal = dynamicImport(() => import('./modals/EnvironmentVariablesModal'), { ssr: false, loading: () => null })
const OrganizationSettingsModal = dynamicImport(
  () => dynamicImportWithChunkRetry('organization-settings-modal', () => import('./modals/OrganizationSettingsModal')),
  { ssr: false, loading: () => null }
)
const CodeAppsCspModal = dynamicImport(() => import('./modals/CodeAppsCspModal'), { ssr: false, loading: () => null })
const ThreatDetectionModal = dynamicImport(() => import('./modals/ThreatDetectionModal'), { ssr: false, loading: () => null })

// Recharts imports
import { formatResourceType } from '@/lib/utils'

// Import constants and utilities
import {
  EXPANSION_DEBOUNCE_DELAY,
  isDevelopment,
  ITEMS_PER_PAGE,
  TEAMS_PAGE_SIZE
} from './constants'
import { useStorageHistory } from './hooks/useStorageHistory'
import * as dataFetchers from './services/dataFetchers'
import { loadTableData } from './services/tableDataLoader'
import * as handlers from './services/handlers'
import * as modalLoaders from './services/modalLoaders'
import { getCountsFromInventoryData } from './services/resourceCountUtils'
import { fetchWithRefresh } from './services/sessionRefresh'
import * as utilities from './services/utilities'
import { formatBytes } from './utils/formatters'
import { getEnvironmentDashboard } from './utils/environmentDashboard'
import type {
  ActiveEnvironmentTab,
  AnalyzingStates,
  ApiCollectionResponse,
  EnvResourceCountsState,
  EnvTransientState,
  EnvironmentRecord,
  EnvironmentsData,
  ExpandedState,
  ExportingStates,
  ExportMenuOpenState,
  InventoryQueryResults,
  InventoryResourceItem,
  OperationFeedback,
  SystemUser,
  TenantInventoryData,
  UserDisplayNames,
  DataverseTeam,
} from './types'
import { getErrorMessage, getStringProperty, isObjectRecord } from './types'

/**
 * @typedef {Object} Environment
 * @property {string} id - Environment ID
 * @property {string} name - Environment name
 * @property {Object} properties - Environment properties
 * @property {string} properties.displayName - Display name
 * @property {string} properties.environmentSku - Environment type (Production, Sandbox, etc.)
 * @property {string} properties.databaseType - Database type
 * @property {boolean} properties.isDefault - Whether this is the default environment
 * @property {Array<Object>} properties.capacity - Capacity metrics
 * @property {Object} properties.linkedEnvironmentMetadata - Linked environment metadata
 */

/**
 * @typedef {Object} FlowCount
 * @property {number} count - Number of flows in the environment
 */

/**
 * @typedef {Object} ModalState
 * @property {boolean} open - Whether the modal is open
 * @property {Array} items - Items displayed in the modal
 * @property {string} title - Modal title
 * @property {boolean} [loading] - Loading state
 * @property {string|null} [error] - Error message if any
 */

export const dynamic = 'force-dynamic'

/**
 * Power Platform Environments Management Page
 * 
 * Displays and manages Power Platform environments with comprehensive features:
 * - Environment listing with search, filter, and sort capabilities
 * - Environment details including capacity, storage, teams, and resources
 * - Flow management and visualization
 * - App management
 * - Connector management
 * - Dataverse table management
 * - Bot conversation history
 * - Managed environment controls
 * 
 * Features:
 * - Pagination for large environment lists (50+ environments)
 * - LocalStorage caching for flow counts
 * - Memoized calculations for performance
 * - Debounced expansion to prevent rapid state changes
 * - SWR-based data fetching with automatic revalidation
 * 
 * @component
 * @returns {JSX.Element} The Power Platform Environments page
 */
export interface EnvironmentsClientProps {
  initialEnvironments?: EnvironmentRecord[] | null
  /**
   * When the server retrieved `initialEnvironments`, as an ISO string. Captured once on the server and
   * serialized, so the server HTML and the browser's hydration render show the same "Updated" time.
   */
  initialUpdatedAt?: string | null
}

interface SolutionRecord {
  solutionid?: string
  solutionidunique?: string
  uniquename: string
  friendlyname?: string
  [key: string]: unknown
}

interface ConnectorRecord {
  id?: string
  name?: string
  properties?: Record<string, unknown>
  [key: string]: unknown
}

interface DataverseTableDataModalState {
  open: boolean
  items: unknown[]
  title: string
  loading: boolean
  error: string | null
  columns: string[]
  instanceUrl: string | null
  logicalName: string | null
  entitySetName: string | null
  displayName: string | null
}

function toInventoryItems(value: unknown): InventoryResourceItem[] {
  return Array.isArray(value) ? value.filter(isObjectRecord) : []
}

function toOperationFeedback(value: OperationFeedback | undefined): OperationFeedback {
  return value ?? { loading: false, error: null, success: null }
}

export default function EnvironmentsClient({ initialEnvironments, initialUpdatedAt }: EnvironmentsClientProps = {}) {
  return (
    <PageErrorBoundary pageName="Power Platform Environments">
      <PowerPlatformEnvironmentsContent initialEnvironments={initialEnvironments} initialUpdatedAt={initialUpdatedAt} />
    </PageErrorBoundary>
  )
}

function PowerPlatformEnvironmentsContent({ initialEnvironments, initialUpdatedAt }: EnvironmentsClientProps = {}) {
  const { data: session } = useSession()
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(initialEnvironments ? initialUpdatedAt ?? null : null)
  
  // Use SWR for environments data fetching with automatic caching and revalidation
  const { 
    data: environmentsResponse, 
    error: fetchError, 
    isLoading, 
    isValidating,
    mutate: revalidate 
  } = useApiData<EnvironmentsData | null>('/api/power-platform/environments', {
    // Custom retry logic with exponential backoff
    errorRetryCount: 3,
    errorRetryInterval: 2000,
    // Don't revalidate on reconnect - prevents excessive refreshes
    revalidateOnReconnect: false,
    // Don't revalidate on focus to reduce unnecessary API calls
    revalidateOnFocus: false,
    // Use server-prefetched data as initial value
    fallbackData: initialEnvironments ? { value: initialEnvironments } : initialEnvironments,
    onSuccess: () => setLastUpdatedAt(new Date().toISOString()),
  })
  const environmentsData = useMemo<EnvironmentsData | null>(() => environmentsResponse ?? null, [environmentsResponse])

  // Convert error to string for display
  const error = fetchError ? (fetchError.message || 'Failed to load environments') : null

  const [expanded, setExpanded] = useState<ExpandedState>({})
  const [envTransient, setEnvTransient] = useState<EnvTransientState>({})
  const [deleteEnvModal, setDeleteEnvModal] = useState<{ open: boolean; environmentId: string | null; environmentName: string | null }>({ open: false, environmentId: null, environmentName: null })
  const [orgSettingsModal, setOrgSettingsModal] = useState<{ open: boolean; envKey: string | null; environmentId: string | null; title: string; hasDataverse: boolean }>({ open: false, envKey: null, environmentId: null, title: '', hasDataverse: false })
  const [codeAppsCspModal, setCodeAppsCspModal] = useState<{ open: boolean; title: string; environmentId: string | null }>({ open: false, title: '', environmentId: null })
  const [threatDetectionModal, setThreatDetectionModal] = useState<{ open: boolean; title: string; environmentId: string | null }>({ open: false, title: '', environmentId: null })
  const [teamRolesModal, setTeamRolesModal] = useState<{ team: DataverseTeam; instanceUrl: string } | null>(null)
  
  // All modal states managed by custom hook
  const {
    membersModal, setMembersModal,
    botsModal, setBotsModal,
    solutionsModal, setSolutionsModal,
    analysisModal, setAnalysisModal,
    teamsModal, setTeamsModal,
    tablesModal, setTablesModal,
    flowsModal, setFlowsModal,
    flowRunsModal, setFlowRunsModal,
    appsModal, setAppsModal,
    connectorsModal, setConnectorsModal,
    connectionsModal, setConnectionsModal,
    powerPagesModal, setPowerPagesModal,
    conversationModal, setConversationModal,
    tableDataModal, setTableDataModal,
    auditModal, setAuditModal,
    inventoryModal, setInventoryModal,
    connectorDetailsModal, setConnectorDetailsModal,
    tenantAppsModal, setTenantAppsModal,
    environmentVariablesModal, setEnvironmentVariablesModal
  } = useModalStates()

  // Lazily-loaded modals: each chunk is only requested once the admin opens
  // that modal for the first time. The ref latch stays true afterward so the
  // modal can still animate closed instead of unmounting immediately, without
  // re-issuing the chunk request on every reopen.
  const hasOpenedAppsModalRef = useRef(false)
  const hasOpenedConnectorDetailsModalRef = useRef(false)
  const hasOpenedConnectionsModalRef = useRef(false)
  const hasOpenedConnectorsModalRef = useRef(false)
  const hasOpenedConversationModalRef = useRef(false)
  const hasOpenedFlowsModalRef = useRef(false)
  const hasOpenedPowerPagesModalRef = useRef(false)
  const hasOpenedSolutionsModalRef = useRef(false)
  const hasOpenedTablesModalRef = useRef(false)
  const hasOpenedTeamsModalRef = useRef(false)
  const hasOpenedTenantAppsModalRef = useRef(false)
  if (appsModal.open) hasOpenedAppsModalRef.current = true
  if (connectorDetailsModal.open) hasOpenedConnectorDetailsModalRef.current = true
  if (connectionsModal.open) hasOpenedConnectionsModalRef.current = true
  if (connectorsModal.open) hasOpenedConnectorsModalRef.current = true
  if (conversationModal.open) hasOpenedConversationModalRef.current = true
  if (flowsModal.open) hasOpenedFlowsModalRef.current = true
  if (powerPagesModal.open) hasOpenedPowerPagesModalRef.current = true
  if (solutionsModal.open) hasOpenedSolutionsModalRef.current = true
  if (tablesModal.open) hasOpenedTablesModalRef.current = true
  if (teamsModal.open) hasOpenedTeamsModalRef.current = true
  if (tenantAppsModal.open) hasOpenedTenantAppsModalRef.current = true
  
  const [exportingStates, setExportingStates] = useState<ExportingStates>({}) // Track export progress per solution
  const [exportMenuOpen, setExportMenuOpen] = useState<ExportMenuOpenState>({}) // Track export option toggles per solution
  const [analyzingStates, setAnalyzingStates] = useState<AnalyzingStates>({}) // Track AI analysis per solution
  const [selectedFlow, setSelectedFlow] = useState<Record<string, unknown> | null>(null)
  const [, setInventoryMetrics] = useState<unknown>(null)
  const [tenantInventoryData, setTenantInventoryData] = useState<TenantInventoryData>({ loading: false, data: null, error: null })
  const [inventoryQueryResults, setInventoryQueryResults] = useState<InventoryQueryResults>({
    environmentCount: { loading: false, data: null, error: null },
    ownerCount: { loading: false, data: null, error: null },
    recentResources: { loading: false, data: null, error: null },
    flowStates: { loading: false, data: null, error: null }
  })
  const storageHistory = useStorageHistory(environmentsData) // envId -> array of {date, database, log, file}
  const [userDisplayNames, setUserDisplayNames] = useState<UserDisplayNames>({}) // userId -> displayName cache
  const userFetchInProgress = useRef(new Set<string>()) // Track in-flight user fetches to prevent duplicates
  
  // Per-environment resource counts for collapsed view badges
  const [envResourceCounts, setEnvResourceCounts] = useState<EnvResourceCountsState>({}) // envId -> { canvasApps: number, modelDrivenApps: number, agents: number, flows: number }


  // All filter, search, and sort states managed by custom hook
  const {
    envSearch, setEnvSearch,
    envTypeFilter, setEnvTypeFilter,
    sortBy, setSortBy,
    envViewMode, setEnvViewMode,
    flowsSearch, setFlowsSearch,
    flowsSortBy, setFlowsSortBy,
    flowsSortDir, setFlowsSortDir,
    appsSearch, setAppsSearch,
    appsSortBy, setAppsSortBy,
    appsSortDir, setAppsSortDir,
    powerPagesSearch, setPowerPagesSearch,
    inventorySearchTerm, setInventorySearchTerm,
    inventorySortBy, setInventorySortBy,
    inventorySortDir, setInventorySortDir
  } = useFilterStates()
  
  // Active tab for Environment Summary, Environment Details, or Environment Groups
  const searchParams = useSearchParams()
  const initialTab = searchParams?.get('tab')
  const [activeTab, setActiveTab] = useState<ActiveEnvironmentTab>(
    initialTab === 'details' || initialTab === 'groups' ? initialTab : 'summary'
  ) // 'summary' | 'details' | 'groups'
  
  // Pagination state for Environment Details tab
  const [currentPage, setCurrentPage] = useState(1)
  const itemsPerPage = ITEMS_PER_PAGE
  
  // Selected app for detail view
  const [selectedApp, setSelectedApp] = useState<Record<string, unknown> | null>(null)

  // Reset to page 1 when search or filters change
  useEffect(() => {
    setCurrentPage(1)
  }, [envSearch, envTypeFilter, sortBy])
  
  // Load tenant-wide inventory data (only once when session becomes available)
  const [inventoryFetched, setInventoryFetched] = useState(false)
  useEffect(() => {
    if (!session?.user || inventoryFetched) return
    
    setTenantInventoryData({ loading: true, data: null, error: null })
    setInventoryFetched(true)
    
    fetch('/api/power-platform/inventory')
      .then(res => {
        if (!res.ok) {
          console.warn('[Environments] Inventory API returned:', res.status)
          // Surface the server's error details; fall back to a generic message only when the body is not JSON
          return res.json().then(
            data => {
              const errorMsg = (isObjectRecord(data) && (getStringProperty(data, 'message') || getStringProperty(data, 'error'))) || `Inventory API returned ${res.status}`
              throw new Error(errorMsg)
            },
            () => {
              throw new Error(`Inventory API returned ${res.status}. Service principal may need System Administrator access.`)
            }
          )
        }
        return res.json()
      })
      .then(json => {
        const inventoryData = isObjectRecord(json)
          ? toInventoryItems(Array.isArray(json.value) ? json.value : json.data)
          : []
        console.log('[Environments] Inventory data loaded:', inventoryData.length, 'items')
        const appsUnavailable = isObjectRecord(json) && isObjectRecord(json.appTypeStatus)
          && json.appTypeStatus.status === 'unavailable'
        setTenantInventoryData({ loading: false, data: inventoryData, error: null, appsUnavailable })
      })
      .catch(e => {
        console.warn('[Environments] Inventory unavailable:', getErrorMessage(e))
        // Set error message so UI can display grant access button
        setTenantInventoryData({ loading: false, data: [], error: getErrorMessage(e) })
      })
  }, [session?.user, inventoryFetched])
  
  // Populate every environment from the single tenant-wide grouped inventory query.
  useEffect(() => {
    if (!tenantInventoryData?.data || !Array.isArray(tenantInventoryData.data)) return
    if (!environmentsData?.value) return

    const newCounts: EnvResourceCountsState = {}
    environmentsData.value.forEach(env => {
      const envId = env.name || env.id
      if (!envId) return
      const counts = getCountsFromInventoryData(tenantInventoryData?.data, envId, { appsUnavailable: tenantInventoryData.appsUnavailable })
      if (counts) {
        newCounts[envId] = counts
      }
    })
    
    if (Object.keys(newCounts).length > 0) {
      setEnvResourceCounts(prev => ({
        ...prev,
        ...newCounts
      }))
    }
  }, [tenantInventoryData?.data, tenantInventoryData.appsUnavailable, environmentsData?.value])
  
  // Memoized calculations for summary tab using custom hook
  const summaryData = useEnvironmentSummary(environmentsData?.value, envTransient, isDevelopment)

  // Fetch conversation transcripts with retry capability
  const fetchConversationTranscripts = async (instanceUrl: string | undefined) => {
    await dataFetchers.fetchConversationTranscripts(instanceUrl as string, setConversationModal)
  }

  // Debounced expansion toggle using custom hook
  const toggleExpanded = useDebouncedExpansion(setExpanded, EXPANSION_DEBOUNCE_DELAY)

  const setActiveTabFromSummary = useCallback((tab: string) => {
    if (tab === 'summary' || tab === 'details' || tab === 'groups') setActiveTab(tab)
  }, [])

  const { handleSelectSummary } = useSummaryInventory({
    activeTab,
    setActiveTab: setActiveTabFromSummary,
    environmentsData,
    inventoryModal,
    setInventoryModal,
    setInventoryMetrics,
    inventoryQueryResults,
    setInventoryQueryResults,
  })


  // Fetch team member counts only for the visible page in the Teams modal
  useEffect(() => {
    if (!teamsModal?.open || !Array.isArray(teamsModal.items) || !teamsModal.instanceUrl || !teamsModal.envKey) return
    const envKey = teamsModal.envKey
    const instanceUrl = teamsModal.instanceUrl
    const pageSize = teamsModal.pageSize || TEAMS_PAGE_SIZE
    const page = Math.max(1, teamsModal.page || 1)
    const start = (page - 1) * pageSize
    const slice = teamsModal.items.slice(start, start + pageSize)
    const existing = envTransient[envKey]?.teamCounts || {}
    const missing = slice.filter(t => t?.teamid && typeof existing[t.teamid] !== 'number')
    if (missing.length === 0) return
    ;(async () => {
      try {
        const updates: Record<string, number> = {}
        for (const t of missing) {
          try {
            const p = new URLSearchParams({ instanceUrl, teamId: t.teamid, count: 'true' })
            const c = await fetchJson<{ count?: number }>(`/api/power-platform/dataverse/teams/members?${p.toString()}`)
            if (typeof c?.count === 'number') updates[t.teamid] = c.count
          } catch {
            // Intentionally ignore errors for individual team count fetches
          }
        }
        if (Object.keys(updates).length > 0) {
          setEnvTransient(prev => ({
            ...prev,
            [envKey]: { ...(prev[envKey] || {}), teamCounts: { ...(prev[envKey]?.teamCounts || {}), ...updates } }
          }))
        }
      } catch {
        // Intentionally ignore errors for team counts batch operation
      }
    })()
  }, [teamsModal.open, teamsModal.page, teamsModal.pageSize, teamsModal.items, teamsModal.instanceUrl, teamsModal.envKey, envTransient])

  /**
   * Converts environment instanceUrl to Dataverse API format.
   * @param {string} instanceUrl - Environment instance URL (e.g., https://orgXXXX.crm.dynamics.com)
   * @returns {string} Dataverse API URL (e.g., https://orgXXXX.api.crm.dynamics.com)
   */
  const toDataverseApiUrl = useCallback((instanceUrl: string) => {
    if (!instanceUrl) return instanceUrl
    const cleaned = String(instanceUrl).replace(/\/+$/, '')
    // Idempotent: skip if URL already targets the Web API subdomain
    if (/\.api\.crm\d*\.dynamics\.com/i.test(cleaned)) return cleaned
    // Replace .crm. with .api.crm. (handles various regional formats)
    return cleaned.replace(/\.crm(\d*)\.dynamics\.com/, '.api.crm$1.dynamics.com')
  }, [])

  /**
   * Fetches JSON data from a URL with error handling.
   * Delegates to dataFetchers.fetchJson
   */
  const fetchJson = async <T = unknown,>(url: string): Promise<T> => {
    return await dataFetchers.fetchJson(url) as T
  }

  /**
   * Ensures environment details are loaded
   * Delegates to dataFetchers.ensureEnvDetails
   */
  const ensureEnvDetails = async (env: EnvironmentRecord) => {
    await dataFetchers.ensureEnvDetails(env, envTransient, setEnvTransient)
  }

  const openMembersModal = async (envKey: string, team: DataverseTeam, instanceUrl: string) => {
    await utilities.openMembersModal(envKey, team, instanceUrl, envTransient, setEnvTransient, setMembersModal, fetchJson)
  }

  // Fetch user display name from Microsoft Graph
  const fetchUserDisplayName = async (userId: string) => {
    await utilities.fetchUserDisplayName(userId, userDisplayNames, userFetchInProgress, setUserDisplayNames, fetchJson)
  }

  // Deploy solution (managed) to a selected target environment
  const handleDeploySolution = async (solution: SolutionRecord, targetEnvironmentOrgUrl: string, sourceAppAction: 'keep' | 'quarantine' | 'delete' = 'keep') => {
    await handlers.handleExportSolution(
      solution as { solutionid?: string; solutionidunique?: string; uniquename: string; friendlyname: string },
      true,
      solutionsModal.instanceUrl as string,
      setExportingStates,
      targetEnvironmentOrgUrl,
      solutionsModal.environmentId ?? undefined,
      sourceAppAction
    )
  }

  // AI Analyze solution
  const handleAnalyzeSolution = async (solution: SolutionRecord, managed: boolean) => {
    await handlers.handleAnalyzeSolution(solution, managed, solutionsModal.instanceUrl as string, setAnalyzingStates, setAnalysisModal)
  }

  // Grant SPN Access to Dataverse
  const [grantSpnOps, setGrantSpnOps] = useState<Record<string, OperationFeedback | undefined>>({}) // envId -> { loading, error, success }
  const [applyAdminRoleOps, setApplyAdminRoleOps] = useState<Record<string, OperationFeedback | undefined>>({}) // envId -> { loading, error, success }

  const { fetchEnvironmentVariables, fetchConnectionReferences } = useDataverseModalActions({
    fetchWithRefresh,
    setEnvironmentVariablesModal,
    setTableDataModal: setTableDataModal as React.Dispatch<React.SetStateAction<DataverseTableDataModalState>>,
    toDataverseApiUrl,
    fetchJson,
  })

  const handleGrantSpnAccess = async (environment: EnvironmentRecord) => {
    const envId = environment.name || environment.id
    const envProps = environment.properties || {}
    const instanceUrl = envProps.linkedEnvironmentMetadata?.instanceUrl || envProps.instanceApiUrl

    if (!instanceUrl) {
      setGrantSpnOps(prev => ({
        ...prev,
        [envId]: { loading: false, error: 'No Dataverse instance URL found', success: null }
      }))
      return
    }

    setGrantSpnOps(prev => ({
      ...prev,
      [envId]: { loading: true, error: null, success: null }
    }))

    try {
      const response = await fetch('/api/power-platform/grant-spn-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ environmentUrl: instanceUrl })
      })

      const data = await response.json() as Record<string, unknown>
      const responseMessage = getStringProperty(data, 'message')
      const responseError = getStringProperty(data, 'error')

      if (!response.ok) {
        // Check if this is a session/token error that requires sign-out
        if (data.action === 'signout' && response.status === 401) {
          const errorMessage = responseMessage || 'Session expired. Sign in again to retry.'
          setGrantSpnOps(prev => ({
            ...prev,
            [envId]: { loading: false, error: errorMessage, success: null, requiresSignout: true }
          }))
        } else {
          throw new Error(responseMessage || responseError || 'Failed to grant SPN access')
        }
        return
      }

      setGrantSpnOps(prev => ({
        ...prev,
        [envId]: { loading: false, error: null, success: responseMessage || 'Successfully granted System Administrator access' }
      }))

      // Clear success message after 5 seconds
      setTimeout(() => {
        setGrantSpnOps(prev => ({
          ...prev,
          [envId]: { ...toOperationFeedback(prev[envId]), success: null }
        }))
      }, 5000)
    } catch (error) {
      console.error('Error granting SPN access:', error)
      setGrantSpnOps(prev => ({
        ...prev,
        [envId]: { loading: false, error: getErrorMessage(error), success: null }
      }))
    }
  }

  // Apply Admin Role to current user
  const handleApplyAdminRole = async (environment: EnvironmentRecord) => {
    const envId = environment.name || environment.id

    setApplyAdminRoleOps(prev => ({
      ...prev,
      [envId]: { loading: true, error: null, success: null }
    }))

    try {
      // Get current user's ID from session
      if (!session?.user?.email) {
        throw new Error('User email not available in session')
      }

      const response = await fetch(`/api/power-platform/environments/${encodeURIComponent(envId)}/apply-admin-role`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          userId: session.user.email // Use email as userId
        })
      })

      const data = await response.json() as Record<string, unknown>
      const responseMessage = getStringProperty(data, 'message')
      const responseError = getStringProperty(data, 'error')

      if (!response.ok) {
        throw new Error(responseError || responseMessage || 'Failed to apply admin role')
      }

      setApplyAdminRoleOps(prev => ({
        ...prev,
        [envId]: { loading: false, error: null, success: responseMessage || 'Successfully applied admin role' }
      }))

      // Clear success message after 5 seconds
      setTimeout(() => {
        setApplyAdminRoleOps(prev => ({
          ...prev,
          [envId]: { ...toOperationFeedback(prev[envId]), success: null }
        }))
      }, 5000)
    } catch (error) {
      console.error('Error applying admin role:', error)
      setApplyAdminRoleOps(prev => ({
        ...prev,
        [envId]: { loading: false, error: getErrorMessage(error), success: null }
      }))
    }
  }

  // Fetch connector details
  const handleConnectorClick = async (connector: ConnectorRecord, environmentId: string | null) => {
    if (!environmentId) return
    const rawConnectorId =
      connector?.name ||
      connector?.id ||
      getStringProperty(connector?.properties, 'apiId') ||
      getStringProperty(connector?.properties, 'connectorId') ||
      getStringProperty(connector?.properties, 'id')
    let connectorId = rawConnectorId
    if (typeof connectorId === 'string') {
      connectorId = connectorId.trim()
      if (connectorId.includes('/')) {
        connectorId = connectorId.split('/').filter(Boolean).pop()
      }
    }

    if (!connectorId || typeof connectorId !== 'string' || connectorId === 'undefined' || connectorId === 'null') {
      setConnectorDetailsModal(prev => ({
        ...prev,
        open: true,
        connector,
        details: null,
        loading: false,
        error: 'Connector ID not available',
      }))
      return
    }
    
    setConnectorDetailsModal({
      open: true,
      connector,
      details: null,
      loading: true,
      error: null,
    })

    try {
      const response = await fetch(`/api/power-platform/connectors/${encodeURIComponent(connectorId)}?environmentId=${encodeURIComponent(environmentId)}`)
      const responseText = await response.text()

      let payload: unknown = null
      try {
        payload = responseText ? JSON.parse(responseText) : null
      } catch {
        payload = null
      }

      if (!response.ok) {
        const message = isObjectRecord(payload)
          ? (getStringProperty(payload, 'error') || getStringProperty(payload, 'message') || `Failed to fetch connector details (${response.status})`)
          : `Failed to fetch connector details (${response.status})`
        throw new Error(message)
      }

      if (!payload) {
        throw new Error('Connector details API returned a non-JSON response')
      }
      const details = payload
      
      setConnectorDetailsModal(prev => ({
        ...prev,
        details,
        loading: false,
      }))
    } catch (e) {
      console.error('Fetch connector details error:', e)
      setConnectorDetailsModal(prev => ({
        ...prev,
        loading: false,
        error: getErrorMessage(e),
      }))
    }
  }

  const { paginationData } = useEnvironmentListViewModel({
    environmentsData,
    envTransient,
    sortBy,
    expanded,
    envSearch,
    envTypeFilter,
    currentPage,
    itemsPerPage,
  })
  const dashboard = useMemo(() => getEnvironmentDashboard(environmentsData?.value ?? []), [environmentsData?.value])

  if (isLoading) {
    return (
      <div className={`${activeTab === 'summary' ? overviewStyles.page : 'p-4 pt-2'} min-w-0 flex-1 min-h-0 flex flex-col portal-surface`}>
        <PageHeader
          eyebrow="Power Platform"
          title="Environments"
          icon={CloudIcon}
          accent="purple"
          updatedAt={lastUpdatedAt}
          refreshing
          onRefresh={() => revalidate()}
        />
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
          <div className="flex-1 h-0 overflow-y-auto pr-4">
            {/* Tabs skeleton - 2 tabs to match actual layout */}
            <div className="mb-6">
              <nav className="flex gap-2 border-b border-(--portal-standard-border)/60 animate-pulse" aria-label="Tabs">
                <div className="h-12 bg-(--portal-standard-border)/70 rounded-t w-44"></div>
                <div className="h-12 bg-(--portal-standard-border)/70 rounded-t w-44"></div>
              </nav>
            </div>

            {/* Overview tab skeleton (default view) */}
            <SummarySkeleton />
          </div>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="p-4 min-w-0 flex-1 min-h-0 flex flex-col portal-surface">
        <PageHeader
          eyebrow="Power Platform"
          title="Environments"
          icon={CloudIcon}
          accent="purple"
          updatedAt={lastUpdatedAt}
          stale={!!lastUpdatedAt}
          onRefresh={() => revalidate()}
        />
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
          <div className="flex-1 h-0 overflow-y-auto">
            <div className="portal-card rounded-xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-text)/5 text-(--portal-standard-danger-text) p-4 mb-6">
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1">
                  <div className="font-semibold mb-1">Failed to load environments</div>
                  <div className="text-sm">{error}</div>
                  {error.includes('timeout') || error.includes('retry') ? (
                    <div className="text-sm mt-2 opacity-80">
                      This may occur if the server is still starting up. Please try again.
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => revalidate()}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded text-sm font-medium whitespace-nowrap"
                >
                  Retry
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const flowsModalView = flowsModal as typeof flowsModal & { isLegacy?: boolean; isDesktop?: boolean }
  const appsModalView = appsModal as typeof appsModal & { instanceUrl?: string | null }

  return (
    <div className={`${activeTab === 'summary' ? overviewStyles.page : 'p-4 pt-2'} min-w-0 flex-1 min-h-0 flex flex-col portal-surface`}>
      <PageHeader
        eyebrow="Power Platform"
        title="Environments"
        icon={CloudIcon}
        accent="purple"
        updatedAt={lastUpdatedAt}
        stale={!!fetchError && !!environmentsData?.value?.length}
        refreshing={isLoading || isValidating}
        onRefresh={() => revalidate()}
        freshnessPlacement="actions"
        className={activeTab === 'summary' ? '[&]:mb-1' : 'mb-2'}
        actions={(
          <>
            <TenantSolutions />
            <Link
              href="/power-platform/environments/request"
              className="group inline-flex items-center gap-2 rounded-lg border border-portal-accent-purple-border bg-portal-accent-purple-bg px-3 py-1.5 text-sm font-medium text-portal-accent-purple-fg shadow-sm transition-all hover:border-[color:var(--portal-standard-accent)] hover:bg-black/5 hover:text-portal-accent-purple-fg dark:hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--portal-standard-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-neutral-950"
            >
              <PlusIcon className="h-4 w-4 text-portal-accent-purple-fg transition-colors group-hover:text-portal-accent-purple-fg" />
              New Environment
            </Link>
          </>
        )}
      />
      <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
        <div className={`flex-1 h-0 overflow-y-auto ${activeTab === 'summary' ? overviewStyles.content : 'pr-4'}`}>
          {environmentsData?.value && environmentsData.value.length > 0 ? (
            <>
              {/* Tabs */}
              <EnvironmentTabs
                activeTab={activeTab}
                onSelectSummary={handleSelectSummary}
                onSelectDetails={() => setActiveTab('details')}
                onSelectGroups={() => setActiveTab('groups')}
              />

              {/* Tab Content */}
              {activeTab === 'summary' && (
                <EnvironmentSummaryTab
                  summaryData={{ ...summaryData, envTypeCounts: summaryData.envTypeCounts as unknown as Record<string, number> }}
                  environmentCountQuery={inventoryQueryResults.environmentCount as React.ComponentProps<typeof EnvironmentSummaryTab>['environmentCountQuery']}
                  ownerCountQuery={inventoryQueryResults.ownerCount as React.ComponentProps<typeof EnvironmentSummaryTab>['ownerCountQuery']}
                  recentResourcesQuery={inventoryQueryResults.recentResources as React.ComponentProps<typeof EnvironmentSummaryTab>['recentResourcesQuery']}
                  tenantInventoryData={tenantInventoryData as React.ComponentProps<typeof EnvironmentSummaryTab>['tenantInventoryData']}
                  environmentsData={environmentsData as React.ComponentProps<typeof EnvironmentSummaryTab>['environmentsData']}
                  envTransient={envTransient as React.ComponentProps<typeof EnvironmentSummaryTab>['envTransient']}
                  formatBytes={formatBytes}
                  onGrantSpnAccess={handleGrantSpnAccess}
                  grantSpnOps={grantSpnOps as React.ComponentProps<typeof EnvironmentSummaryTab>['grantSpnOps']}
                />
              )}
              {/* Environment Details Tab */}
              {activeTab === 'details' && (
              <>
              <EnvironmentDetailsSection
                environments={environmentsData.value}
                envSearch={envSearch}
                envTypeFilter={envTypeFilter}
                sortBy={sortBy}
                viewMode={envViewMode}
                onViewModeChange={setEnvViewMode}
                filteredCount={paginationData.filteredCount}
                totalCount={paginationData.totalCount}
                currentPage={currentPage}
                totalPages={paginationData.totalPages}
                startIndex={paginationData.startIndex}
                endIndex={paginationData.endIndex}
                onEnvSearchChange={setEnvSearch}
                onEnvSearchClear={() => setEnvSearch('')}
                onEnvTypeChange={setEnvTypeFilter}
                onSortByChange={setSortBy}
                onClearFilters={() => {
                  setEnvSearch('')
                  setEnvTypeFilter('all')
                }}
                onPageChange={setCurrentPage}
              >
                <EnvironmentDetailsCards
                  paginatedEnvironments={paginationData.paginatedEnvironments as EnvironmentRecord[]}
                  maxStorageMB={dashboard.maxStorageMB}
                  viewMode={envViewMode}
                  expanded={expanded}
                  storageHistory={storageHistory}
                  envResourceCounts={envResourceCounts}
                  setFlowsModal={setFlowsModal}
                  setAppsModal={setAppsModal}
                  setBotsModal={setBotsModal}
                  setSolutionsModal={setSolutionsModal}
                  setConnectorsModal={setConnectorsModal}
                  setConnectionsModal={setConnectionsModal}
                  setPowerPagesModal={setPowerPagesModal}
                  setTeamsModal={setTeamsModal}
                  envTransient={envTransient}
                  setEnvTransient={setEnvTransient}
                  fetchJson={fetchJson}
                  setTablesModal={setTablesModal}
                  setConversationModal={setConversationModal}
                  fetchConversationTranscripts={fetchConversationTranscripts}
                  setAuditModal={setAuditModal}
                  fetchWithRefresh={fetchWithRefresh}
                  setCodeAppsCspModal={setCodeAppsCspModal}
                  setThreatDetectionModal={setThreatDetectionModal}
                  fetchEnvironmentVariables={(instanceUrl) => fetchEnvironmentVariables(instanceUrl as string)}
                  fetchConnectionReferences={(instanceUrl) => fetchConnectionReferences(instanceUrl ?? null)}
                  setOrgSettingsModal={setOrgSettingsModal}
                  ensureEnvDetails={ensureEnvDetails}
                  getCountsFromInventoryData={(envId) => getCountsFromInventoryData(tenantInventoryData?.data, envId, { appsUnavailable: tenantInventoryData.appsUnavailable })}
                  setEnvResourceCounts={setEnvResourceCounts}
                  toggleExpanded={toggleExpanded}
                  handleGrantSpnAccess={handleGrantSpnAccess}
                  grantSpnOps={grantSpnOps}
                  handleApplyAdminRole={handleApplyAdminRole}
                  applyAdminRoleOps={applyAdminRoleOps}
                  onDeleteClick={(envId, envName) => setDeleteEnvModal({ open: true, environmentId: envId, environmentName: envName })}
                />
              </EnvironmentDetailsSection>
              </>
              )}

              {/* Environment Groups Tab */}
              {activeTab === 'groups' && (
              <EnvironmentGroupsTab />
              )}

            </>
          ) : (
            <EnvironmentEmptyState />
          )}
        </div>
      </div>

      {teamRolesModal && (
        <TeamRolesModal
          isOpen
          onClose={() => setTeamRolesModal(null)}
          team={teamRolesModal.team}
          instanceUrl={teamRolesModal.instanceUrl}
          canEdit={canUpdate(session)}
          readOnlyMessage={getReadOnlyMessage()}
        />
      )}

      <MembersModal
        isOpen={membersModal.open}
        onClose={() => setMembersModal({ open: false, envKey: null, team: null, instanceUrl: null })}
        team={membersModal.team}
        members={membersModal.envKey && membersModal.team?.teamid ? (envTransient[membersModal.envKey]?.members?.[membersModal.team.teamid] || []) : []}
        instanceUrl={membersModal.instanceUrl}
        canEdit={canDelete(session)}
        readOnlyMessage={getReadOnlyMessage()}
        onAddMember={async (systemuserid) => {
          try {
            const envKey = membersModal.envKey
            const teamId = membersModal.team?.teamid
            const instanceUrl = membersModal.instanceUrl
            if (!envKey || !teamId || !instanceUrl) throw new Error('Team context is unavailable.')
            const p = new URLSearchParams({ instanceUrl, teamId })
            const res = await fetch(`/api/power-platform/dataverse/teams/members?${p.toString()}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ systemuserid })
            })
            if (!res.ok) {
              const j = await res.json().catch(() => ({})) as Record<string, unknown>; throw new Error(getStringProperty(j, 'error') || 'Add failed')
            }

            // Best-effort: load the user object so the list can render a name/email.
            let user: SystemUser = { systemuserid }
            try {
              const qp = new URLSearchParams({ instanceUrl, '$select': 'systemuserid,fullname,internalemailaddress', '$top': '1' })
              qp.set('$filter', `systemuserid eq ${systemuserid}`)
              const uRes = await fetch(`/api/power-platform/dataverse/systemusers?${qp.toString()}`)
              const uJson = await uRes.json().catch(() => ({})) as ApiCollectionResponse<SystemUser>
              if (uRes.ok && Array.isArray(uJson?.value) && uJson.value.length) user = uJson.value[0]
            } catch {
              // Best-effort: the member was added; the list falls back to showing the ID only
            }

            setEnvTransient(prev => {
              const prevList = prev[envKey]?.members?.[teamId] || []
              if (prevList.some(x => x.systemuserid === systemuserid)) return prev
              const updated = [user, ...prevList]
              const next = { ...prev, [envKey]: { ...(prev[envKey] || {}), members: { ...(prev[envKey]?.members || {}), [teamId]: updated } } }
              const prevCount = prev[envKey]?.teamCounts?.[teamId]
              if (typeof prevCount === 'number') {
                next[envKey].teamCounts = { ...(prev[envKey]?.teamCounts || {}), [teamId]: prevCount + 1 }
              }
              return next
            })
          } catch (err) {
            showResultDialog({
              type: 'error',
              title: 'Couldn\u2019t add team member',
              message: 'We weren\u2019t able to add this user to the team.',
              details: [{ label: 'Reason', value: err instanceof Error ? err.message : String(err) }],
            })
          }
        }}
        onRemoveMember={async (systemuserid) => {
          try {
            const envKey = membersModal.envKey
            const teamId = membersModal.team?.teamid
            const instanceUrl = membersModal.instanceUrl
            if (!envKey || !teamId || !instanceUrl) throw new Error('Team context is unavailable.')
            const p = new URLSearchParams({ instanceUrl, teamId, systemuserid })
            const res = await fetch(`/api/power-platform/dataverse/teams/members?${p.toString()}`, { method: 'DELETE' })
            if (!res.ok) {
              const j = await res.json() as Record<string, unknown>; throw new Error(getStringProperty(j, 'error') || 'Remove failed')
            }
            setEnvTransient(prev => {
              const prevList = prev[envKey]?.members?.[teamId] || []
              const updated = prevList.filter(x => x.systemuserid !== systemuserid)
              const next = { ...prev, [envKey]: { ...(prev[envKey] || {}), members: { ...(prev[envKey]?.members || {}), [teamId]: updated } } }
              const prevCount = prev[envKey]?.teamCounts?.[teamId]
              if (typeof prevCount === 'number') {
                next[envKey].teamCounts = { ...(prev[envKey]?.teamCounts || {}), [teamId]: Math.max(0, prevCount - 1) }
              }
              return next
            })
          } catch (err) {
            showResultDialog({
              type: 'error',
              title: 'Couldn\u2019t remove team member',
              message: 'We weren\u2019t able to remove this user from the team.',
              details: [{ label: 'Reason', value: err instanceof Error ? err.message : String(err) }],
            })
          }
        }}
      />

      {hasOpenedSolutionsModalRef.current && (
        <SolutionsModal
          open={solutionsModal.open}
          items={solutionsModal.items}
          title={solutionsModal.title}
          instanceUrl={solutionsModal.instanceUrl}
          environmentId={solutionsModal.environmentId}
          environments={environmentsData?.value || []}
          searchTerm={solutionsModal.searchTerm}
          showColPicker={solutionsModal.showColPicker}
          visibleCols={solutionsModal.visibleCols}
          exportingStates={exportingStates}
          analyzingStates={analyzingStates}
          exportMenuOpen={exportMenuOpen}
          onClose={() => setSolutionsModal({ open: false, items: [], title: '', instanceUrl: null, searchTerm: '' })}
          onUpdateModal={(updates) => setSolutionsModal(prev => ({ ...prev, ...updates }))}
          onDeploySolution={handleDeploySolution}
          onAnalyzeSolution={handleAnalyzeSolution}
          onToggleExportMenu={(uniquename) => setExportMenuOpen(prev => ({ ...prev, [uniquename]: !prev[uniquename] }))}
          onCloseExportMenu={(uniquename) => setExportMenuOpen(prev => ({ ...prev, [uniquename]: false }))}
          onManageEnvironmentVariables={() => {
            if (solutionsModal.instanceUrl) {
              void fetchEnvironmentVariables(solutionsModal.instanceUrl)
            }
          }}
        />
      )}
      {/* AI Analysis Results Modal */}
      <AnalysisModal
        isOpen={analysisModal.open}
        onClose={() => setAnalysisModal({ open: false, analysis: '', metadata: null, loading: false, error: null })}
        analysis={analysisModal.analysis}
        metadata={analysisModal.metadata}
        loading={analysisModal.loading}
        error={analysisModal.error}
      />

      {hasOpenedTablesModalRef.current && (
        <TablesModal
          modal={tablesModal as React.ComponentProps<typeof TablesModal>['modal']}
          setModal={setTablesModal as React.ComponentProps<typeof TablesModal>['setModal']}
          setConversationModal={setConversationModal}
          setTableDataModal={setTableDataModal}
          toDataverseApiUrl={toDataverseApiUrl}
          fetchJson={fetchJson}
        />
      )}

      {hasOpenedConversationModalRef.current && (
        <ConversationModal
          isOpen={conversationModal.open}
          onClose={() => setConversationModal({ ...conversationModal, open: false })}
          conversations={conversationModal.items}
          userDisplayNames={userDisplayNames as React.ComponentProps<typeof ConversationModal>['userDisplayNames']}
          fetchUserDisplayName={fetchUserDisplayName}
          isLoading={conversationModal.loading}
          error={conversationModal.error}
          failure={conversationModal.failure}
          onRetry={conversationModal.instanceUrl
            ? () => { void fetchConversationTranscripts(conversationModal.instanceUrl as string) }
            : undefined}
        />
      )}

      <InventoryModal
        modal={inventoryModal as React.ComponentProps<typeof InventoryModal>['modal']}
        setModal={setInventoryModal as React.ComponentProps<typeof InventoryModal>['setModal']}
        inventorySearchTerm={inventorySearchTerm}
        setInventorySearchTerm={setInventorySearchTerm}
        inventorySortBy={inventorySortBy}
        setInventorySortBy={setInventorySortBy}
        inventorySortDir={inventorySortDir}
        setInventorySortDir={(dir) => {
          if (dir === 'asc' || dir === 'desc') setInventorySortDir(dir)
        }}
        inventoryQueryResults={inventoryQueryResults as React.ComponentProps<typeof InventoryModal>['inventoryQueryResults']}
        formatResourceType={formatResourceType}
      />

      <AuditModal
        isOpen={auditModal.open}
        onClose={() => setAuditModal({ open: false, items: [], title: '', loading: false, error: null, instanceUrl: null, nextToken: null })}
        items={auditModal.items}
        title={auditModal.title}
        loading={auditModal.loading}
        error={auditModal.error}
        instanceUrl={auditModal.instanceUrl}
        nextToken={auditModal.nextToken}
      />

      {orgSettingsModal.open && orgSettingsModal.environmentId && <OrganizationSettingsModal
        key={orgSettingsModal.environmentId}
        isOpen={orgSettingsModal.open}
        onClose={() => setOrgSettingsModal({ open: false, envKey: null, environmentId: null, title: '', hasDataverse: false })}
        title={orgSettingsModal.title}
        environmentId={orgSettingsModal.environmentId}
        hasDataverse={orgSettingsModal.hasDataverse}
        orgData={orgSettingsModal.envKey ? envTransient[orgSettingsModal.envKey]?.orgData ?? null : null}
      />}

      <CodeAppsCspModal
        isOpen={codeAppsCspModal.open}
        onClose={() => setCodeAppsCspModal({ open: false, title: '', environmentId: null })}
        title={codeAppsCspModal.title}
        environmentId={codeAppsCspModal.environmentId}
      />

      <ThreatDetectionModal
        isOpen={threatDetectionModal.open}
        onClose={() => setThreatDetectionModal({ open: false, title: '', environmentId: null })}
        title={threatDetectionModal.title}
        environmentId={threatDetectionModal.environmentId}
      />

      <EnvironmentVariablesModal
        isOpen={environmentVariablesModal.open}
        onClose={() => setEnvironmentVariablesModal({ open: false, items: [], title: '', loading: false, error: null, instanceUrl: null })}
        items={environmentVariablesModal.items}
        title={environmentVariablesModal.title}
        loading={environmentVariablesModal.loading}
        error={environmentVariablesModal.error}
        instanceUrl={environmentVariablesModal.instanceUrl}
        onRefresh={() => fetchEnvironmentVariables(environmentVariablesModal.instanceUrl as string)}
      />

      <TableDataModal
        isOpen={tableDataModal.open}
        onClose={() => setTableDataModal({ open: false, items: [], title: '', loading: false, error: null, columns: [], instanceUrl: null, logicalName: null, entitySetName: null, displayName: null })}
        items={tableDataModal.items}
        columns={tableDataModal.columns}
        title={tableDataModal.title}
        loading={tableDataModal.loading}
        error={tableDataModal.error}
        instanceUrl={tableDataModal.instanceUrl}
        logicalName={tableDataModal.logicalName}
        entitySetName={tableDataModal.entitySetName}
        displayName={tableDataModal.displayName}
        onRefresh={() => {
          if (!tableDataModal.instanceUrl || !tableDataModal.logicalName) return
          void loadTableData({
            table: {
              logicalName: tableDataModal.logicalName,
              displayName: tableDataModal.displayName,
              entitySetName: tableDataModal.entitySetName,
            },
            instanceUrl: tableDataModal.instanceUrl,
            toDataverseApiUrl,
            fetchJson,
            setTableDataModal,
          })
        }}
      />

  <BotsModal
        isOpen={botsModal.open}
      onClose={() => setBotsModal({ open: false, items: [], title: '', error: null, environmentId: undefined, instanceUrl: null })}
        bots={botsModal.items}
        title={botsModal.title}
        error={botsModal.error}
        environmentId={botsModal.environmentId ?? undefined}
      instanceUrl={botsModal.instanceUrl ?? undefined}
      />

      {hasOpenedFlowsModalRef.current && (
        <FlowsModal
          open={flowsModal.open}
          items={flowsModal.items}
          title={flowsModal.title}
          loading={flowsModal.loading}
          error={flowsModal.error}
          errorDetails={flowsModal.errorDetails}
          requiresAuth={flowsModal.requiresAuth}
          isDisabledEnvironment={flowsModal.isDisabledEnvironment}
          helpText={flowsModal.helpText}
          environmentId={flowsModal.environmentId ?? undefined}
          connectors={flowsModal.connectors}
          users={flowsModal.users}
          isLegacy={flowsModalView.isLegacy}
          isDesktop={flowsModalView.isDesktop}
          onRefresh={async () => {
            if (!flowsModal.environmentId) return
            await modalLoaders.loadFlowsModal(flowsModal.environmentId, setFlowsModal)
          }}
          searchTerm={flowsSearch}
          sortBy={flowsSortBy}
          sortDir={flowsSortDir}
          onClose={() => setFlowsModal({ open: false, items: [], title: '', loading: false, error: null, requiresAuth: false, environmentId: null, connectors: [], users: {} })}
          onSearchChange={setFlowsSearch}
          onSortChange={(sortBy, sortDir) => { setFlowsSortBy(sortBy); setFlowsSortDir(sortDir); }}
          onFlowClick={(flow) => {
            if (flowsModalView.isDesktop) return
            // Add isLegacy flag to the flow object when selected
            setSelectedFlow({ ...flow, isLegacy: flowsModalView.isLegacy })
          }}
        />
      )}

      {hasOpenedAppsModalRef.current && (
        <AppsModal
          open={appsModal.open}
          items={appsModal.items}
          title={appsModal.title}
          loading={appsModal.loading}
          error={appsModal.error}
          requiresAuth={appsModal.requiresAuth}
          environmentId={appsModal.environmentId}
          instanceUrl={appsModalView.instanceUrl}
          users={appsModal.users}
          typeStatus={appsModal.typeStatus}
          searchTerm={appsSearch}
          sortBy={appsSortBy}
          sortDir={appsSortDir}
          selectedApp={selectedApp}
          connectorsModalItems={connectorsModal.items}
          onClose={() => setAppsModal({ open: false, items: [], title: '', loading: false, error: null, requiresAuth: false, environmentId: null, instanceUrl: null, users: {} } as typeof appsModal)}
          onSearchChange={setAppsSearch}
          onSortChange={(sortBy, sortDir) => { setAppsSortBy(sortBy); setAppsSortDir(sortDir); }}
          onAppSelect={setSelectedApp}
        />
      )}

      {hasOpenedConnectorsModalRef.current && (
        <ConnectorsModal
          open={connectorsModal.open}
          title={connectorsModal.title}
          items={connectorsModal.items}
          loading={connectorsModal.loading}
          error={connectorsModal.error}
          environmentId={connectorsModal.environmentId}
          onClose={() => setConnectorsModal({ open: false, items: [], title: '', loading: false, error: null, environmentId: null })}
          onConnectorClick={(connector, environmentId) => {
            void handleConnectorClick(connector as ConnectorRecord, environmentId)
          }}
        />
      )}

      {hasOpenedConnectionsModalRef.current && (
        <ConnectionsModal
          open={connectionsModal.open}
          title={connectionsModal.title}
          items={connectionsModal.items}
          loading={connectionsModal.loading}
          error={connectionsModal.error}
          environmentId={connectionsModal.environmentId}
          onClose={() => setConnectionsModal({ open: false, items: [], title: '', loading: false, error: null, environmentId: null })}
        />
      )}

      {hasOpenedConnectorDetailsModalRef.current && (
        <ConnectorDetailsModal
          modal={connectorDetailsModal}
          setModal={setConnectorDetailsModal as React.ComponentProps<typeof ConnectorDetailsModal>['setModal']}
        />
      )}

      {hasOpenedPowerPagesModalRef.current && (
        <PowerPagesModal
          modal={powerPagesModal}
          setModal={setPowerPagesModal as React.ComponentProps<typeof PowerPagesModal>['setModal']}
          searchText={powerPagesSearch}
          setSearchText={setPowerPagesSearch}
        />
      )}

      {/* Teams Modal */}
      {hasOpenedTeamsModalRef.current && (
        <TeamsModal
          isOpen={teamsModal.open}
          onClose={() => setTeamsModal({ open: false, envKey: null, instanceUrl: null, items: [], title: '' })}
          teams={teamsModal.items}
          title={teamsModal.title}
          instanceUrl={teamsModal.instanceUrl}
          envKey={teamsModal.envKey}
          teamCounts={teamsModal.envKey ? (envTransient[teamsModal.envKey]?.teamCounts || {}) : {}}
          onOpenMembersModal={openMembersModal}
          onOpenRolesModal={(team, instanceUrl) => setTeamRolesModal({ team, instanceUrl })}
          onTeamsUpdated={(updatedTeams) => {
            setTeamsModal(prev => ({ ...prev, items: updatedTeams }))
          }}
          onTeamDeleted={(teamid) => {
            setEnvTransient(prev => {
              const envKey = teamsModal.envKey
              if (!envKey) return prev
              const next = { ...prev }
              const counts = { ...(prev[envKey]?.teamCounts || {}) }
              if (counts[teamid] !== undefined) delete counts[teamid]
              next[envKey] = { ...(prev[envKey] || {}), teamCounts: counts }
              return next
            })
          }}
        />
      )}

      {/* Flow Diagram Modal */}
      {selectedFlow && (
        <FlowDiagram 
          flow={selectedFlow} 
          onClose={() => setSelectedFlow(null)}
          connectors={flowsModal.connectors || []}
          environmentId={flowsModal.environmentId ?? undefined}
          onViewFlowRuns={async (flow) => {
            setFlowRunsModal({ open: true, items: [], title: `Flow Runs: ${flow.properties?.displayName || flow.name}`, loading: true, error: null, flow })
            try {
              // Use workflowId (UUID) per API documentation:
              // https://learn.microsoft.com/en-us/rest/api/power-platform/powerautomate/flow-runs/list-flow-runs
              const workflowId = getStringProperty(flow, 'workflowId')
              if (!workflowId) {
                setFlowRunsModal(prev => ({ ...prev, loading: false, error: 'Flow workflowId not available' }))
                return
              }
              const environmentId = flowsModal.environmentId
              if (!environmentId) {
                setFlowRunsModal(prev => ({ ...prev, loading: false, error: 'Flow environmentId not available' }))
                return
              }
              const response = await fetch(`/api/power-platform/flow-runs?environmentId=${encodeURIComponent(environmentId)}&workflowId=${encodeURIComponent(workflowId)}`)
              const data = await response.json()
              
              if (!response.ok) {
                setFlowRunsModal(prev => ({ ...prev, loading: false, error: data.error || 'Failed to fetch flow runs' }))
                return
              }
              
              const runs = Array.isArray(data?.value) ? data.value : []
              setFlowRunsModal(prev => ({ ...prev, items: runs, loading: false }))
            } catch (e) {
              setFlowRunsModal(prev => ({ ...prev, loading: false, error: getErrorMessage(e) }))
            }
          }}
        />
      )}

      {/* Flow Runs Modal */}
      <FlowRunsModal
        isOpen={flowRunsModal.open}
        onClose={() => setFlowRunsModal({ ...flowRunsModal, open: false })}
        runs={flowRunsModal.items}
        title={flowRunsModal.title}
        loading={flowRunsModal.loading}
        error={flowRunsModal.error}
      />

      {/* Tenant Apps Modal */}
      {hasOpenedTenantAppsModalRef.current && (
        <TenantAppsModal
          isOpen={tenantAppsModal.open}
          onClose={() => setTenantAppsModal({ open: false, items: [], title: '', loading: false, error: null, environmentId: null })}
          apps={tenantAppsModal.items}
          title={tenantAppsModal.title}
          loading={tenantAppsModal.loading}
          error={tenantAppsModal.error}
        />
      )}

      {/* Delete Environment Modal */}
      <DeleteEnvironmentModal
        isOpen={deleteEnvModal.open}
        environmentId={deleteEnvModal.environmentId}
        environmentName={deleteEnvModal.environmentName}
        onClose={() => setDeleteEnvModal({ open: false, environmentId: null, environmentName: null })}
        onDeleted={() => {
          revalidate()
        }}
      />
    </div>
  )
}
