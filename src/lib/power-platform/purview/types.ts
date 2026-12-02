/**
 * Client-safe types for the Microsoft Purview feature. Nothing here imports
 * server code, so pages and the server share one contract.
 */

/** Tenant-level endpoint: Data Map and scanning for the tenant account, and every Unified Catalog API. */
export const PURVIEW_TENANT_HOST = 'api.purview-service.microsoft.com'

export type PurviewTabId = 'overview' | 'datamap' | 'assets' | 'glossary' | 'catalog' | 'governance'

export const SECTION_IDS = [
  'collections',
  'datasources',
  'scans',
  'scanning',
  'assets',
  'typedefs',
  'glossary',
  'policies',
  'devops',
  'workflows',
  'shares',
  'domains',
  'dataProducts',
  'terms',
  'cdes',
  'okrs',
  'catalogPolicies',
  'dataAssets',
  'health',
] as const

export type PurviewSectionId = (typeof SECTION_IDS)[number]

/**
 * Outcome of one section. `consent_required` is deliberately absent: a missing
 * delegated grant fails the whole request (HTTP 401, consentRequired) because
 * every section uses the same Purview token.
 */
export type SectionStatus = 'available' | 'empty' | 'no_access' | 'not_provisioned' | 'unavailable'

export type ColumnType = 'text' | 'number' | 'date' | 'percent' | 'list'

export interface SectionColumn {
  key: string
  label: string
  type?: ColumnType
  /** Marks the column that names the row. */
  primary?: boolean
}

export type CellValue = string | number | boolean | null | string[]
export type SectionRow = { id: string } & Record<string, CellValue>

export interface SectionPayload {
  section: PurviewSectionId
  status: SectionStatus
  generatedAt: string
  columns: SectionColumn[]
  rows: SectionRow[]
  /** Upstream total when the API reports one. */
  total: number | null
  /** True when more records exist upstream than are listed. */
  truncated: boolean
  /** Plain-language context: why a section is not available, or what a result does not cover. */
  note: string | null
  /** Short Purview error code (for example `Unauthorized`), never a message body. */
  errorCode: string | null
  httpStatus: number | null
  summary: Array<{ label: string; value: string }>
}

export type PurviewAccountSource = 'tenant' | 'resource_graph' | 'manual'

export interface PurviewAccountRef {
  /** `tenant` or the account host name; the only account identifier the server accepts. */
  key: string
  kind: 'tenant' | 'account'
  name: string
  host: string
  source: PurviewAccountSource
  location: string | null
  sku: string | null
  provisioningState: string | null
  publicNetworkAccess: string | null
  privateEndpoints: number | null
}

export interface AccountsPayload {
  generatedAt: string
  accounts: PurviewAccountRef[]
  discovery: {
    status: 'ok' | 'no_access' | 'unavailable'
    note: string
    /** True when more accounts exist than are listed. */
    truncated: boolean
  }
}

export const SEARCH_LIMITS = { defaultLimit: 25, maxLimit: 50, maxOffset: 1000 } as const

export interface SearchFilters {
  entityType?: string
  assetType?: string
  classification?: string
  label?: string
  term?: string
  collectionId?: string
}

export interface SearchResultRow {
  guid: string
  name: string
  entityType: string | null
  assetType: string | null
  qualifiedName: string | null
  description: string | null
  classifications: string[]
  terms: string[]
  owner: string | null
  collectionId: string | null
  updated: string | null
  powerPlatformRelated: boolean
}

export interface SearchPayload {
  status: SectionStatus
  generatedAt: string
  rows: SearchResultRow[]
  total: number | null
  approximate: boolean
  hasMore: boolean
  offset: number
  note: string | null
  errorCode: string | null
  httpStatus: number | null
}

export interface LineageNode {
  guid: string
  name: string
  typeName: string | null
  qualifiedName: string | null
  status: string | null
  classifications: string[]
  isBase: boolean
}

export interface LineageEdge {
  from: string
  to: string
}

export const LINEAGE_DIRECTIONS = ['INPUT', 'OUTPUT', 'BOTH'] as const
export type LineageDirection = (typeof LINEAGE_DIRECTIONS)[number]
export const LINEAGE_LIMITS = { defaultDepth: 3, maxDepth: 5, width: 6, maxNodes: 200 } as const

export interface LineagePayload {
  status: SectionStatus
  generatedAt: string
  baseGuid: string
  direction: LineageDirection
  nodes: LineageNode[]
  edges: LineageEdge[]
  truncated: boolean
  note: string | null
  errorCode: string | null
  httpStatus: number | null
}
