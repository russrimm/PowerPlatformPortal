import 'server-only'

import { z } from 'zod'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { INVENTORY_QUERY_URL } from '@/lib/power-platform-inventory-api'
import { inventoryLiteral as literal } from './inventoryQuery'
import { authorizeInventoryTenant } from './inventoryAccess.server'
import { inventoryResultTruncatedSchema } from './inventoryReportContracts'
import type { InventoryRelationship, InventoryRelationshipReport, RelationshipFilters } from './inventoryRelationships'

const ENVIRONMENT = 'microsoft.powerplatform/environments'
const GROUP = 'microsoft.powerplatform/environmentgroups'
const RULE = `${GROUP}/rules`
const PAGE_SIZE = 1000
const MAX_PAGES = 5

class RelationshipError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

function where(FieldName: string, Operator: string, Values: string[]) {
  return { $type: 'where', FieldName, Operator, Values }
}

function project(FieldList: string[]) {
  return { $type: 'project', FieldList }
}

function tenantFilter(tenantId: string) {
  return where('tenantId', '=~', [literal(tenantId)])
}

function join(resourceType: string, tenantId: string, fields: string[], left: string, right: string) {
  return {
    $type: 'join',
    JoinKind: 'leftouter',
    LeftColumnName: left,
    RightColumnName: right,
    RightTable: {
      TableName: 'PowerPlatformResources',
      Clauses: [tenantFilter(tenantId), where('type', '=~', [literal(resourceType)]), project(fields)],
    },
  }
}

export function buildRelationshipQuery(tenantId: string, filters: RelationshipFilters) {
  const category = filters.scenario === 'direct-line' ? 'Agents'
    : filters.scenario === 'owner-connections' ? 'Flows' : filters.category
  const categories: Record<RelationshipFilters['category'], string> = {
    All: `(type startswith "microsoft.powerapps/" or type startswith "microsoft.powerautomate/" or type =~ "${ENVIRONMENT}" or type =~ "microsoft.copilotstudio/agents")`,
    Apps: '(type startswith "microsoft.powerapps/")',
    Flows: '(type startswith "microsoft.powerautomate/")',
    Agents: '(type =~ "microsoft.copilotstudio/agents")',
    Environments: `(type =~ "${ENVIRONMENT}")`,
  }
  const clauses: Record<string, unknown>[] = [
    tenantFilter(tenantId),
    where(categories[category], '==', ['true']),
  ]
  if (filters.scenario === 'owner-connections') {
    clauses.push(where('type', 'in~', [
      '"microsoft.powerautomate/cloudflows"', '"microsoft.powerautomate/agentflows"',
      '"microsoft.powerautomate/m365agentflows"',
    ]))
  }
  if (filters.asset) {
    const value = literal(filters.asset)
    clauses.push(where(`(name =~ ${value} or id =~ ${value} or tostring(parse_json(properties).displayName) =~ ${value})`, '==', ['true']))
  }
  clauses.push(
    project([
      'tenantId', 'assetId = name', 'assetArmId = id',
      'assetName = tostring(parse_json(properties).displayName)', 'assetType = type',
      `environmentId = iff(type =~ "${ENVIRONMENT}", name, tostring(parse_json(properties).environmentId))`,
    ]),
    {
      $type: 'extend', FieldName: 'assetEnvironmentKey',
      Expression: 'strcat(tostring(tenantId), "|", environmentId)',
    },
    join(ENVIRONMENT, tenantId, [
      'environmentKey = strcat(tostring(tenantId), "|", name)',
      'resolvedEnvironmentId = name',
      'environmentName = tostring(parse_json(properties).displayName)',
      'environmentType = tostring(parse_json(properties).environmentType)',
      'environmentIsManaged = tobool(parse_json(properties).isManaged)',
      'environmentGroupId = tostring(parse_json(properties).environmentGroupId)',
      'environmentGroupKey = strcat(tostring(tenantId), "|", tostring(parse_json(properties).environmentGroupId))',
    ], 'assetEnvironmentKey', 'environmentKey'),
    join(GROUP, tenantId, [
      'groupKey = strcat(tostring(tenantId), "|", name)', 'resolvedGroupId = name',
      'environmentGroupName = tostring(parse_json(properties).displayName)',
    ], 'environmentGroupKey', 'groupKey'),
    // The structured API supports count/argmax, not make_list. Retrieve flat
    // rule rows and group them only after bounded continuation has completed.
    join(RULE, tenantId, [
      'ruleGroupKey = strcat(tostring(tenantId), "|", tostring(parse_json(properties).environmentGroupId))',
      'ruleId = id', 'ruleName = name', 'ruleProperties = parse_json(properties)',
    ], 'environmentGroupKey', 'ruleGroupKey'),
    // Apply scenario predicates before the provider paginates, so unrelated
    // rules cannot consume the bounded report's entire row budget.
    ...(filters.scenario === 'all' ? [] : [
      where('ruleName', '=~', [literal(filters.scenario === 'direct-line'
        ? 'CopilotChannelPublishSettings' : 'FlowAutomationRestrictions_Flow')]),
      where('tobool(ruleProperties.enabled)', '==', ['true']),
      where(filters.scenario === 'direct-line'
        ? 'tobool(ruleProperties.configuration.AllowAgentPublishToDirectLines)'
        : 'tobool(ruleProperties.configuration.FlowConnectionsMustBelongToOwner)', '==', ['true']),
    ]),
    { $type: 'orderby', FieldNamesAscDesc: { assetArmId: 'asc', ruleId: 'asc' } },
    project([
      'tenantId', 'assetId', 'assetArmId', 'assetName', 'assetType', 'environmentId',
      'resolvedEnvironmentId', 'environmentName', 'environmentType', 'environmentIsManaged',
      'environmentGroupId', 'resolvedGroupId', 'environmentGroupName', 'ruleId', 'ruleName', 'ruleProperties',
    ]),
  )
  return { TableName: 'PowerPlatformResources', Clauses: clauses }
}

