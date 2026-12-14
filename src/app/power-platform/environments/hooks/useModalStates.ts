/**
 * Custom hook for managing all modal states in the Power Platform Environments page
 */

import { useState } from 'react'
import type { AccessFailure } from '@/lib/accessState'
import type { SolutionAnalysisResponse } from '@/lib/power-platform/solution-analysis/types'
import type { PowerAppTypeStatus } from '@/lib/power-platform/powerAppKinds'

export interface FlowCounts {
  [envId: string]: number | undefined
}

export interface ModalState {
  open: boolean
  items: any[]
  title: string
  loading?: boolean
  error?: string | null
}

export interface MembersModalState {
  open: boolean
  envKey: string | null
  team: any
  instanceUrl: string | null
}

export interface BotsModalState {
  open: boolean
  items: any[]
  title: string
  error: string | null
  environmentId?: string | null
  instanceUrl?: string | null
}

export interface SolutionsModalState {
  open: boolean
  items: any[]
  title: string
  instanceUrl: string | null
  environmentId?: string | null
  searchTerm: string
  showColPicker?: boolean
  visibleCols?: Record<string, boolean>
}

export interface AnalysisModalState {
  open: boolean
  analysis: string
  metadata: SolutionAnalysisResponse['metadata'] | null
  loading: boolean
  error: string | null
}

export interface TeamsModalState {
  open: boolean
  envKey: string | null
  instanceUrl: string | null
  items: any[]
  title: string
  page?: number
  pageSize?: number
}

export interface TablesModalState {
  open: boolean
  items: any[]
  title: string
  visibleCols: Record<string, boolean>
  showColPicker: boolean
  instanceUrl: string | null
  searchText?: string
}

export interface FlowsModalState {
  open: boolean
  items: any[]
  title: string
  loading: boolean
  error: string | null
  requiresAuth: boolean
  environmentId: string | null
  connectors: any[]
  users: Record<string, any>
  errorDetails?: string
  helpText?: string
  isDisabledEnvironment?: boolean
}

export interface FlowRunsModalState {
  open: boolean
  items: any[]
  title: string
  loading: boolean
  error: string | null
  flow: any
}

export interface AppsModalState {
  open: boolean
  items: any[]
  title: string
  loading: boolean
  error: string | null
  requiresAuth: boolean
  environmentId: string | null
  users: Record<string, any>
  typeStatus?: PowerAppTypeStatus[]
}

export interface ConnectorsModalState {
  open: boolean
  items: any[]
  title: string
  loading: boolean
  error: string | null
  environmentId: string | null
}

export interface ConnectionsModalState {
  open: boolean
  items: any[]
  title: string
  loading: boolean
  error: string | null
  environmentId: string | null
}

export interface PowerPagesModalState {
  open: boolean
  items: any[]
  title: string
  loading: boolean
  error: string | null
  environmentId: string | null
}

export interface ConversationModalState {
  open: boolean
  items: any[]
  title: string
  loading: boolean
  error: string | null
  /** Status and body of the failed request, so the modal can name the cause. Absent when the load did not fail. */
  failure?: AccessFailure | null
  instanceUrl: string | null
}

export interface TableDataModalState {
  open: boolean
  items: any[]
  title: string
  loading: boolean
  error: string | null
  columns: any[]
  instanceUrl?: string | null
  logicalName?: string | null
  entitySetName?: string | null
  displayName?: string | null
}

export interface AuditModalState {
  open: boolean
  items: any[]
  title: string
  loading: boolean
  error: string | null
  instanceUrl: string | null
  nextToken: string | null
}

export interface InventoryModalState {
  open: boolean
  data: any
  title: string
  loading: boolean
  error: string | null
  view: string
}

export interface ConnectorDetailsModalState {
  open: boolean
  connector: any
  details: any
  loading: boolean
  error: string | null
}

export interface TenantAppsModalState {
  open: boolean
  items: any[]
  title: string
  loading: boolean
  error: string | null
  environmentId: string | null
}

export interface EnvironmentVariablesModalState {
  open: boolean
  items: any[]
  title: string
  loading: boolean
  error: string | null
  instanceUrl: string | null
}

