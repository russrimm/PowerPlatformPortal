import { INVENTORY_RESOURCE_TYPES, type InventoryReportFilters } from './inventoryReportContracts'
import {
  inventoryLiteral as literal, inventoryWhere as where,
  type InventoryClause, type InventoryQuery,
} from './inventoryQuery'
import {
  FLOW_STATUS_EXPRESSION, FLOW_TRIGGER_CONNECTOR_EXPRESSION, FLOW_TRIGGER_KIND_EXPRESSION, FLOW_TRIGGER_OPERATION_EXPRESSION,
} from './inventoryFlowFields'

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
// Resource types that carry properties.environmentId, so a per-environment count can place them.
const ENVIRONMENT_SCOPED_TYPES = [...ASSETS.filter(type => type !== 'microsoft.powerautomate/m365agentflows'), POWER_PAGES_SITE]

type ReportRow = Record<string, unknown>

interface ReportDefinition {
  types: readonly string[]
  fields?: Record<string, string>
  conditions?: (filters: InventoryReportFilters) => string[]
  groupBy?: string[]
  orderBy?: Record<string, 'asc' | 'desc'>
  join?: 'environment' | 'group'
  /** Reshapes each provider row after the curated projection; may return several rows or change the columns. */
  rowMap?: { columns: (projected: string[]) => string[]; map: (row: ReportRow) => ReportRow[]; expands?: boolean }
}

// Documented `properties.*` paths only. Harness is the reported value (empty when
// not reported, never derived). The knowledge web-search flag is read from
// `properties.isWebSearchEnabledForKnowledge`: the documented name has a capital I, and the live
// service returns the camel-case path, which a read-only inventory query confirmed.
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
  webSearchKnowledge: 'tobool(properties.isWebSearchEnabledForKnowledge)',
  distinctConnectors: 'tolong(properties.capabilitiesCounts.distinctPowerPlatformConnectors)',
  distinctConnectorOperations: 'tolong(properties.capabilitiesCounts.distinctPowerPlatformConnectorsOperations)',
}
const environmentFields = {
  environmentType: 'tostring(properties.environmentType)',
  environmentIsManaged: 'tobool(properties.isManaged)',
  environmentGroupId: 'tostring(properties.environmentGroupId)',
}
// https://learn.microsoft.com/en-us/power-platform/admin/inventory-schema#connectors-as-a-resource-type
const connectorFields = {
  connectorId: 'tostring(properties.connectorId)',
  publisher: 'tostring(properties.publisher)',
  tier: 'tostring(properties.tier)',
  releaseTag: 'tostring(properties.releaseTag)',
  isDeprecated: 'tobool(properties.isDeprecated)',
  operationCount: 'array_length(properties.operations)',
  description: 'tostring(properties.description)',
}
// https://learn.microsoft.com/en-us/power-platform/admin/inventory-schema#power-pages-sites-preview
const powerPagesSiteFields = {
  siteVisibility: 'tostring(properties.siteVisibility)',
  siteType: 'tostring(properties.siteType)',
  status: 'tostring(properties.status)',
  provisioningState: 'tostring(properties.provisioningState)',
  anonymousAccessAllowed: 'tobool(properties.anonymousAccessAllowed)',
  maintenanceMode: 'tobool(properties.maintenanceMode)',
  websiteUrl: 'tostring(properties.siteUrl)',
  customSiteUrl: 'tostring(properties.customSiteUrl)',
}

// Connector IDs are extracted from the serialized array so the page carries IDs, not every operation of every
// connector. A resource type that does not emit the array reports null, not zero.
const CONNECTOR_IDS_EXPRESSION =
  "iff(isnull(properties.powerPlatformConnectors), dynamic(null), extract_all('\"connectorId\":\"([^\"]+)\"', tostring(properties.powerPlatformConnectors)))"
const CONNECTOR_COUNT_EXPRESSION =
  'iff(isnull(properties.powerPlatformConnectors), long(null), array_length(properties.powerPlatformConnectors))'