const optionalText = z.string().nullish()
const bool = z.union([z.boolean(), z.literal(0), z.literal(1), z.string(), z.null()])
  .transform(value => value === true || value === 1 || (typeof value === 'string' && value.toLowerCase() === 'true')
    ? true : value === false || value === 0 || (typeof value === 'string' && value.toLowerCase() === 'false')
      ? false : null)

const rowSchema = z.object({
  tenantId: z.string().min(1), assetId: z.string().min(1), assetArmId: z.string().min(1),
  assetName: optionalText, assetType: z.string().min(1),
  environmentId: optionalText, resolvedEnvironmentId: optionalText, environmentName: optionalText,
  environmentType: optionalText, environmentIsManaged: bool.optional(),
  environmentGroupId: optionalText, resolvedGroupId: optionalText, environmentGroupName: optionalText,
  ruleId: optionalText, ruleName: optionalText, ruleProperties: z.unknown(),
})
const pageSchema = z.object({
  data: z.array(rowSchema).max(PAGE_SIZE),
  skipToken: z.string().max(32768).nullish(),
  resultTruncated: inventoryResultTruncatedSchema.optional(),
})
const rulePropertiesSchema = z.object({
  enabled: bool.optional(),
  ruleSetVersion: z.union([z.string(), z.number().finite()]).nullish().transform(value => value == null ? null : String(value)),
  policyId: optionalText,
  lastModified: optionalText, clusterCategory: optionalText, configuration: z.unknown(),
})

function dynamicObject(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    throw new RelationshipError(502, 'Invalid inventory rule metadata.')
  }
}

const text = (value: string | null | undefined) => value || null

