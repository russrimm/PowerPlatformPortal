import {
  continuationTokenSchema,
  createEntitlementInsightRoute,
  dateRangeSchema,
  entitlementIdSchema,
  nextPageSchema,
  pageSizeSchema,
  resourceIdSchema,
  searchRequestSchema,
} from '../_shared'
import { getTenantUserConsumptionByResource } from '@/lib/power-platform/entitlementInsight'

export const runtime = 'nodejs'

/**
 * GET /api/power-platform/licensing/entitlement-insight/resource-users
 *
 * Entitlement Insight — Get Tenant User Consumption By Resource.
 * Mirrors `GET https://api.powerplatform.com/licensing/entitlements/{entitlementId}/resources/{resourceId}/users`.
 *
 * Query params: entitlementId, resourceId, fromDate, toDate (all required),
 * pageSize, searchRequest, continuationToken.
 */
export const GET = createEntitlementInsightRoute({
  schema: dateRangeSchema.extend({
    entitlementId: entitlementIdSchema,
    nextPage: nextPageSchema,
    resourceId: resourceIdSchema,
    pageSize: pageSizeSchema,
    searchRequest: searchRequestSchema,
    continuationToken: continuationTokenSchema,
  }),
  handler: ({ entitlementId, resourceId, ...options }) =>
    getTenantUserConsumptionByResource(entitlementId, resourceId, options),
  fallback: 'Unable to retrieve user consumption for this resource',
  logPrefix: 'Entitlement Insight Resource Users',
})
