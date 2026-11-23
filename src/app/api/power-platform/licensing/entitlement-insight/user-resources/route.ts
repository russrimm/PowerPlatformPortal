import {
  continuationTokenSchema,
  createEntitlementInsightRoute,
  dateRangeSchema,
  entitlementIdSchema,
  nextPageSchema,
  pageSizeSchema,
  searchRequestSchema,
  userIdSchema,
} from '../_shared'
import { getTenantResourceConsumptionByUser } from '@/lib/power-platform/entitlementInsight'

export const runtime = 'nodejs'

/**
 * GET /api/power-platform/licensing/entitlement-insight/user-resources
 *
 * Entitlement Insight — Get Tenant Resource Consumption By User.
 * Mirrors `GET https://api.powerplatform.com/licensing/entitlements/{entitlementId}/users/{userId}/resources`.
 *
 * Query params: entitlementId, userId, fromDate, toDate (all required),
 * pageSize, searchRequest, continuationToken.
 */
export const GET = createEntitlementInsightRoute({
  schema: dateRangeSchema.extend({
    entitlementId: entitlementIdSchema,
    nextPage: nextPageSchema,
    userId: userIdSchema,
    pageSize: pageSizeSchema,
    searchRequest: searchRequestSchema,
    continuationToken: continuationTokenSchema,
  }),
  handler: ({ entitlementId, userId, ...options }) =>
    getTenantResourceConsumptionByUser(entitlementId, userId, options),
  fallback: 'Unable to retrieve resource consumption for this user',
  logPrefix: 'Entitlement Insight User Resources',
})
