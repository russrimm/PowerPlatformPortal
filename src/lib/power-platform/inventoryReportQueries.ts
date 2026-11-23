import { INVENTORY_RESOURCE_TYPES, type InventoryReportFilters } from './inventoryReportContracts'
import {
  inventoryLiteral as literal, inventoryWhere as where,
  type InventoryClause, type InventoryQuery,
} from './inventoryQuery'

const ENVIRONMENT = 'microsoft.powerplatform/environments'
const GROUP = 'microsoft.powerplatform/environmentgroups'
const AGENT = 'microsoft.copilotstudio/agents'
const CONNECTOR = 'microsoft.powerplatformconnector/connectors'
const MODEL_DRIVEN_APP = 'microsoft.powerapps/modeldrivenapps'
const POWER_PAGES_SITE = 'microsoft.powerpages/sites'
const FLOWS = [
  'microsoft.powerautomate/cloudflows',
  'microsoft.powerautomate/agentflows',
  'microsoft.powerautomate/m365agentflows',
]
const ASSETS = INVENTORY_RESOURCE_TYPES.filter(type => type.startsWith('microsoft.powerapps/') ||
  type.startsWith('microsoft.powerautomate/') || type === AGENT)
const MODIFIABLE_ASSETS = ASSETS.filter(type => type !== AGENT)
// A listed schema field is not necessarily applicable to every resource.
// https://learn.microsoft.com/en-us/power-platform/admin/power-platform-inventory#known-limitations
const OWNER_ASSETS = ASSETS.filter(type => type !== MODEL_DRIVEN_APP && !FLOWS.includes(type))
const ENVIRONMENT_ASSETS = ASSETS.filter(type => type !== 'microsoft.powerautomate/m365agentflows')

interface ReportDefinition {
  types: readonly string[]
  fields?: Record<string, string>
  conditions?: (filters: InventoryReportFilters) => string[]
  groupBy?: string[]
  orderBy?: Record<string, 'asc' | 'desc'>
  join?: 'environment' | 'group'
}

// Documented `properties.*` paths only. Harness is the reported value (empty when
// not reported, never derived). The knowledge web-search flag is omitted because
// its documented name has no verified `properties.` wire path.
// https://learn.microsoft.com/en-us/microsoft-copilot-studio/admin-agent-inventory
const agentFields = {
  harness: 'tostring(properties.harness)',
  schemaName: 'tostring(properties.schemaName)',
  model: 'tostring(properties.model)',
  authentication: 'tostring(properties.authentication)',
  orchestration: 'tostring(properties.orchestration)',
  channels: 'properties.channels',
  lastPublishedAt: 'todatetime(properties.lastPublishedAt)',
  entraAgentId: 'tostring(properties.entraAgentId)',
  entraAppId: 'tostring(properties.entraAppId)',
  entraAgentBlueprintId: 'tostring(properties.entraAgentBlueprintId)',
  createdIn: 'tostring(properties.createdIn)',
  managedSolution: 'tobool(properties.isManaged)',
  quarantined: 'tobool(properties.isQuarantined)',
  quarantinedAt: 'todatetime(properties.quarantinedAt)',
  entireTenantSharing: 'tobool(properties.sharedWithViewers.entireTenant)',
  sharedViewerUsers: 'tolong(properties.sharedWithViewers.userCount)',
  sharedViewerGroups: 'tolong(properties.sharedWithViewers.groupCount)',
  sharedEditorUsers: 'tolong(properties.sharedWithEditors.userCount)',
  sharedEditorGroups: 'tolong(properties.sharedWithEditors.groupCount)',
  distinctConnectors: 'tolong(properties.capabilitiesCounts.distinctPowerPlatformConnectors)',
  distinctConnectorOperations: 'tolong(properties.capabilitiesCounts.distinctPowerPlatformConnectorsOperations)',
}
const environmentFields = {
  environmentType: 'tostring(properties.environmentType)',
  environmentIsManaged: 'tobool(properties.isManaged)',
  environmentGroupId: 'tostring(properties.environmentGroupId)',
}
const connectorFields = {
  connectorId: 'tostring(properties.connectorId)',
  publisher: 'tostring(properties.publisher)',
  tier: 'tostring(properties.tier)',
  releaseTag: 'tostring(properties.releaseTag)',
}
const powerPagesSiteFields = {
  siteVisibility: 'tostring(properties.siteVisibility)',
  siteType: 'tostring(properties.siteType)',
  status: 'tostring(properties.status)',
  anonymousAccessAllowed: 'tobool(properties.anonymousAccessAllowed)',
  websiteUrl: 'tostring(properties.siteUrl)',
}