// Type-specific schema columns for the explorer. A column is empty for a type that does not report it.
// https://learn.microsoft.com/en-us/power-platform/admin/inventory-schema
const explorerFields = {
  lastModifiedBy: 'tostring(properties.lastModifiedBy)',
  subType: 'tostring(properties.subType)',
  status: FLOW_STATUS_EXPRESSION,
  quarantined: 'tobool(properties.isQuarantined)',
  triggerConnector: FLOW_TRIGGER_CONNECTOR_EXPRESSION,
  triggerOperation: FLOW_TRIGGER_OPERATION_EXPRESSION,
  triggerType: FLOW_TRIGGER_KIND_EXPRESSION,
  workflowEntityId: 'tostring(properties.workflowEntityId)',
  appModuleId: 'tostring(properties.appModuleId)',
  logicalName: 'tostring(properties.logicalName)',
  connectors: CONNECTOR_IDS_EXPRESSION,
  connectorCount: CONNECTOR_COUNT_EXPRESSION,
}

/** Shows the connector IDs as one comma-separated cell so the column sorts, filters, and exports as text. */
const explorerRowMap: NonNullable<ReportDefinition['rowMap']> = {
  columns: projected => projected,
  map: row => [{ ...row, connectors: Array.isArray(row.connectors) ? row.connectors.join(', ') : null }],
}

const OPERATION_COLUMNS = ['operationId', 'operationName', 'operationDescription', 'method']

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** One row per operation a connector exposes: its ID, display name, description, and HTTP method. */
const connectorOperationsRowMap: NonNullable<ReportDefinition['rowMap']> = {
  expands: true,
  columns: () => ['id', 'tenantId', 'connectorId', 'resourceName', ...OPERATION_COLUMNS],
  map: row => {
    const operations = Array.isArray(row.operations) ? row.operations : []
    const base = { id: row.id, tenantId: row.tenantId, connectorId: row.connectorId, resourceName: row.resourceName }
    if (operations.length === 0) return [{ ...base, operationId: null, operationName: null, operationDescription: null, method: null }]
    return operations.map(operation => {
      const item = operation && typeof operation === 'object' ? operation as ReportRow : {}
      return {
        ...base, operationId: item.operationId ?? null, operationName: item.displayName ?? null,
        operationDescription: item.description ?? null, method: item.method ?? null,
      }
    })
  },
}

