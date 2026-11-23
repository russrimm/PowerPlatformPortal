import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

import { UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'
import { COPILOT_CREDITS_ENTITLEMENT_ID } from '@/lib/power-platform/copilotCreditAllocations'
import {
  EntitlementInsightError,
  getEnvironmentResources,
  getTenantResourcesAcrossEnvironments,
} from '@/lib/power-platform/entitlementInsight'
import { PowerPlatformEnvironmentIdSchema } from '@/lib/schemas/power-platform-admin'
import { authorizeInventoryTenant } from '@/lib/power-platform/inventoryAccess.server'

export const runtime = 'nodejs'

/**
 * GET /api/power-platform/licensing/copilot-credits?environmentId=...&fromDate=...&toDate=...
 *
 * Retrieve Copilot Studio resource metadata with billed and non-billed copilot credits.
 *
 * Backed by the documented Power Platform Licensing "Entitlement Insight" API
 * (`https://api.powerplatform.com/licensing/entitlements/MCSMessages/...`) —
 * see `@/lib/power-platform/entitlementInsight.ts`. This replaced the
 * undocumented `licensing.powerplatform.microsoft.com/v2.0` endpoint this
 * route used previously, which required a delegated token for a first-party-only
 * resource (`1c2909a7-6432-4263-a70d-929a3c1f9ee5`) that a customer app
 * registration can never be granted consent for — every call was terminal with
 * `AADSTS65001`. The Entitlement Insight API uses the same `api.powerplatform.com`
 * scope as the rest of this app's Power Platform licensing routes.
 *
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/licensing/entitlement-insight
 *
 * Query Parameters:
 * - environmentId: Optional environment ID. Scopes to one environment (uses "Get Environment Resources");
 *   omitted, queries the whole tenant (uses "Get Tenant Resources Across Environments"). Accepts both
 *   the bare-GUID form and the `Default-<tenantGuid>` form the default environment uses.
 * - fromDate/toDate: Optional. Accepted in MM-dd-yyyy format from the UI, converted to yyyy-MM-dd.
 * - searchRequest: Optional passthrough filter, forwarded to the upstream API as-is.
 *
 * Response shape (kept stable for the existing UI):
 * `{ resources: [...], value: { resources }, fromDate, toDate, environmentId, apiVersion, totalResources }`
 *
 * Per-resource `metadata` is a free-form object; the API docs describe it only
 * as "additional metadata such as Feature, ProductName and nonBillableConsumed
 * for MCSMessages" with no fixed casing, so friendly fields (name/product/
 * feature/non-billed credits) are read defensively across a few plausible key
 * spellings and fall back to the resource ID when metadata doesn't carry a name.
 */

const MAX_PAGES = 500
const MAX_SEARCH_REQUEST_LENGTH = 500

interface NormalizedCreditResource {
  environmentId: string
  resourceId: string
  name: string
  product: string
  feature: string
  billedCopilotCredits: number
  /** Null when the resource metadata does not report a non-billable figure. */
  nonBilledCopilotCredits: number | null
  asOfDate: string
}

function readMetadataString(
  metadata: Record<string, unknown> | null | undefined,
  keys: string[]
): string {
  if (!metadata) return ''
  for (const key of keys) {
    const value = metadata[key]
    if (typeof value === 'string' && value) return value
  }
  return ''
}

function readMetadataNumber(
  metadata: Record<string, unknown> | null | undefined,
  keys: string[]
): number | null {
  if (!metadata) return null
  for (const key of keys) {
    const value = metadata[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return null
}

function normalize(
  environmentId: string,
  resourceId: string,
  consumed: number,
  lastRefreshedDate: string,
  metadata: Record<string, unknown> | null
): NormalizedCreditResource {
  const name = readMetadataString(metadata, ['ResourceName', 'resourceName', 'Name', 'name']) || resourceId
  return {
    environmentId,
    resourceId,
    name,
    product: readMetadataString(metadata, ['ProductName', 'productName']),
    feature: readMetadataString(metadata, ['Feature', 'FeatureName', 'feature', 'featureName']),
    billedCopilotCredits: consumed,
    nonBilledCopilotCredits: readMetadataNumber(metadata, [
      'nonBillableConsumed',
      'NonBillableConsumed',
      'NonBillableQuantity',
      'nonBillableQuantity',
    ]),
    asOfDate: lastRefreshedDate,
  }
}

async function collectTenantResources(fromDate: string, toDate: string): Promise<NormalizedCreditResource[]> {
  const all: NormalizedCreditResource[] = []
  let continuationToken: string | undefined
  let nextPage: string | undefined
  let page = 0

  do {
    const response = await getTenantResourcesAcrossEnvironments(COPILOT_CREDITS_ENTITLEMENT_ID, {
      fromDate,
      toDate,
      pageSize: 5000,
      includeFields: 'users,tags,asOfDate',
      continuationToken,
      nextPage,
    })
    for (const item of response.value ?? []) {
      all.push(normalize(item.environmentId, item.resourceId, item.consumed, item.lastRefreshedDate, item.metadata))
    }
    continuationToken = response.continuationtoken || undefined
    nextPage = response.nextPage
    page += 1
  } while ((continuationToken || nextPage) && page < MAX_PAGES)
  if (continuationToken || nextPage) throw new EntitlementInsightError(502, 'Copilot Credits report exceeded its page limit')

  return all
}

async function collectEnvironmentResources(
  environmentId: string,
  fromDate: string,
  toDate: string,
  searchRequest?: string
): Promise<NormalizedCreditResource[]> {
  const all: NormalizedCreditResource[] = []
  let continuationToken: string | undefined
  let nextPage: string | undefined
  let page = 0

  do {
    const response = await getEnvironmentResources(COPILOT_CREDITS_ENTITLEMENT_ID, environmentId, {
      fromDate,
      toDate,
      searchRequest,
      includeFields: 'users,tags,asOfDate',
      continuationToken,
      nextPage,
    })
    for (const snapshot of response.value ?? []) {
      for (const resource of snapshot.resources ?? []) {
        all.push(normalize(environmentId, resource.resourceId, resource.consumed, resource.lastRefreshedDate, resource.metadata))
      }
    }
    continuationToken = response.continuationtoken || undefined
    nextPage = response.nextPage
    page += 1
  } while ((continuationToken || nextPage) && page < MAX_PAGES)
  if (continuationToken || nextPage) throw new EntitlementInsightError(502, 'Copilot Credits report exceeded its page limit')

  return all
}

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(request.url)
    await authorizeInventoryTenant(searchParams.get('tenant') ?? undefined)

    // The default environment's ID is `Default-<tenantGuid>`, not a bare GUID,
    // so validate against the shared path-segment schema rather than GUID_RE —
    // the latter rejected the one environment every tenant has.
    const rawEnvironmentId = searchParams.get('environmentId')
    let environmentId: string | null = null
    if (rawEnvironmentId) {
      const parsedEnvironmentId = PowerPlatformEnvironmentIdSchema.safeParse(rawEnvironmentId)
      if (!parsedEnvironmentId.success) {
        return NextResponse.json({ error: 'Invalid environment ID' }, { status: 400 })
      }
      environmentId = parsedEnvironmentId.data
    }

    const fromDateInput = searchParams.get('fromDate') || getFirstDayOfMonth()
    const toDateInput = searchParams.get('toDate') || getTodayDate()
    const fromDate = convertToApiDateFormat(fromDateInput)
    const toDate = convertToApiDateFormat(toDateInput)
    if (!fromDate || !toDate || fromDate > toDate) {
      return NextResponse.json(
        { error: 'Use valid fromDate and toDate values (MM-dd-yyyy or yyyy-MM-dd) with fromDate on or before toDate.' },
        { status: 400 }
      )
    }

    const searchRequestParam = searchParams.get('searchRequest')
    const searchRequest = searchRequestParam?.trim() || undefined
    if (searchRequest && searchRequest.length > MAX_SEARCH_REQUEST_LENGTH) {
      return NextResponse.json({ error: 'searchRequest is too long' }, { status: 400 })
    }

    logger.debug('[Copilot Credits API] Date range:', fromDateInput, 'to', toDateInput, '-> API format:', fromDate, 'to', toDate)
    if (environmentId) {
      logger.debug('[Copilot Credits API] Fetching for specific environment:', environmentId)
    } else {
      logger.debug('[Copilot Credits API] Fetching tenant-wide data')
    }

    const resources = environmentId
      ? await collectEnvironmentResources(environmentId, fromDate, toDate, searchRequest)
      : await collectTenantResources(fromDate, toDate)

    logger.debug('[Copilot Credits API] Retrieved', resources.length, 'resources')

    return NextResponse.json({
      resources,
      value: {
        resources,
      },
      fromDate: fromDateInput,
      toDate: toDateInput,
      environmentId,
      apiVersion: '2024-10-01',
      totalResources: resources.length,
      source: 'EntitlementInsight',
      deprecated: true,
      note: 'Resource entitlement snapshots, not a FeatureDetailsPerResource export. Missing nonbillable metadata is unreported.',
    })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to fetch credits data',
      logPrefix: '[Copilot Credits API]',
    })
  }
}

/**
 * Get the first day of the current month in MM-dd-yyyy format
 */
function getFirstDayOfMonth(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const year = now.getFullYear()
  return `${month}-01-${year}`
}

/**
 * Get today's date in MM-dd-yyyy format
 */
function getTodayDate(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  const year = now.getFullYear()
  return `${month}-${day}-${year}`
}

/**
 * Convert a `MM-dd-yyyy` or `yyyy-MM-dd` date to the API's `yyyy-MM-dd` format.
 * Returns null when the value is not a real calendar date.
 */
function convertToApiDateFormat(value: string): string | null {
  const mmddyyyy = /^(\d{2})-(\d{2})-(\d{4})$/.exec(value)
  const candidate = mmddyyyy ? `${mmddyyyy[3]}-${mmddyyyy[1]}-${mmddyyyy[2]}` : value
  return z.iso.date().safeParse(candidate).success ? candidate : null
}