const definitions: Record<string, ReportDefinition> = {
  'inventory-explorer': { types: INVENTORY_RESOURCE_TYPES },
  'assets-missing-owner': { types: OWNER_ASSETS, conditions: () => ['isempty(ownerId)'] },
  'assets-missing-environment': { types: ENVIRONMENT_ASSETS, conditions: () => ['isempty(environmentId)'] },
  'assets-recently-modified': {
    types: MODIFIABLE_ASSETS, conditions: filters => [`isnotnull(lastModifiedAt) and lastModifiedAt >= ago(${filters.days}d)`],
  },
  'assets-not-recently-modified': {
    types: MODIFIABLE_ASSETS, conditions: filters => [`isnotnull(lastModifiedAt) and lastModifiedAt < ago(${filters.days}d)`],
  },
  'assets-missing-creation-time': {
    types: ASSETS, conditions: () => ['isempty(tostring(properties.createdAt))'],
  },
  'assets-invalid-creation-time': {
    types: ASSETS, conditions: () => ['isnotempty(tostring(properties.createdAt)) and isnull(createdAt)'],
  },
  'agents-by-model': { types: [AGENT], fields: { model: agentFields.model }, groupBy: ['model'] },
  'agents-by-authentication': { types: [AGENT], fields: { authentication: agentFields.authentication }, groupBy: ['authentication'] },
  'agents-by-orchestration': { types: [AGENT], fields: { orchestration: agentFields.orchestration }, groupBy: ['orchestration'] },
  // properties.harness is read directly; Microsoft documents it as not yet
  // returned, so empty values stay separate rather than being derived.
  // https://learn.microsoft.com/en-us/power-platform/admin/inventory-sample-queries#count-agents-by-harness
  'agents-by-environment-harness': {
    types: [AGENT],
    join: 'environment',
    fields: {
      environmentId: 'tolower(tostring(properties.environmentId))',
      harness: 'tolower(tostring(properties.harness))',
      createdIn: 'tolower(tostring(properties.createdIn))',
    },
    groupBy: ['environmentId', 'environmentName', 'environmentType', 'createdIn', 'harness'],
    orderBy: { environmentName: 'asc', createdIn: 'asc', harness: 'asc', environmentId: 'asc' },
  },
  'agents-tenant-shared': {
    types: [AGENT], fields: agentFields, conditions: () => ['entireTenantSharing == true'],
  },
  'agents-with-editors': {
    types: [AGENT], fields: agentFields, conditions: () => ['sharedEditorUsers > 0 or sharedEditorGroups > 0'],
  },
  'agents-missing-entra-id': {
    types: [AGENT], fields: agentFields,
    conditions: () => ['createdIn =~ "Copilot Studio" and isempty(entraAgentId) and isempty(entraAppId) and isempty(entraAgentBlueprintId)'],
  },
  'agents-publication-not-reported': {
    types: [AGENT], fields: agentFields, conditions: () => ['isnull(lastPublishedAt)'],
  },
  'agents-channel-inventory': { types: [AGENT], fields: agentFields },
  'agents-published-no-auth': {
    types: [AGENT], fields: agentFields, conditions: () => ['isnotnull(lastPublishedAt) and authentication =~ "None"'],
  },
  'agents-tenant-shared-no-auth': {
    types: [AGENT], fields: agentFields, conditions: () => ['entireTenantSharing == true and authentication =~ "None"'],
  },
  'agents-managed-solutions': {
    types: [AGENT], fields: agentFields, conditions: () => ['managedSolution == true'],
  },
  'agents-unmanaged-solutions': {
    types: [AGENT], fields: agentFields, conditions: () => ['managedSolution == false'],
  },
  'agents-missing-authentication': {
    types: [AGENT], fields: agentFields, conditions: () => ['isempty(authentication)'],
  },
  'agents-missing-sharing': {
    types: [AGENT], fields: agentFields,
    conditions: () => ['isnull(properties.sharedWithViewers) or isnull(properties.sharedWithEditors)'],
  },
  'agents-recently-published': {
    types: [AGENT], fields: agentFields,
    conditions: filters => [`isnotnull(lastPublishedAt) and lastPublishedAt >= ago(${filters.days}d)`],
  },
  'flows-missing-creator': {
    types: FLOWS, conditions: () => ['isempty(createdBy)'],
  },
  'flow-dataverse-correlation': {
    types: FLOWS, fields: { workflowEntityId: 'tostring(properties.workflowEntityId)' },
  },
  'environments-managed': {
    types: [ENVIRONMENT], fields: environmentFields, conditions: () => ['environmentIsManaged == true'],
  },
  'environments-unmanaged': {
    types: [ENVIRONMENT], fields: environmentFields, conditions: () => ['environmentIsManaged == false'],
  },
  'assets-in-unmanaged-environments': {
    types: ASSETS, join: 'environment', conditions: () => ['environmentIsManaged == false'],
  },
  'production-environments-unmanaged': {
    types: [ENVIRONMENT], fields: environmentFields,
    conditions: () => ['environmentType =~ "Production" and environmentIsManaged == false'],
  },
  'environments-management-unknown': {
    types: [ENVIRONMENT], fields: environmentFields, conditions: () => ['isnull(environmentIsManaged)'],
  },
  'assets-in-default-environments': {
    types: ASSETS, join: 'environment', conditions: () => ['environmentType =~ "Default"'],
  },
  'assets-in-trial-developer-environments': {
    types: ASSETS, join: 'environment', conditions: () => ['environmentType in~ ("Trial", "Developer")'],
  },
  'environment-group-membership': { types: [ENVIRONMENT], fields: environmentFields, join: 'group' },
  // Missing visibility is excluded rather than reported as non-private.
  'power-pages-not-private': {
    types: [POWER_PAGES_SITE], fields: powerPagesSiteFields,
    conditions: () => ['isnotempty(siteVisibility) and siteVisibility !~ "Private"'],
  },
  'connectors-by-tier': { types: [CONNECTOR], fields: { tier: connectorFields.tier }, groupBy: ['tier'] },
  'connectors-by-publisher': { types: [CONNECTOR], fields: { publisher: connectorFields.publisher }, groupBy: ['publisher'] },
  'premium-connector-catalog': { types: [CONNECTOR], fields: connectorFields, conditions: () => ['tier =~ "Premium"'] },
  'preview-connector-catalog': { types: [CONNECTOR], fields: connectorFields, conditions: () => ['releaseTag =~ "Preview"'] },
}

