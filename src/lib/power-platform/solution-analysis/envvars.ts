import { isSecretLiteral, SECRET_MARKER, SECRET_NAME_PATTERN } from './redact'
import { makeFinding } from './rules'
import type { AnalysisFinding, EnvironmentVariableSummary } from './types'

/**
 * Environment variable analysis.
 *
 * Package definitions (schema name, type, default) are merged with the values
 * read from Dataverse for the selected environment. Secret-type variables never
 * carry a default or current value in any structure here, and the Dataverse
 * reader never requests their values.
 */

/** Option value of `environmentvariabledefinition.type` for Secret. */
export const SECRET_TYPE_CODE = 100000005

export const ENVIRONMENT_VARIABLE_LABELS: Readonly<Record<number, string>> = {
  100000000: 'Text',
  100000001: 'Number',
  100000002: 'Yes/No',
  100000003: 'JSON',
  100000004: 'Data source',
  100000005: 'Secret',
}

export interface LiveEnvironmentVariable {
  schemaName: string
  displayName?: string
  typeCode?: number
  isSecret: boolean
  hasDefaultValue: boolean
  /** Never set for secret variables. */
  defaultValue?: string
  hasCurrentValue: boolean
  /** Never set for secret variables. */
  currentValue?: string
  modifiedOn?: string
}

function visible(value: string | undefined, schemaName: string): string | undefined {
  if (value === undefined) return undefined
  return isSecretLiteral(value, schemaName) ? SECRET_MARKER : value.slice(0, 500)
}

/** Combines package definitions with the live values; live facts win where both exist. */
export function mergeEnvironmentVariables(
  packageVariables: EnvironmentVariableSummary[],
  live: LiveEnvironmentVariable[] | undefined,
): EnvironmentVariableSummary[] {
  const merged = new Map<string, EnvironmentVariableSummary>()
  for (const variable of packageVariables) merged.set(variable.schemaName.toLowerCase(), { ...variable })

  for (const item of live ?? []) {
    const key = item.schemaName.toLowerCase()
    const existing = merged.get(key)
    const isSecret = item.isSecret || existing?.isSecret === true
    const base: EnvironmentVariableSummary = existing ?? {
      schemaName: item.schemaName,
      displayName: item.displayName ?? '',
      description: '',
      isSecret,
      isRequired: false,
      hasDefaultValue: item.hasDefaultValue,
      sources: [],
    }
    const sources = new Set(base.sources ?? [])
    sources.add('dataverse')
    const next: EnvironmentVariableSummary = {
      ...base,
      isSecret,
      displayName: base.displayName || item.displayName || '',
      hasDefaultValue: item.hasDefaultValue || base.hasDefaultValue,
      hasCurrentValue: item.hasCurrentValue,
      modifiedOn: item.modifiedOn ?? base.modifiedOn,
      typeCode: item.typeCode ?? base.typeCode,
      type: item.typeCode !== undefined ? (ENVIRONMENT_VARIABLE_LABELS[item.typeCode] ?? `Type ${item.typeCode}`) : base.type,
      sources: [...sources] as ('package' | 'dataverse')[],
    }
    if (isSecret) {
      delete next.defaultValue
      delete next.currentValue
    } else {
      next.defaultValue = visible(item.defaultValue, item.schemaName) ?? next.defaultValue
      next.currentValue = visible(item.currentValue, item.schemaName)
      if (item.currentValue !== undefined && next.defaultValue !== undefined && item.defaultValue !== undefined) {
        next.currentDiffersFromDefault = item.currentValue !== item.defaultValue
      }
    }
    merged.set(key, next)
  }

  return [...merged.values()].sort((a, b) => a.schemaName.localeCompare(b.schemaName))
}

/** Lowercase search terms for matching a variable inside app formulas. */
export function variableSearchTerms(variables: EnvironmentVariableSummary[]): string[] {
  const terms = new Set<string>()
  for (const variable of variables) {
    if (variable.schemaName.length >= 4) terms.add(variable.schemaName.toLowerCase())
    if (variable.displayName.length >= 4) terms.add(variable.displayName.toLowerCase())
  }
  return [...terms]
}

const SCHEMA_TOKEN = /[A-Za-z0-9_]{4,128}/g

/** Schema names mentioned in a flow definition, matched as whole tokens in linear time. */
export function schemaNamesIn(text: string, schemaNames: Set<string>): Set<string> {
  const found = new Set<string>()
  for (const match of text.matchAll(SCHEMA_TOKEN)) {
    const token = match[0].toLowerCase()
    if (schemaNames.has(token)) found.add(token)
  }
  return found
}

export interface ReferenceSearch {
  appsSearched: number
  flowsSearched: number
  /** Whether Dataverse values were read for this environment. */
  liveRead: boolean
}

/** Attaches `referencedBy` from the app and flow searches. */
export function attachReferences(
  variables: EnvironmentVariableSummary[],
  appTerms: Map<string, Set<string>>,
  flowSchemaNames: Map<string, Set<string>>,
): void {
  for (const variable of variables) {
    const schema = variable.schemaName.toLowerCase()
    const display = variable.displayName.toLowerCase()
    const by: string[] = []
    for (const [app, terms] of appTerms) {
      if (terms.has(schema) || (display && terms.has(display))) by.push(`App: ${app}`)
    }
    for (const [flow, names] of flowSchemaNames) {
      if (names.has(schema)) by.push(`Flow: ${flow}`)
    }
    variable.referencedBy = by.sort()
  }
}

export function analyzeEnvironmentVariables(
  variables: EnvironmentVariableSummary[],
  search: ReferenceSearch,
): AnalysisFinding[] {
  const findings: AnalysisFinding[] = []
  for (const variable of variables) {
    const where = { component: `Environment variable ${variable.schemaName}` }

    if (variable.isSecret && variable.hasDefaultValue && variable.sources?.includes('package')) {
      findings.push(makeFinding('ENV-004', where, { evidence: 'default value present in the package (value not shown)' }))
    }

    if (!variable.isSecret && SECRET_NAME_PATTERN.test(variable.schemaName)) {
      findings.push(makeFinding('ENV-005', where, { evidence: `${variable.type ?? 'Non-secret'} variable with a secret-like name` }))
    }

    const missing = !variable.hasDefaultValue && variable.hasCurrentValue !== true
    if (missing && variable.hasCurrentValue === false) {
      findings.push(makeFinding('ENV-001', where, {
        evidence: variable.isSecret ? 'no current value in this environment (secret value not read)' : 'no default and no current value in this environment',
      }))
    } else if (missing && !search.liveRead && !variable.isSecret) {
      findings.push(makeFinding('ENV-001', where, {
        severity: 'low',
        confidence: 'low',
        explanation: 'The package has no default value. A current value is set per environment and was not read in this analysis, so this may already be set.',
        evidence: 'no default value in the package; current value not read',
      }))
    }

    if (variable.currentDiffersFromDefault === true) {
      findings.push(makeFinding('ENV-002', where, { evidence: 'current value differs from the default (values shown in the table)' }))
    }

    if (
      (search.appsSearched > 0 || search.flowsSearched > 0) &&
      variable.referencedBy !== undefined &&
      variable.referencedBy.length === 0 &&
      variable.sources?.includes('package')
    ) {
      findings.push(makeFinding('ENV-003', where, {
        evidence: `not found in ${search.appsSearched} app(s) and ${search.flowsSearched} flow(s) in the package`,
      }))
    }
  }
  return findings
}
