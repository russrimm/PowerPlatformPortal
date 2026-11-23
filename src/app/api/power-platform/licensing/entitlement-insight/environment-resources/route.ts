import {
  continuationTokenSchema,
  createEntitlementInsightRoute,
  dateRangeSchema,
  entitlementIdSchema,
  environmentIdSchema,
  includeFieldsSchema,
  nextPageSchema,
  orderbyConsumedSchema,
  searchRequestSchema,
} from '../_shared'
import { getEnvironmentResources } from '@/lib/power-platform/entitlementInsight'

export const runtime = 'nodejs'

/**
 * GET /api/power-platform/licensing/entitlement-insight/environment-resources
 *
 * Entitlement Insight — Get Environment Resources.
 * Mirrors `GET https://api.powerplatform.com/licensing/entitlements/{entitlementId}/environments/{environmentId}/resources`.
 *
 * Query params: entitlementId, environmentId, fromDate, toDate (all required),
 * searchRequest, includeFields, orderbyConsumed, continuationToken.
 */
export const GET = createEntitlementInsightRoute({
  schema: dateRangeSchema.extend({
    entitlementId: entitlementIdSchema,
    environmentId: environmentIdSchema,
    searchRequest: searchRequestSchema,
    includeFields: includeFieldsSchema,
    nextPage: nextPageSchema,
    orderbyConsumed: orderbyConsumedSchema,
    continuationToken: continuationTokenSchema,
  }),
  handler: ({ entitlementId, environmentId, ...options }) =>
    getEnvironmentResources(entitlementId, environmentId, options),
  fallback: 'Unable to retrieve environment resources',
  logPrefix: 'Entitlement Insight Environment Resources',
})