function relatedTable(tenantId: string, resourceType: string, fields: Record<string, string>): InventoryQuery {
  return {
    TableName: 'PowerPlatformResources',
    Clauses: [
      where('tenantId', '=~', [literal(tenantId)]),
      where('type', '=~', [literal(resourceType)]),
      { $type: 'extend', FieldName: 'properties', Expression: 'parse_json(properties)' },
      { $type: 'project', FieldList: Object.entries(fields).map(([name, expression]) => `${name} = ${expression}`) },
    ],
  }
}

function relationshipJoin(kind: NonNullable<ReportDefinition['join']>, tenantId: string) {
  if (kind === 'environment') {
    return {
      key: 'strcat(tolower(tostring(tenantId)), "|", tolower(environmentId))',
      columns: ['environmentName', 'environmentType', 'environmentIsManaged', 'environmentGroupId'],
      table: relatedTable(tenantId, ENVIRONMENT, {
        relatedKey: 'strcat(tolower(tostring(tenantId)), "|", tolower(name))',
        environmentName: 'tostring(properties.displayName)',
        ...environmentFields,
      }),
    }
  }
  return {
    key: 'strcat(tolower(tostring(tenantId)), "|", tolower(environmentGroupId))',
    columns: ['environmentGroupName', 'resolvedGroupId'],
    table: relatedTable(tenantId, GROUP, {
      relatedKey: 'strcat(tolower(tostring(tenantId)), "|", tolower(name))',
      resolvedGroupId: 'name',
      environmentGroupName: 'tostring(properties.displayName)',
    }),
  }
}

