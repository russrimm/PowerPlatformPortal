import {
  continuationTokenSchema,
  createEntitlementInsightRoute,
  dateRangeSchema,
  entitlementIdSchema,
  nextPageSchema,
  orderbyConsumedSchema,
  pageSizeSchema,
  searchRequestSchema,
} from '../_shared'
import { getTenantUsers } from '@/lib/power-platform/entitlementInsight'

export const runtime = 'nodejs'

/**
 * GET /api/power-platform/licensing/entitlement-insight/tenant-users
 *
 * Entitlement Insight — Get Tenant Users.
 * Mirrors `GET https://api.powerplatform.com/licensing/entitlements/{entitlementId}/users`.
 *
 * Query params: entitlementId, fromDate, toDate (all required), pageSize,
 * searchRequest, orderbyConsumed, continuationToken.
 */
export const GET = createEntitlementInsightRoute({
  schema: dateRangeSchema.extend({
    entitlementId: entitlementIdSchema,
    nextPage: nextPageSchema,
    pageSize: pageSizeSchema,
    searchRequest: searchRequestSchema,
    orderbyConsumed: orderbyConsumedSchema,
    continuationToken: continuationTokenSchema,
  }),
  handler: ({ entitlementId, ...options }) => getTenantUsers(entitlementId, options),
  fallback: 'Unable to retrieve tenant users',
  logPrefix: 'Entitlement Insight Tenant Users',
})
