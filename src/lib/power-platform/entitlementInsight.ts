import 'server-only'

import { z } from 'zod'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { authorizeInventoryTenant } from '@/lib/power-platform/inventoryAccess.server'

/**
 * Power Platform Licensing API — Entitlement Insight operations.
 *
 * Six read-only operations that report per-entitlement consumption and
 * license state across a tenant. Unlike the `MCSMessages`-specific helpers in
 * `copilotCreditAllocations.ts` / `copilotCreditGovernance.ts`, every operation
 * here is generic over `entitlementId` (e.g. `MCSMessages` for Copilot
 * Credits, but any entitlement the tenant is licensed for).
 *
 * All reads use the signed-in user's delegated Power Platform API token.
 * Normalize the documented envelopes and the bare collections returned by the
 * service here, rather than teaching each report a different wire format.
 *
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/licensing/entitlement-insight
 */

const API_VERSION = '2024-10-01'
const LICENSING_API_BASE = 'https://api.powerplatform.com/licensing'

/**
 * The unit of measure for an entitlement.
 *
 * The published enum lists only the four values below, but the live API also
 * returns units outside it (`Messages` for `MCSMessages`), so any string is
 * accepted while the documented values still autocomplete.
 */
export type EntitlementUnit = 'NotSpecified' | 'MB' | 'Count' | 'Hour' | (string & {})

/** The license model type. */
export type LicenseModelType = 'NotSpecified' | 'Usl' | 'Capacity' | 'PayGo' | 'TenantLicense'

/** The tier of a license. */
export type LicenseTier = 'NotSpecified' | 'Paid' | 'Trial' | 'Internal'

/** A paged response with a continuation token. */
export interface EntitlementInsightPagedResponse<T> {
  '@odata.count'?: number
  continuationtoken?: string
  /** Query only; replayed against the same fixed endpoint after scope validation. */
  nextPage?: string
  pagingUnsupported?: boolean
  value: T[]
}

/** Per-resource snapshot for a tenant-scoped, all-environments listing. */
export interface TenantEnvironmentResourceSnapshot {
  consumed: number
  environmentId: string
  lastRefreshedDate: string
  metadata: Record<string, unknown> | null
  resourceId: string
  unit: EntitlementUnit
}

export interface EnvironmentResourceEntitlementSnapshot {
  consumed: number
  lastRefreshedDate: string
  metadata: Record<string, unknown> | null
  resourceId: string
  unit: EntitlementUnit
}

export interface EnvironmentEntitlementSnapshot {
  resources: EnvironmentResourceEntitlementSnapshot[]
}

export interface TenantEntitlementLicense {
  entitled: number
  licenseId: string
  licenseQuantity: number
  licenseStatus: string
  licenseTier: LicenseTier
  productName: string
  skuId: string
}

export interface TenantEntitlementLicenseTrend {
  date: string
  licenseModelType: LicenseModelType
  licenses: TenantEntitlementLicense[]
}

export interface TenantCapacityConsumptionSnapshot {
  asOfDate: string
  consumed: number
  environmentId: string
  metadata: Record<string, unknown> | null
  resourceId: string
  tenantId: string
  unit: string
}

/** The list of resources associated with the tenant (used by the by-user read). */
export interface TenantResourceModel {
  resources: TenantCapacityConsumptionSnapshot[]
}

export interface TenantCapacityConsumptionUserSnapshot {
  asOfDate: string
  consumed: number
  environmentId: string
  metadata: Record<string, unknown> | null
  tenantId: string
  unit: string
  userId: string
}

/** The list of users associated with the tenant (used by the tenant-users and by-resource reads). */
export interface TenantUserModel {
  users: TenantCapacityConsumptionUserSnapshot[]
}

export class EntitlementInsightError extends Error {
  readonly status: number
  readonly upstreamBody: string

  constructor(status: number, upstreamBody: string) {
    super(upstreamBody || `Power Platform Entitlement Insight API returned HTTP ${status}`)
    this.name = 'EntitlementInsightError'
    this.status = status
    this.upstreamBody = upstreamBody
  }
}