export function buildInventoryPresetQuery(reportId: string, tenantId: string, filters: InventoryReportFilters) {
  const definition = Object.hasOwn(definitions, reportId) ? definitions[reportId] : undefined
  if (!definition) throw new Error('Unknown inventory query preset.')
  const fields: Record<string, string> = {
    resourceId: 'name',
    resourceName: 'tostring(properties.displayName)',
    resourceType: 'type',
    environmentId: `iff(type =~ "${ENVIRONMENT}", name, tostring(properties.environmentId))`,
    ownerId: 'tostring(properties.ownerId)',
    createdBy: 'tostring(properties.createdBy)',
    createdAt: 'todatetime(properties.createdAt)',
    lastModifiedAt: `iff(type =~ "${AGENT}", datetime(null), todatetime(properties.lastModifiedAt))`,
    ...definition.fields,
  }
  const clauses: InventoryClause[] = [
    where('tenantId', '=~', [literal(tenantId)]),
    where('type', 'in~', definition.types.map(literal)),
    { $type: 'extend', FieldName: 'properties', Expression: 'parse_json(properties)' },
    ...Object.entries(fields).map(([FieldName, Expression]): InventoryClause => ({ $type: 'extend', FieldName, Expression })),
  ]
  if (filters.resourceType !== 'All') clauses.push(where('type', '=~', [literal(filters.resourceType)]))
  if (filters.asset) {
    const value = literal(filters.asset)
    clauses.push(where(`(name =~ ${value} or id =~ ${value} or resourceName =~ ${value})`, '==', ['true']))
  }
  if (filters.environmentId) clauses.push(where('environmentId', '=~', [literal(filters.environmentId)]))
  if (filters.ownerId) clauses.push(where('ownerId', '=~', [literal(filters.ownerId)]))

  const detailColumns = ['id', 'tenantId', ...Object.keys(fields), 'location']
  if (definition.join) {
    const join = relationshipJoin(definition.join, tenantId)
    clauses.push(
      { $type: 'extend', FieldName: 'relationshipKey', Expression: join.key },
      {
        $type: 'join', JoinKind: 'leftouter', LeftColumnName: 'relationshipKey', RightColumnName: 'relatedKey',
        RightTable: join.table,
      },
    )
    detailColumns.push(...join.columns)
  }
  for (const condition of definition.conditions?.(filters) ?? []) {
    clauses.push(where(`(${condition})`, '==', ['true']))
  }

  const columns = definition.groupBy ? ['tenantId', ...definition.groupBy, 'resourceCount'] : detailColumns
  if (definition.groupBy) {
    clauses.push({
      $type: 'summarize',
      SummarizeClauseExpression: {
        OperatorName: 'count', OperatorFieldName: 'resourceCount', FieldList: ['tenantId', ...definition.groupBy],
      },
    })
  }
  clauses.push(
    { $type: 'project', FieldList: columns },
    {
      $type: 'orderby',
      FieldNamesAscDesc: definition.orderBy ?? (definition.groupBy
        ? { resourceCount: 'desc', ...Object.fromEntries(definition.groupBy.map(field => [field, 'asc' as const])) }
        : { id: 'asc' }),
    },
  )
  return { query: { TableName: 'PowerPlatformResources' as const, Clauses: clauses }, columns, aggregate: !!definition.groupBy }
}
