import { LAST_USED_JOIN_CLAUSE } from '@/lib/power-platform-inventory-api'
import {
  POWER_APP_RESOURCE_TYPES, POWER_APPS_TYPE_PREFIX, classifyPowerAppRow, isPowerAppsResourceType,
  type PowerAppKind, type PowerAppResourceType,
} from './powerAppKinds'
import { inventoryLiteral, inventoryWhere, type InventoryClause, type InventoryQuery } from './inventoryQuery'

/**
 * One inventory query per app resource type so a failure in one type cannot hide the others, plus a
 * catch-all for Power Apps types Microsoft adds later. `apps` feeds two kinds (managed, App Builder).
 */
export interface PowerAppQueryGroup {
  id: 'canvas' | 'model-driven' | 'code' | 'apps' | 'unrecognized'
  /** Resource type queried, or the prefix wildcard for the catch-all. */
  resourceType: string
  label: string
  kinds: readonly PowerAppKind[]
  filter: readonly InventoryClause[]
}

const knownTypeGroup = (
  id: PowerAppQueryGroup['id'], resourceType: PowerAppResourceType, label: string, kinds: readonly PowerAppKind[],
): PowerAppQueryGroup => ({
  id, resourceType, label, kinds, filter: [inventoryWhere('type', '=~', [inventoryLiteral(resourceType)])],
})

export const POWER_APP_QUERY_GROUPS: readonly PowerAppQueryGroup[] = [
  knownTypeGroup('canvas', 'microsoft.powerapps/canvasapps', 'Canvas apps', ['canvas']),
  knownTypeGroup('model-driven', 'microsoft.powerapps/modeldrivenapps', 'Model-driven apps', ['model-driven']),
  knownTypeGroup('code', 'microsoft.powerapps/codeapps', 'Code apps', ['code']),
  knownTypeGroup('apps', 'microsoft.powerapps/apps', 'Managed and App Builder apps', ['managed', 'app-builder']),
  {
    id: 'unrecognized',
    resourceType: `${POWER_APPS_TYPE_PREFIX}*`,
    label: 'Other Power Apps types',
    kinds: ['other'],
    filter: [
      inventoryWhere('type', 'startswith', [inventoryLiteral(POWER_APPS_TYPE_PREFIX)]),
      inventoryWhere('type', '!in~', POWER_APP_RESOURCE_TYPES.map(inventoryLiteral)),
    ],
  },
]

// Environment IDs are GUIDs, optionally prefixed `Default-`. Anything else never reaches a query.
const ENVIRONMENT_ID_RE = /^(?:default-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isValidInventoryEnvironmentId(value: unknown): value is string {
  return typeof value === 'string' && ENVIRONMENT_ID_RE.test(value)
}

// The Default environment is reported as `default-<guid>`, and some links carry the bare GUID.
const environmentWhere = (environmentId: string) => inventoryWhere(
  'properties.environmentId', 'in~',
  (/^default-/i.test(environmentId) ? [environmentId] : [environmentId, `default-${environmentId}`]).map(inventoryLiteral),
)

export interface PowerAppListQueryOptions {
  top: number
  skipToken?: string
}

/** List query for one type group within one environment, enriched with last-used time. */
export function buildEnvironmentAppsQuery(
  group: PowerAppQueryGroup, environmentId: string, options: PowerAppListQueryOptions,
): InventoryQuery {
  if (!isValidInventoryEnvironmentId(environmentId)) throw new Error('Invalid environment ID.')
  return {
    TableName: 'PowerPlatformResources',
    Options: { Top: options.top, ...(options.skipToken ? { SkipToken: options.skipToken } : {}) },
    Clauses: [...group.filter, environmentWhere(environmentId), LAST_USED_JOIN_CLAUSE as unknown as InventoryClause],
  }
}

/** Counts every Power Apps type (including unrecognized ones) by type, subtype, and environment. */
export function buildPowerAppCountQuery(environmentId?: string): InventoryQuery {
  if (environmentId !== undefined && !isValidInventoryEnvironmentId(environmentId)) throw new Error('Invalid environment ID.')
  const clauses: InventoryClause[] = [
    inventoryWhere('type', 'startswith', [inventoryLiteral(POWER_APPS_TYPE_PREFIX)]),
    { $type: 'extend', FieldName: 'envId', Expression: 'tolower(tostring(properties.environmentId))' },
    { $type: 'extend', FieldName: 'subType', Expression: 'tostring(properties.subType)' },
  ]
  if (environmentId) {
    const id = environmentId.toLowerCase()
    const ids = id.startsWith('default-') ? [id] : [id, `default-${id}`]
    clauses.push(inventoryWhere('envId', 'in~', ids.map(inventoryLiteral)))
  }
  clauses.push({
    $type: 'summarize',
    SummarizeClauseExpression: { OperatorName: 'count', OperatorFieldName: 'resourceCount', FieldList: ['type', 'subType', 'envId'] },
  })
  return { TableName: 'PowerPlatformResources', Clauses: clauses, Options: { Top: 5000 } }
}

/**
 * Tag an inventory row with its kind so clients never re-derive the type from display strings.
 * `_appKind` keeps the legacy values older UI code reads.
 */
const LEGACY_APP_KIND: Record<PowerAppKind, string> = {
  canvas: 'Canvas', 'model-driven': 'ModelDriven', code: 'Code', managed: 'Managed', 'app-builder': 'AppBuilder', other: 'Other',
}

export function tagPowerAppRow<T extends Record<string, unknown>>(row: T) {
  const classification = classifyPowerAppRow(row)
  return {
    ...row,
    _appKind: LEGACY_APP_KIND[classification.kind],
    _kind: classification.kind,
    _kindLabel: classification.label,
    _kindDetail: classification.detail,
  }
}

export { isPowerAppsResourceType }