export function useModalStates() {
  const [membersModal, setMembersModal] = useState<MembersModalState>({ 
    open: false, 
    envKey: null, 
    team: null, 
    instanceUrl: null 
  })
  
  const [botsModal, setBotsModal] = useState<BotsModalState>({ 
    open: false, 
    items: [], 
    title: '', 
    error: null,
    instanceUrl: null
  })
  
  const [solutionsModal, setSolutionsModal] = useState<SolutionsModalState>({ 
    open: false, 
    items: [], 
    title: '', 
    instanceUrl: null, 
    searchTerm: '' 
  })
  
  const [analysisModal, setAnalysisModal] = useState<AnalysisModalState>({ 
    open: false, 
    analysis: '', 
    metadata: null, 
    loading: false, 
    error: null 
  })
  
  const [teamsModal, setTeamsModal] = useState<TeamsModalState>({ 
    open: false, 
    envKey: null, 
    instanceUrl: null, 
    items: [], 
    title: '' 
  })
  
  const [tablesModal, setTablesModal] = useState<TablesModalState>({ 
    open: false, 
    items: [], 
    title: '', 
    visibleCols: {}, 
    showColPicker: false, 
    instanceUrl: null 
  })
  
  const [flowsModal, setFlowsModal] = useState<FlowsModalState>({ 
    open: false, 
    items: [], 
    title: '', 
    loading: false, 
    error: null, 
    requiresAuth: false, 
    environmentId: null, 
    connectors: [], 
    users: {} 
  })
  
  const [flowRunsModal, setFlowRunsModal] = useState<FlowRunsModalState>({ 
    open: false, 
    items: [], 
    title: '', 
    loading: false, 
    error: null, 
    flow: null 
  })
  
  const [appsModal, setAppsModal] = useState<AppsModalState>({ 
    open: false, 
    items: [], 
    title: '', 
    loading: false, 
    error: null, 
    requiresAuth: false, 
    environmentId: null, 
    users: {} 
  })
  
  const [connectorsModal, setConnectorsModal] = useState<ConnectorsModalState>({ 
    open: false, 
    items: [], 
    title: '', 
    loading: false, 
    error: null, 
    environmentId: null 
  })

  const [connectionsModal, setConnectionsModal] = useState<ConnectionsModalState>({
    open: false,
    items: [],
    title: '',
    loading: false,
    error: null,
    environmentId: null,
  })
  
  const [powerPagesModal, setPowerPagesModal] = useState<PowerPagesModalState>({ 
    open: false, 
    items: [], 
    title: '', 
    loading: false, 
    error: null, 
    environmentId: null 
  })
  
  const [conversationModal, setConversationModal] = useState<ConversationModalState>({ 
    open: false, 
    items: [], 
    title: '', 
    loading: false, 
    error: null, 
    instanceUrl: null 
  })
  
  const [tableDataModal, setTableDataModal] = useState<TableDataModalState>({ 
    open: false, 
    items: [], 
    title: '', 
    loading: false, 
    error: null, 
    columns: [],
    instanceUrl: null,
    logicalName: null,
    entitySetName: null,
    displayName: null
  })
  
  const [auditModal, setAuditModal] = useState<AuditModalState>({ 
    open: false, 
    items: [], 
    title: '', 
    loading: false, 
    error: null, 
    instanceUrl: null,
    nextToken: null
  })
  
  const [inventoryModal, setInventoryModal] = useState<InventoryModalState>({ 
    open: false, 
    data: null, 
    title: '', 
    loading: false, 
    error: null, 
    view: 'summary' 
  })
  
  const [connectorDetailsModal, setConnectorDetailsModal] = useState<ConnectorDetailsModalState>({ 
    open: false, 
    connector: null, 
    details: null, 
    loading: false, 
    error: null 
  })
  
  const [tenantAppsModal, setTenantAppsModal] = useState<TenantAppsModalState>({
    open: false,
    items: [],
    title: '',
    loading: false,
    error: null,
    environmentId: null
  })

  const [environmentVariablesModal, setEnvironmentVariablesModal] = useState<EnvironmentVariablesModalState>({
    open: false,
    items: [],
    title: '',
    loading: false,
    error: null,
    instanceUrl: null
  })

  return {
    membersModal,
    setMembersModal,
    botsModal,
    setBotsModal,
    solutionsModal,
    setSolutionsModal,
    analysisModal,
    setAnalysisModal,
    teamsModal,
    setTeamsModal,
    tablesModal,
    setTablesModal,
    flowsModal,
    setFlowsModal,
    flowRunsModal,
    setFlowRunsModal,
    appsModal,
    setAppsModal,
    connectorsModal,
    setConnectorsModal,
    connectionsModal,
    setConnectionsModal,
    powerPagesModal,
    setPowerPagesModal,
    conversationModal,
    setConversationModal,
    tableDataModal,
    setTableDataModal,
    auditModal,
    setAuditModal,
    inventoryModal,
    setInventoryModal,
    connectorDetailsModal,
    setConnectorDetailsModal,
    tenantAppsModal,
    setTenantAppsModal,
    environmentVariablesModal,
    setEnvironmentVariablesModal
  }
}
