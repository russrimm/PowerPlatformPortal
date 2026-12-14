/**
 * Environment variable definitions and values as the portal lists them.
 *
 * Secret variables hold a pointer into Azure Key Vault. The portal never reads
 * their default value or their current value row, so the list shows them by
 * name and type only. This module is pure so the route and the tests share the
 * same rules.
 *
 * Learn:
 * - https://learn.microsoft.com/power-apps/maker/data-platform/environmentvariables
 * - https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/environmentvariabledefinition
 * - https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/environmentvariablevalue
 */

/** The `type` choice values of an environment variable definition. */
export const ENV_VAR_TYPE_CODES = {
  string: 100000000,
  number: 100000001,
  boolean: 100000002,
  json: 100000003,
  dataSource: 100000004,
  secret: 100000005,
} as const

export type EnvVarKind = keyof typeof ENV_VAR_TYPE_CODES | 'unknown'

export const ENV_VAR_TYPE_LABELS: Record<EnvVarKind, string> = {
  string: 'String',
  number: 'Number',
  boolean: 'Boolean',
  json: 'JSON',
  dataSource: 'Data Source',
  secret: 'Secret',
  unknown: 'Unknown',
}

export function envVarKindFromCode(code: unknown): EnvVarKind {
  for (const [kind, value] of Object.entries(ENV_VAR_TYPE_CODES)) {
    if (value === code) return kind as EnvVarKind
  }
  return 'unknown'
}

/** Definition columns that are safe for every type: no default value. */
export const ENV_VAR_DEFINITION_SELECT =
  'environmentvariabledefinitionid,schemaname,displayname,type,description,createdon,modifiedon,statecode,ismanaged'

/** Value columns. The row of a secret variable is excluded by the filter, never by the client. */
export const ENV_VAR_VALUE_SELECT =
  'environmentvariablevalueid,value,ismanaged,createdon,modifiedon,_environmentvariabledefinitionid_value'

export const ENV_VAR_NOT_SECRET_FILTER = `type ne ${ENV_VAR_TYPE_CODES.secret}`
export const ENV_VAR_SECRET_FILTER = `type eq ${ENV_VAR_TYPE_CODES.secret}`
/** Filter on the expanded definition of a value row. */
export const ENV_VAR_VALUE_NOT_SECRET_FILTER = `EnvironmentVariableDefinitionId/type ne ${ENV_VAR_TYPE_CODES.secret}`

export type EnvVarRow = Record<string, unknown>

export interface EnvironmentVariableListItem {
  id: string
  schemaName?: string
  displayName?: string
  type: string
  typeCode: number | null
  kind: EnvVarKind
  /** True for a secret variable: its default and current values are never read. */
  isSecret: boolean
  defaultValue: string | null
  currentValue: string | null
  valueId: string | null
  description: string | null
  statecode: unknown
  stateFormatted?: string
  createdOn: unknown
  modifiedOn: unknown
  valueModifiedOn: string | null
  /** False for a secret, because its value row is not requested. */
  hasCurrentValue: boolean
  definitionManaged: boolean
  valueManaged: boolean | null
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

/**
 * Join definitions with their value rows. When the value read failed the route
 * passes no rows and reports `valuesUnavailable`, so a missing value is unknown,
 * not "not set".
 */
export function combineEnvironmentVariables(
  definitions: EnvVarRow[],
  values: EnvVarRow[],
): EnvironmentVariableListItem[] {
  const valueByDefinition = new Map<string, EnvVarRow>()
  for (const row of values) {
    const definitionId = text(row._environmentvariabledefinitionid_value)
    if (definitionId) valueByDefinition.set(definitionId.toLowerCase(), row)
  }

  return definitions
    .map((definition): EnvironmentVariableListItem => {
      const id = String(definition.environmentvariabledefinitionid ?? '')
      const typeCode = typeof definition.type === 'number' ? definition.type : null
      const kind = envVarKindFromCode(typeCode)
      const isSecret = kind === 'secret'
      const value = isSecret ? undefined : valueByDefinition.get(id.toLowerCase())
      return {
        id,
        schemaName: text(definition.schemaname) ?? undefined,
        displayName: text(definition.displayname) ?? undefined,
        type: ENV_VAR_TYPE_LABELS[kind],
        typeCode,
        kind,
        isSecret,
        defaultValue: isSecret ? null : text(definition.defaultvalue),
        currentValue: isSecret ? null : text(value?.value),
        valueId: text(value?.environmentvariablevalueid),
        description: text(definition.description),
        statecode: definition.statecode,
        stateFormatted: text(definition['statecode@OData.Community.Display.V1.FormattedValue']) ?? undefined,
        createdOn: definition.createdon,
        modifiedOn: definition.modifiedon,
        valueModifiedOn: text(value?.modifiedon),
        hasCurrentValue: isSecret ? false : Boolean(value),
        definitionManaged: definition.ismanaged === true,
        valueManaged: value ? value.ismanaged === true : null,
      }
    })
    .sort((a, b) => (a.displayName ?? '').localeCompare(b.displayName ?? '', undefined, { sensitivity: 'base' }))
}