const snapshotSchema = z.looseObject({
  consumed: z.number(),
  metadata: z.record(z.string(), z.unknown()).nullish().transform(value => value ?? null),
  unit: z.string(),
  asOfDate: z.string().nullish(),
  lastRefreshedDate: z.string().nullish(),
})
const resourceSchema = snapshotSchema.extend({
  resourceId: z.string().min(1),
  environmentId: z.string().nullish(),
  tenantId: z.string().nullish(),
})
const userSchema = snapshotSchema.extend({
  userId: z.string().min(1),
  environmentId: z.string().nullish(),
  tenantId: z.string().nullish(),
})
const licenseTrendSchema = z.looseObject({
  date: z.string(),
  licenseModelType: z.enum(['NotSpecified', 'Usl', 'Capacity', 'PayGo', 'TenantLicense']),
  licenses: z.array(z.looseObject({
    entitled: z.number(),
    licenseId: z.string(),
    licenseQuantity: z.number(),
    licenseStatus: z.string(),
    licenseTier: z.enum(['NotSpecified', 'Paid', 'Trial', 'Internal']),
    productName: z.string(),
    skuId: z.string(),
  })),
})

function invalidResponse(): never {
  throw new EntitlementInsightError(502, 'Invalid Entitlement Insight response')
}

function parseSnapshot<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) invalidResponse()
  return parsed.data
}

function pageEntries(payload: unknown, collection: 'resources' | 'users' | 'licenses'): unknown[] {
  if (Array.isArray(payload)) return payload
  if (isRecord(payload)) {
    if (Array.isArray(payload.value)) return payload.value
    if (Array.isArray(payload[collection])) return [payload]
  }
  return invalidResponse()
}

function collectionEntries(entries: unknown[], collection: 'resources' | 'users'): unknown[] {
  return entries.flatMap((entry) => {
    if (!isRecord(entry)) return invalidResponse()
    if (!(collection in entry)) return [entry]
    const children = entry[collection]
    if (!Array.isArray(children)) return invalidResponse()
    const { [collection]: _children, ...context } = entry
    return children.map(child => {
      if (!isRecord(child)) return invalidResponse()
      return { ...context, ...child }
    })
  })
}

function resourceSnapshot(value: unknown, environmentId = ''): TenantCapacityConsumptionSnapshot & EnvironmentResourceEntitlementSnapshot {
  const row = parseSnapshot(resourceSchema, value)
  return {
    ...row,
    environmentId: row.environmentId ?? environmentId,
    tenantId: row.tenantId ?? '',
    asOfDate: row.asOfDate ?? row.lastRefreshedDate ?? '',
    lastRefreshedDate: row.lastRefreshedDate ?? row.asOfDate ?? '',
  }
}

function userSnapshot(value: unknown): TenantCapacityConsumptionUserSnapshot {
  const row = parseSnapshot(userSchema, value)
  return {
    ...row,
    environmentId: row.environmentId ?? '',
    tenantId: row.tenantId ?? '',
    asOfDate: row.asOfDate ?? row.lastRefreshedDate ?? '',
  }
}

function validateNextPage(next: URL, requestUrl: URL, status = 502): void {
  const invalid = (): never => { throw new EntitlementInsightError(status, 'Invalid report continuation') }
  if (next.origin !== requestUrl.origin || next.pathname !== requestUrl.pathname ||
      next.username || next.password || next.hash) return invalid()
  const pagingKeys = new Set(['continuationtoken', '$skiptoken', '$skip'])
  for (const [key, value] of requestUrl.searchParams) {
    if (pagingKeys.has(key.toLowerCase())) continue
    if (next.searchParams.getAll(key).length !== 1 || next.searchParams.get(key) !== value) return invalid()
  }
  for (const key of next.searchParams.keys()) {
    if (!pagingKeys.has(key.toLowerCase()) && !requestUrl.searchParams.has(key)) return invalid()
    if (next.searchParams.getAll(key).length !== 1) return invalid()
  }
}