export async function getInventoryRelationships(
  filters: RelationshipFilters, requestSignal?: AbortSignal, requestedTenantId?: string,
): Promise<InventoryRelationshipReport> {
  const { tenantId } = await authorizeInventoryTenant(requestedTenantId)
  const token = await getPowerPlatformTokenForUser()
  const query = buildRelationshipQuery(tenantId, filters)
  const assets = new Map<string, InventoryRelationship>()
  const ruleIds = new Map<string, Set<string>>()
  const seenTokens = new Set<string>()
  const signal = AbortSignal.any([AbortSignal.timeout(90_000), ...(requestSignal ? [requestSignal] : [])])
  let cursor: string | null = null
  let truncated = false
  for (let index = 0; index < MAX_PAGES; index++) {
    const response = await fetch(INVENTORY_QUERY_URL, {
      method: 'POST', cache: 'no-store', redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...query, Options: { Top: PAGE_SIZE, ...(cursor ? { SkipToken: cursor } : {}) } }),
    })
    if (!response.ok) {
      throw new RelationshipError(response.status, 'Inventory relationship query failed.')
    }
    const parsed = pageSchema.safeParse(await response.json())
    if (!parsed.success) throw new RelationshipError(502, 'Invalid inventory relationship response.')
    const page = parsed.data
    for (const row of page.data) {
      if (row.tenantId.toLowerCase() !== tenantId.toLowerCase()) {
        throw new RelationshipError(502, 'Inventory response did not match the authorized tenant.')
      }
      if ((row.resolvedEnvironmentId && row.resolvedEnvironmentId !== row.environmentId) ||
          (row.resolvedGroupId && row.resolvedGroupId !== row.environmentGroupId)) {
        throw new RelationshipError(502, 'Inventory relationship identifiers did not match.')
      }
      const key = JSON.stringify([row.tenantId, row.assetArmId])
      let asset = assets.get(key)
      if (asset && (asset.environmentId !== text(row.environmentId) || asset.environmentGroupId !== text(row.environmentGroupId))) {
        throw new RelationshipError(502, 'Inventory relationships changed during pagination. Run the report again.')
      }
      if (!asset) {
        asset = {
          tenantId: row.tenantId, assetId: row.assetId, assetArmId: row.assetArmId,
          assetName: text(row.assetName), assetType: row.assetType,
          environmentId: text(row.environmentId), environmentName: text(row.environmentName),
          environmentResolved: !!row.resolvedEnvironmentId, environmentType: text(row.environmentType),
          environmentIsManaged: row.environmentIsManaged ?? null,
          environmentGroupId: text(row.environmentGroupId), environmentGroupName: text(row.environmentGroupName),
          groupResolved: !!row.resolvedGroupId, rules: [],
        }
        assets.set(key, asset)
        ruleIds.set(key, new Set())
      }
      if (!row.ruleId && !row.ruleName) continue
      if (!row.ruleId || !row.ruleName) throw new RelationshipError(502, 'Invalid inventory rule identity.')
      const properties = rulePropertiesSchema.safeParse(dynamicObject(row.ruleProperties))
      if (!properties.success) throw new RelationshipError(502, 'Invalid inventory rule metadata.')
      const rule = properties.data
      if (filters.includeDisabled === 'false') {
        if (rule.enabled !== true) continue
      }
      if (ruleIds.get(key)?.has(row.ruleId)) continue
      ruleIds.get(key)?.add(row.ruleId)
      asset.rules.push({
        id: row.ruleId, name: row.ruleName, enabled: rule.enabled ?? null,
        ruleSetVersion: text(rule.ruleSetVersion), policyId: text(rule.policyId),
        lastModified: text(rule.lastModified), clusterCategory: text(rule.clusterCategory),
        configuration: dynamicObject(rule.configuration),
      })
    }
    cursor = page.skipToken || null
    truncated = !!cursor || page.resultTruncated === true
    if (!cursor) break
    if (seenTokens.has(cursor)) throw new RelationshipError(502, 'Inventory continuation repeated.')
    seenTokens.add(cursor)
  }
  let data = [...assets.values()]
  if (filters.scenario !== 'all') {
    const ruleName = filters.scenario === 'direct-line' ? 'CopilotChannelPublishSettings' : 'FlowAutomationRestrictions_Flow'
    const field = filters.scenario === 'direct-line' ? 'AllowAgentPublishToDirectLines' : 'FlowConnectionsMustBelongToOwner'
    data = data.filter(asset => asset.rules.some(rule => {
      if (rule.name.toLowerCase() !== ruleName.toLowerCase() || rule.enabled !== true) return false
      const config = z.record(z.string(), z.unknown()).safeParse(rule.configuration)
      const enabled = bool.safeParse(config.success ? config.data[field] ?? null : null)
      return enabled.success && enabled.data === true
    }))
  }
  return { data, resultTruncated: truncated, tenantId, retrievedAt: new Date().toISOString() }
}
