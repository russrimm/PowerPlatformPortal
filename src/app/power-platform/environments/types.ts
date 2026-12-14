import type React from 'react'

export interface EnvironmentCapacity {
  capacityType: string
  actualConsumption: number
  ratedConsumption?: number
  capacityUnit: string
}

export interface LinkedEnvironmentMetadata {
  instanceUrl?: string
  instanceApiUrl?: string
  resourceId?: string
  domainName?: string
  organizationId?: string
  securityGroupId?: string
  version?: string
}

export interface EnvironmentProperties {
  displayName: string
  environmentSku: string
  databaseType?: string
  isDefault?: boolean
  azureRegion?: string
  geo?: string
  location?: string
  provisioningState?: string
  retentionPeriod?: string
  capacity?: EnvironmentCapacity[]
  linkedEnvironmentMetadata?: LinkedEnvironmentMetadata
  instanceApiUrl?: string
  states?: {
    management?: { id: string }
    runtime?: { id?: string }
  }
  governanceConfiguration?: {
    protectionLevel?: string
    settings?: {
      extendedSettings?: Record<string, unknown>
    }
  }
  isEarlyAccess?: boolean
  securityGroupId?: string
  [key: string]: unknown
}

export interface EnvironmentRecord {
  id: string
  name: string
  displayName?: string
  properties: EnvironmentProperties
}

export interface EnvironmentsData {
  value?: EnvironmentRecord[]
}

export interface ResourceCounts {
  canvasApps?: number
  modelDrivenApps?: number
  codeApps?: number
  managedApps?: number
  appBuilderApps?: number
  otherApps?: number
  /** Every Power Apps type. Undefined when the app query failed (see appCountsUnavailable). */
  totalApps?: number
  /** The Power Apps count query failed, so app counts are unknown, not zero. */
  appCountsUnavailable?: boolean
  agents?: number
  flows?: number
  desktopFlows?: number
  powerPages?: number
}

export interface StorageHistoryPoint {
  date: string
  database: number | null
  log: number | null
  file: number | null
}

export type StorageHistory = Record<string, StorageHistoryPoint[] | undefined>

export interface OperationFeedback {
  loading: boolean
  error: string | null
  success: string | null
  requiresSignout?: boolean
}

export interface BackupInfo {
  id?: string
  label?: string
  backupPointDateTime?: string
  backupExpiryDateTime?: string
  createdBy?: {
    displayName?: string
  }
}

export interface DataverseOrg {
  sqlaccessgroupid?: string
  sqlaccessgroupname?: string
  version?: string
  accessDenied?: boolean
  reason?: string
  [key: string]: unknown
}

export interface DataverseTeam {
  teamid: string
  name?: string
  description?: string
  teamtype?: number
  modifiedon?: string
  _adminuser?: {
    fullname?: string
    email?: string
  }
  [key: string]: unknown
}

export interface DataverseTeamWithCount extends DataverseTeam {
  _cnt: number
}

export interface BusinessUnit {
  businessunitid: string
  name?: string
}

export interface SystemUser {
  systemuserid: string
  fullname?: string
  internalemailaddress?: string
  title?: string
}

export interface AzureGroup {
  id: string
  displayName?: string
  groupTypes?: string[]
  securityEnabled?: boolean
}

export type TeamCounts = Record<string, number | undefined>

export interface EnvironmentTransient {
  detailsLoaded?: boolean
  detail?: EnvironmentRecord & {
    environmentManagementSettings?: Record<string, unknown>
  }
  environmentManagementSettings?: Record<string, unknown> | null
  orgData?: DataverseOrg | null
  teamCounts?: TeamCounts
  members?: Record<string, SystemUser[] | undefined>
}

export type EnvTransientState = Record<string, EnvironmentTransient>
export type ExpandedState = Record<string, boolean>
export type EnvResourceCountsState = Record<string, ResourceCounts | undefined>
export type UserDisplayNames = Record<string, string | null>
export type CopyFeedback = Record<string, string>
export type ExportingStates = Record<string, Record<string, unknown>>
export type ExportMenuOpenState = Record<string, boolean>
export type AnalyzingStates = Record<string, boolean>

export interface InventoryResourceItem {
  envId?: string
  friendlyName?: string
  environmentId?: string
  ownerId?: string
  resourceType?: string
  type?: string
  resourceCount?: number
  [key: string]: unknown
}

export interface InventoryQueryResult<T = InventoryResourceItem[]> {
  loading: boolean
  data: T | null
  error: string | null
}

export interface InventoryQueryResults {
  environmentCount: InventoryQueryResult
  ownerCount: InventoryQueryResult
  recentResources: InventoryQueryResult
  flowStates?: InventoryQueryResult
}

export interface TenantInventoryData {
  loading: boolean
  data: InventoryResourceItem[] | null
  error: string | null
  /** The Power Apps count query failed, so app counts are unknown, not zero. */
  appsUnavailable?: boolean
}

export interface ApiCollectionResponse<T> {
  value?: T[]
  data?: T[]
  count?: number
  next?: string | null
  error?: string
  message?: string
  requiresAuth?: boolean
  code?: string
  details?: {
    error?: {
      code?: string
      message?: string
    }
  }
  [key: string]: unknown
}

export interface ModalState<T = unknown> {
  open: boolean
  items: T[]
  title: string
  loading?: boolean
  error?: string | null
}

export type StateSetter<T> = React.Dispatch<React.SetStateAction<T>>
export type ViewMode = 'card' | 'list'
export type ActiveEnvironmentTab = 'summary' | 'details' | 'groups'
export type SortDirection = 'asc' | 'desc'

export function getErrorMessage(error: unknown, fallback = 'An unexpected error occurred'): string {
  return error instanceof Error ? error.message : (typeof error === 'string' ? error : fallback)
}

export function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function getStringProperty(value: unknown, property: string): string | undefined {
  if (!isObjectRecord(value)) return undefined
  const propertyValue = value[property]
  return typeof propertyValue === 'string' ? propertyValue : undefined
}

export function getStringFieldFromRecord(value: Record<string, unknown>, property: string): string | undefined {
  const propertyValue = value[property]
  return typeof propertyValue === 'string' ? propertyValue : undefined
}