async function licensingRequest<T>(
  path: string,
  params: URLSearchParams,
  collection: 'resources' | 'users' | 'licenses',
  normalize: (entries: unknown[]) => T[],
  nextPage?: string
): Promise<EntitlementInsightPagedResponse<T>> {
  await authorizeInventoryTenant()
  const url = new URL(`${LICENSING_API_BASE}${path}?${params.toString()}`)
  if (nextPage) {
    const next = new URL(url)
    next.search = nextPage
    validateNextPage(next, url, 400)
    url.search = next.search
  }
  const token = await getPowerPlatformTokenForUser()
  const response = await fetch(url.toString(), {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  })

  if (response.status === 204) {
    // Five operations explicitly document No Content; tolerate it consistently.
    return { value: [] }
  }

  if (!response.ok) {
    throw new EntitlementInsightError(response.status, await response.text())
  }

  const payload: unknown = await response.json()
  const result: EntitlementInsightPagedResponse<T> = {
    value: normalize(pageEntries(payload, collection)),
  }
  const body = isRecord(payload) ? payload : {}
  const nextLink = body['@odata.nextLink']
  // The documented contract uses a body token. Header/camelCase variants are
  // defensive compatibility only, not a requirement of the Power Platform API.
  const cursor = body.continuationtoken ?? body.continuationToken ?? response.headers.get('continuationtoken')
  if (nextLink) {
    if (typeof nextLink !== 'string') return invalidResponse()
    const next = new URL(nextLink, url)
    validateNextPage(next, url)
    if (next.href === url.href) return invalidResponse()
    result.nextPage = next.search
  } else if (cursor !== undefined && cursor !== null && cursor !== '') {
    if (typeof cursor !== 'string') return invalidResponse()
    if (collection === 'licenses') {
      // License trends document nextLink, but no token submission parameter.
      result.pagingUnsupported = true
    } else {
      if (cursor === params.get('continuationtoken') || cursor === params.get('continuationToken')) return invalidResponse()
      result.continuationtoken = cursor
    }
  }
  if (isRecord(payload) && typeof payload['@odata.count'] === 'number') {
    result['@odata.count'] = payload['@odata.count']
  }
  return result
}

/** Shared date-range query parameters every Entitlement Insight operation requires. */
export interface DateRange {
  fromDate: string
  toDate: string
}

interface PageOptions {
  continuationToken?: string
  nextPage?: string
}

function baseParams(range: DateRange): URLSearchParams {
  return new URLSearchParams({
    'api-version': API_VERSION,
    fromDate: range.fromDate,
    toDate: range.toDate,
  })
}

