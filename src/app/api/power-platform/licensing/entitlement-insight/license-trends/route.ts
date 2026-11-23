import {
  createEntitlementInsightRoute,
  dateRangeSchema,
  entitlementIdSchema,
  filterSchema,
  nextPageSchema,
  topSchema,
} from '../_shared'
import { getTenantLicenseTrends } from '@/lib/power-platform/entitlementInsight'

export const runtime = 'nodejs'

/**
 * GET /api/power-platform/licensing/entitlement-insight/license-trends
 *
 * Entitlement Insight — Get Tenant License Trends.
 * Mirrors `GET https://api.powerplatform.com/licensing/entitlements/{entitlementId}/licenses`.
 *
 * Query params: entitlementId, fromDate, toDate (all required), $top (as `top`), $filter (as `filter`).
 */
export const GET = createEntitlementInsightRoute({
  schema: dateRangeSchema.extend({
    entitlementId: entitlementIdSchema,
    top: topSchema,
    filter: filterSchema,
    nextPage: nextPageSchema,
  }),
  handler: ({ entitlementId, ...options }) => getTenantLicenseTrends(entitlementId, options),
  fallback: 'Unable to retrieve tenant license trends',
  logPrefix: 'Entitlement Insight License Trends',
})
