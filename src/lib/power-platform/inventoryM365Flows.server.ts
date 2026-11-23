import 'server-only'

import { z } from 'zod'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { fetchWithRetry } from '@/lib/graphFetch'
import { logger } from '@/lib/logger'
import { INVENTORY_QUERY_URL, LAST_USED_JOIN_CLAUSE } from '@/lib/power-platform-inventory-api'
import { authorizeInventoryTenant } from './inventoryAccess.server'
import { inventoryResultTruncatedSchema } from './inventoryReportContracts'
import { inventoryLiteral, inventoryWhere } from './inventoryQuery'

export class M365FlowReportError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly clientDetail: string,
    readonly upstreamStatus?: number,
  ) { super(message) }
}

const pageSchema = z.object({
  data: z.array(z.record(z.string(), z.unknown())).max(100),
  count: z.number().int().nonnegative().optional(),
  totalRecords: z.number().int().nonnegative().optional(),
  skipToken: z.string().min(1).max(32768).nullish().or(z.literal('')),
  resultTruncated: inventoryResultTruncatedSchema.optional(),
})
const fields = [
  'name', 'tenantId', 'location', 'displayName = properties.displayName',
  'createdAt = properties.createdAt', 'lastModifiedAt = properties.lastModifiedAt',
  'environmentId = properties.environmentId', 'workflowEntityId = properties.workflowEntityId',
  'ownerGuid', 'ownerName = ownerDisplayName', 'trigger = properties.trigger',
  'triggerOperation = properties.triggerOperation', 'lastUsed',
]
const columns = fields.map(field => field.split(' = ')[0])

function invalidPage(): never {
  throw new M365FlowReportError(502, 'inventory_invalid_response', 'Microsoft returned an invalid workflow agent flow report.',
    'No report data was accepted. Retry the report; if this persists, contact your administrator.')
}

async function upstreamError(response: Response): Promise<never> {
  const diagnostic = await response.text()
  const status = response.status
  if (/\bAADSTS(?:50076|50079)\b/i.test(diagnostic)) {
    throw new M365FlowReportError(401, 'inventory_mfa_required', 'Microsoft requires multifactor authentication (MFA) to read this inventory.',
      'Complete an interactive Azure portal sign-in with MFA using the same account in the intended tenant, then sign out and sign back in to this portal and retry the report. The inventory service needs an Azure Resource Manager token. If this continues, ask your administrator to review the tenant Conditional Access requirements; do not disable MFA.',
      status)
  }
  // S2S33107 is emitted by Resource Query's downstream exchange, not by KQL.
  // It does not establish that the user lacks a directory role.
  if (/\bS2S33107\b|failed to (?:acquire|get) OBO token|PFT exchange/i.test(diagnostic)) {
    throw new M365FlowReportError(401, 'inventory_delegated_exchange_failed',
      'Microsoft could not complete the inventory delegated token exchange.',
      'Sign out and sign back in to the intended tenant, then retry. If this persists, ask your administrator to check delegated Power Platform consent, tenant sign-in policies, and the Microsoft inventory service token exchange. This error does not by itself prove a missing administrator role.',
      status)
  }
  if (status === 401) {
    throw new M365FlowReportError(401, 'inventory_reauthentication_required', 'Microsoft rejected the inventory sign-in.',
      'Sign out and sign back in to the intended tenant. Ask your administrator to verify delegated Power Platform consent if the error continues.', status)
  }
  if (status === 403) {
    throw new M365FlowReportError(403, 'inventory_forbidden', 'Inventory access was denied in the selected tenant.',
      'Ask your administrator to verify your active Power Platform Administrator, Dynamics 365 Administrator, or Global Administrator role (including PIM activation), delegated Power Platform consent, and tenant policies. Then sign out and sign back in. App-only authentication is not supported.', status)
  }
  if (status === 429) {
    throw new M365FlowReportError(429, 'inventory_throttled', 'Microsoft is throttling inventory requests.',
      'Wait before retrying this report. Previously loaded pages are not a complete inventory.', status)
  }
  throw new M365FlowReportError(status >= 500 ? 502 : 400, 'inventory_query_failed',
    status >= 500 ? 'Microsoft inventory is currently unavailable.' : 'Microsoft rejected the workflow agent flow query.',
    'Retry the report. If the error persists, ask your administrator to investigate the Microsoft Power Platform inventory API. No empty result has been substituted.', status)
}

