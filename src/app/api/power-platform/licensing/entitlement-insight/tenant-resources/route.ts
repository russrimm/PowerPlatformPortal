import {
  continuationTokenSchema,
  createEntitlementInsightRoute,
  dateRangeSchema,
  entitlementIdSchema,
  includeFieldsSchema,
  nextPageSchema,
  pageSizeSchema,
} from '../_shared'
import { getTenantResourcesAcrossEnvironments } from '@/lib/power-platform/entitlementInsight'

export const runtime = 'nodejs'

/**
 * GET /api/power-platform/licensing/entitlement-insight/tenant-resources
 *
 * Entitlement Insight — Get Tenant Resources Across Environments.
 * Mirrors `GET https://api.powerplatform.com/licensing/entitlements/{entitlementId}/resources`.
 *
 * Query params: entitlementId, fromDate, toDate (all required), pageSize, includeFields, continuationToken.
 */
export const GET = createEntitlementInsightRoute({
  schema: dateRangeSchema.extend({
    entitlementId: entitlementIdSchema,
    pageSize: pageSizeSchema,
    includeFields: includeFieldsSchema,
    nextPage: nextPageSchema,
    continuationToken: continuationTokenSchema,
  }),
  handler: (data) => getTenantResourcesAcrossEnvironments(data.entitlementId, data),
  fallback: 'Unable to retrieve tenant resources across environments',
  logPrefix: 'Entitlement Insight Tenant Resources',
})