const definitions: Record<string, ReportDefinition> = {
  'inventory-explorer': { types: INVENTORY_RESOURCE_TYPES, fields: explorerFields, rowMap: explorerRowMap },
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
  'agents-web-search-enabled': {
    types: [AGENT], fields: agentFields, conditions: () => ['webSearchKnowledge == true'],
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
  'power-pages-sites': { types: [POWER_PAGES_SITE], fields: powerPagesSiteFields },
  'power-pages-anonymous-access': {
    types: [POWER_PAGES_SITE], fields: powerPagesSiteFields, conditions: () => ['anonymousAccessAllowed == true'],
  },
  'power-pages-custom-domains': {
    types: [POWER_PAGES_SITE], fields: powerPagesSiteFields, conditions: () => ['isnotempty(customSiteUrl)'],
  },
  'power-pages-maintenance-mode': {
    types: [POWER_PAGES_SITE], fields: powerPagesSiteFields, conditions: () => ['maintenanceMode == true'],
  },
  'power-pages-recently-created': {
    types: [POWER_PAGES_SITE], fields: powerPagesSiteFields,
    conditions: filters => [`isnotnull(createdAt) and createdAt >= ago(${filters.days}d)`],
  },
  'power-pages-by-environment': { types: [POWER_PAGES_SITE], groupBy: ['environmentId'] },
  'power-pages-by-owner': { types: [POWER_PAGES_SITE], groupBy: ['ownerId'] },
  // Mirrors the Learn sample that counts resources by environment and type, leaving out records without an environment.
  'resources-by-environment-and-type': {
    types: ENVIRONMENT_SCOPED_TYPES, conditions: () => ['isnotempty(environmentId)'],
    groupBy: ['environmentId', 'resourceType'],
  },
  'connectors-by-tier': { types: [CONNECTOR], fields: { tier: connectorFields.tier }, groupBy: ['tier'] },
  'connectors-by-publisher': { types: [CONNECTOR], fields: { publisher: connectorFields.publisher }, groupBy: ['publisher'] },
  'premium-connector-catalog': { types: [CONNECTOR], fields: connectorFields, conditions: () => ['tier =~ "Premium"'] },
  'preview-connector-catalog': { types: [CONNECTOR], fields: connectorFields, conditions: () => ['releaseTag =~ "Preview"'] },
  'connector-operations': {
    types: [CONNECTOR], fields: { connectorId: connectorFields.connectorId, operations: 'properties.operations' },
    rowMap: connectorOperationsRowMap,
  },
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
  // Connector catalog records are not tenant resources: the live service gives them an empty tenantId, so a
  // strict tenant match would hide every connector. Other types keep the strict match, and the explorer
  // includes the catalog only when the connector type is selected, so 1,000+ catalog rows do not bury tenant rows.
  const includesCatalog = filters.resourceType === CONNECTOR
    || (definition.types.length === 1 && definition.types[0] === CONNECTOR)
  const clauses: InventoryClause[] = [
    includesCatalog ? where('tenantId', 'in~', [literal(tenantId), '""']) : where('tenantId', '=~', [literal(tenantId)]),
    where('type', 'in~', definition.types.map(literal)),
    { $type: 'extend', FieldName: 'properties', Expression: 'parse_json(properties)' },
    ...Object.entries(fields).map(([FieldName, Expression]): InventoryClause => ({ $type: 'extend', FieldName, Expression })),
  ]
  if (filters.resourceType !== 'All') clauses.push(where('type', '=~', [literal(filters.resourceType)]))
  if (filters.asset) {
    const value = literal(filters.asset)
    clauses.push(where(`(name =~ ${value} or id =~ ${value} or resourceName =~ ${value})`, '==', ['true']))
  }
  if (filters.search) {
    const value = literal(filters.search)
    clauses.push(where(`(name contains ${value} or id contains ${value} or resourceName contains ${value})`, '==', ['true']))
  }
  if (filters.environmentId) clauses.push(where('environmentId', '=~', [literal(filters.environmentId)]))
  if (filters.ownerId) clauses.push(where('ownerId', '=~', [literal(filters.ownerId)]))
  // Only a validated calendar date is spliced into a datetime literal. The upper bound includes the whole day.
  if (ISO_DATE.test(filters.createdAfter)) clauses.push(where('createdAt', '>=', [`datetime(${filters.createdAfter})`]))
  if (ISO_DATE.test(filters.createdBefore)) {
    clauses.push(where('createdAt', '<', [`datetime_add('day', 1, datetime(${filters.createdBefore}))`]))
  }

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

  const projectedColumns = definition.groupBy ? ['tenantId', ...definition.groupBy, 'resourceCount'] : detailColumns
  if (definition.groupBy) {
    clauses.push({
      $type: 'summarize',
      SummarizeClauseExpression: {
        OperatorName: 'count', OperatorFieldName: 'resourceCount', FieldList: ['tenantId', ...definition.groupBy],
      },
    })
  }
  clauses.push(
    { $type: 'project', FieldList: projectedColumns },
    {
      $type: 'orderby',
      FieldNamesAscDesc: definition.orderBy ?? (definition.groupBy
        ? { resourceCount: 'desc', ...Object.fromEntries(definition.groupBy.map(field => [field, 'asc' as const])) }
        : { id: 'asc' }),
    },
  )
  // The provider returns tobool() results as 0 or 1; these columns are converted back to true or false.
  const booleanColumns = Object.entries(fields)
    .filter(([name, expression]) => projectedColumns.includes(name) && expression.startsWith('tobool('))
    .map(([name]) => name)
  return {
    query: { TableName: 'PowerPlatformResources' as const, Clauses: clauses },
    columns: definition.rowMap ? definition.rowMap.columns(projectedColumns) : projectedColumns,
    projectedColumns,
    aggregate: !!definition.groupBy,
    booleanColumns,
    mapRow: definition.rowMap?.map,
    allowEmptyTenant: includesCatalog,
    // One output row per provider row, so the provider's total remains a row count.
    rowCountPreserved: !definition.rowMap?.expands,
  }
}