export async function getM365AgentFlowsPage(options: { tenant?: string; skipToken?: string; signal?: AbortSignal }) {
  const { tenantId } = await authorizeInventoryTenant(options.tenant)
  let token: string
  try {
    token = await getPowerPlatformTokenForUser()
  } catch (error) {
    if (!isDelegatedAuthRequiredError(error)) throw error
    throw new M365FlowReportError(401,
      error.reason === 'consent_required' ? 'inventory_consent_required'
        : error.reason === 'obo_failed' ? 'inventory_delegated_exchange_failed' : 'inventory_reauthentication_required',
      'Delegated Power Platform authentication is required.',
      error.reason === 'consent_required'
        ? 'Ask your administrator to verify delegated Power Platform consent for ResourceQuery.Resources.Read in the selected tenant, then sign out and sign back in.'
        : 'Sign out and sign back in to the intended tenant. Ask your administrator to verify delegated Power Platform consent if the error continues.')
  }
  const tenantClause = inventoryWhere('tenantId', '=~', [inventoryLiteral(tenantId)])
  const query = {
    TableName: 'PowerPlatformResources',
    Options: { Top: 100, ...(options.skipToken ? { SkipToken: options.skipToken } : {}) },
    Clauses: [
      tenantClause,
      inventoryWhere('type', '==', [inventoryLiteral('microsoft.powerautomate/m365agentflows')]),
      {
        ...LAST_USED_JOIN_CLAUSE,
        RightTable: {
          ...LAST_USED_JOIN_CLAUSE.RightTable,
          Clauses: [tenantClause, ...LAST_USED_JOIN_CLAUSE.RightTable.Clauses],
        },
      },
      { $type: 'extend', FieldName: 'ownerGuid', Expression: 'coalesce(tostring(properties["owner"]["id"]), tostring(properties.ownerId))' },
      { $type: 'extend', FieldName: 'ownerDisplayName', Expression: 'coalesce(tostring(properties["owner"]["displayName"]), tostring(properties["owner"]["userPrincipalName"]), tostring(properties["owner"]["email"]))' },
      { $type: 'project', FieldList: fields },
      { $type: 'orderby', FieldNamesAscDesc: { 'tostring(createdAt)': 'desc', name: 'asc' } },
    ],
  }
  let response: Response
  try {
    response = await fetchWithRetry(INVENTORY_QUERY_URL, {
      method: 'POST', cache: 'no-store', redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(90_000), ...(options.signal ? [options.signal] : [])]),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(query),
    }, { maxAttempts: 2, timeoutMs: 20_000, maxResponseBytes: 10 * 1024 * 1024, label: 'Workflow agent flow inventory' })
  } catch (error) {
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError' || /^Request timed out after \d+ms:/.test(error.message))) {
      throw new M365FlowReportError(504, 'inventory_timeout', 'The workflow agent flow inventory request timed out.',
        'Retry this page. No successful empty result has been substituted.')
    }
    logger.warn('[Inventory Report] Workflow agent flow transport failed', { errorName: error instanceof Error ? error.name : 'Unknown' })
    throw new M365FlowReportError(502, 'inventory_transport_failed', 'The Microsoft inventory service could not be reached.',
      'Check service availability and retry this page. No successful empty result has been substituted.')
  }
  if (!response.ok) return upstreamError(response)

  let json: unknown
  try { json = await response.json() } catch (error) {
    if (error instanceof SyntaxError) invalidPage()
    throw error
  }
  const parsed = pageSchema.safeParse(json)
  if (!parsed.success) invalidPage()
  const page = parsed.data
  const skipToken = page.skipToken || null
  if (skipToken && skipToken === options.skipToken) invalidPage()
  const data = page.data.map(row => {
    if (typeof row.tenantId !== 'string' || row.tenantId.toLowerCase() !== tenantId.toLowerCase()
      || typeof row.name !== 'string' || !row.name.trim()) invalidPage()
    return Object.fromEntries(columns.filter(column => Object.hasOwn(row, column)).map(column => [column, row[column]]))
  })
  if (page.count !== undefined && page.count !== data.length) invalidPage()
  const resultTruncated = !!skipToken || page.resultTruncated === true
  logger.debug('[Inventory Report] Workflow agent flows page received', { count: data.length, hasMore: !!skipToken })
  return {
    data, count: data.length, ...(page.totalRecords !== undefined ? { totalRecords: page.totalRecords } : {}),
    skipToken, pageSize: 100, hasMore: !!skipToken, resultTruncated,
    ...(resultTruncated && !skipToken ? { warning: 'Microsoft truncated this report without a continuation token. These results are incomplete; retry the report.' } : {}),
  }
}