export interface TenantResourcesAcrossEnvironmentsOptions extends DateRange, PageOptions {
  pageSize?: number
  includeFields?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Get Tenant Resources Across Environments.
 * `GET /licensing/entitlements/{entitlementId}/resources`
 */
export async function getTenantResourcesAcrossEnvironments(
  entitlementId: string,
  options: TenantResourcesAcrossEnvironmentsOptions
): Promise<EntitlementInsightPagedResponse<TenantEnvironmentResourceSnapshot>> {
  const params = baseParams(options)
  if (options.pageSize !== undefined) params.set('pageSize', String(options.pageSize))
  if (options.includeFields) params.set('includeFields', options.includeFields)
  if (options.continuationToken) params.set('continuationToken', options.continuationToken)

  return licensingRequest(
    `/entitlements/${encodeURIComponent(entitlementId)}/resources`, params, 'resources',
    entries => collectionEntries(entries, 'resources').map(row => resourceSnapshot(row)),
    options.nextPage
  )
}

export interface EnvironmentResourcesOptions extends DateRange, PageOptions {
  searchRequest?: string
  includeFields?: string
  orderbyConsumed?: string
}

/**
 * Get Environment Resources.
 * `GET /licensing/entitlements/{entitlementId}/environments/{environmentId}/resources`
 */
export async function getEnvironmentResources(
  entitlementId: string,
  environmentId: string,
  options: EnvironmentResourcesOptions
): Promise<EntitlementInsightPagedResponse<EnvironmentEntitlementSnapshot>> {
  const params = baseParams(options)
  if (options.searchRequest) params.set('searchRequest', options.searchRequest)
  if (options.includeFields) params.set('includeFields', options.includeFields)
  if (options.orderbyConsumed) params.set('orderbyConsumed', options.orderbyConsumed)
  if (options.continuationToken) params.set('continuationToken', options.continuationToken)

  return licensingRequest(
    `/entitlements/${encodeURIComponent(entitlementId)}/environments/${encodeURIComponent(environmentId)}/resources`,
    params, 'resources',
    entries => [{ resources: collectionEntries(entries, 'resources').map(row => resourceSnapshot(row, environmentId)) }],
    options.nextPage
  )
}

export interface TenantLicenseTrendsOptions extends DateRange {
  top?: number
  filter?: string
  nextPage?: string
}

/**
 * Get Tenant License Trends.
 * `GET /licensing/entitlements/{entitlementId}/licenses`
 */
export async function getTenantLicenseTrends(
  entitlementId: string,
  options: TenantLicenseTrendsOptions
): Promise<EntitlementInsightPagedResponse<TenantEntitlementLicenseTrend>> {
  const params = baseParams(options)
  if (options.top !== undefined) params.set('$top', String(options.top))
  if (options.filter) params.set('$filter', options.filter)

  return licensingRequest(
    `/entitlements/${encodeURIComponent(entitlementId)}/licenses`, params, 'licenses',
    entries => entries.map(row => parseSnapshot(licenseTrendSchema, row)),
    options.nextPage
  )
}

export interface TenantUsersOptions extends DateRange, PageOptions {
  pageSize?: number
  searchRequest?: string
  orderbyConsumed?: string
}

/**
 * Get Tenant Users.
 * `GET /licensing/entitlements/{entitlementId}/users`
 */
export async function getTenantUsers(
  entitlementId: string,
  options: TenantUsersOptions
): Promise<EntitlementInsightPagedResponse<TenantUserModel>> {
  const params = baseParams(options)
  if (options.pageSize !== undefined) params.set('pageSize', String(options.pageSize))
  if (options.searchRequest) params.set('searchRequest', options.searchRequest)
  if (options.orderbyConsumed) params.set('orderbyConsumed', options.orderbyConsumed)
  if (options.continuationToken) params.set('continuationToken', options.continuationToken)

  return licensingRequest(
    `/entitlements/${encodeURIComponent(entitlementId)}/users`, params, 'users',
    entries => [{ users: collectionEntries(entries, 'users').map(userSnapshot) }],
    options.nextPage
  )
}

export interface TenantResourceConsumptionByUserOptions extends DateRange, PageOptions {
  pageSize?: number
  searchRequest?: string
}

/**
 * Get Tenant Resource Consumption By User.
 * `GET /licensing/entitlements/{entitlementId}/users/{userId}/resources`
 */
export async function getTenantResourceConsumptionByUser(
  entitlementId: string,
  userId: string,
  options: TenantResourceConsumptionByUserOptions
): Promise<EntitlementInsightPagedResponse<TenantResourceModel>> {
  const params = baseParams(options)
  if (options.pageSize !== undefined) params.set('pageSize', String(options.pageSize))
  if (options.searchRequest) params.set('searchRequest', options.searchRequest)
  if (options.continuationToken) params.set('continuationToken', options.continuationToken)

  return licensingRequest(
    `/entitlements/${encodeURIComponent(entitlementId)}/users/${encodeURIComponent(userId)}/resources`,
    params, 'resources',
    entries => [{ resources: collectionEntries(entries, 'resources').map(row => resourceSnapshot(row)) }],
    options.nextPage
  )
}

export interface TenantUserConsumptionByResourceOptions extends DateRange, PageOptions {
  pageSize?: number
  searchRequest?: string
}

/**
 * Get Tenant User Consumption By Resource.
 * `GET /licensing/entitlements/{entitlementId}/resources/{resourceId}/users`
 */
export async function getTenantUserConsumptionByResource(
  entitlementId: string,
  resourceId: string,
  options: TenantUserConsumptionByResourceOptions
): Promise<EntitlementInsightPagedResponse<TenantUserModel>> {
  const params = baseParams(options)
  if (options.pageSize !== undefined) params.set('pageSize', String(options.pageSize))
  if (options.searchRequest) params.set('searchRequest', options.searchRequest)
  if (options.continuationToken) params.set('continuationToken', options.continuationToken)

  return licensingRequest(
    `/entitlements/${encodeURIComponent(entitlementId)}/resources/${encodeURIComponent(resourceId)}/users`,
    params, 'users',
    entries => [{ users: collectionEntries(entries, 'users').map(userSnapshot) }],
    options.nextPage
  )
}
