import { CsvLimitError, parseCsvRecords } from '@/lib/csv'
import { GUID_RE } from '@/lib/validators'

/**
 * Imports FeatureDetailsPerResource CSVs from the documented licensing report API
 * or compatible admin-center exports. BillingDetailsPerEnvironment uses different
 * funding classifications and must not be imported as billed/nonbilled usage.
 * Legacy display-header aliases remain supported; invalid credit cells fail closed.
 */

/** One parsed row of the per-agent credit report. */
export interface CreditRow {
  agentName?: string
  agentId?: string
  product?: string
  aiFeature?: string
  billedCredits: number
  nonBilledCredits: number
  channel?: string
  knowledgeSource?: string
  toolUsed?: string
  llmModel?: string
  scenarioName?: string
  environmentId?: string
  environmentName?: string
}

/** Credits aggregated to the environment grain the guardrail evaluates on. */
export interface EnvironmentCreditTotals {
  environmentId: string
  environmentName?: string
  billedCredits: number
  nonBilledCredits: number
  totalCredits: number
  agentCount: number
}

export interface CreditImportResult {
  rowCount: number
  /** Rows skipped because they carried no usable environment identity. */
  skippedRows: number
  totals: {
    billedCredits: number
    nonBilledCredits: number
    totalCredits: number
  }
  environments: EnvironmentCreditTotals[]
  /**
   * Headers present in the file that matched no known field. Surfaced so an
   * export format change is visible rather than silently dropping a column.
   */
  unmappedHeaders: string[]
  /** Known fields absent from the file. */
  missingFields: string[]
}

export class CreditImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CreditImportError'
  }
}

/**
 * Discriminated result for callers that must not read text off a caught error.
 *
 * A malformed upload is expected input, not an exceptional condition, and API
 * routes are forbidden from echoing `error.message` from a catch binding
 * (`pnpm run check:raw-errors`). Returning the message as data keeps the
 * actionable "this is not a credit report" wording without ever routing
 * caught-error text into a response body.
 */
export type CreditImportParseResult =
  | { ok: true; data: CreditImportResult }
  | { ok: false; error: string }

/**
 * Parse a credit CSV, returning a result instead of throwing.
 *
 * Only {@link CreditImportError} is converted — an unexpected failure still
 * throws so it reaches the route's `toClientError` handler and is logged.
 */
export function safeParseCreditReportCsv(csvText: string): CreditImportParseResult {
  try {
    return { ok: true, data: parseCreditReportCsv(csvText) }
  } catch (err) {
    if (err instanceof CreditImportError) {
      // Authored in this module from the file's own shape; carries no upstream
      // or tenant data, which is why it is safe to surface.
      return { ok: false, error: err.message }
    }
    throw err
  }
}

/**
 * Normalize a header for matching: strip the BOM, lowercase, and drop every
 * character that is not a letter or digit. This collapses "Non-billed credits",
 * "Non billed Credits" and "NonBilledCredits" onto one key.
 */
function normalizeHeader(header: string): string {
  return header
    .replace(/^\uFEFF/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

/**
 * Alias table. Order does not matter; the first header whose normalized form
 * appears in a field's alias list wins that field.
 *
 * Aliases are deliberately over-inclusive — a header this table does not know
 * costs a dropped column, while a spurious alias would need to collide with a
 * real header to cause harm.
 */
const FIELD_ALIASES: Record<keyof CreditRow, string[]> = {
  agentName: ['resourcename', 'agentname', 'agent', 'botname', 'copilotname'],
  agentId: ['resourceid', 'agentid', 'botid', 'copilotid', 'agentidentifier'],
  product: ['product', 'productname'],
  aiFeature: ['aifeature', 'aifeaturename', 'feature', 'featurename'],
  billedCredits: [
    'billedcredits',
    'billedcredit',
    'billedcreditsconsumed',
    'billedmessages',
    'billed',
    'consumed',
    'billedquantity',
  ],
  nonBilledCredits: [
    'nonbilledcredits',
    'nonbilledcredit',
    'nonbilledcreditsconsumed',
    'nonbilledmessages',
    'nonbilled',
    'nonbillablequantity',
    'nonbillablecredits',
  ],
  channel: ['channel', 'channelname'],
  knowledgeSource: ['knowledgesource', 'knowledgesources', 'knowledge', 'knowledgeused'],
  toolUsed: ['toolused', 'tool', 'toolname', 'toolsused'],
  llmModel: ['llmmodel', 'model', 'modelname', 'llm'],
  scenarioName: ['scenarioname', 'scenario'],
  environmentId: ['environmentid', 'envid', 'environmentidentifier', 'environment'],
  environmentName: ['environmentname', 'envname', 'environmentdisplayname'],
}

/** Fields whose absence makes the file useless for guardrail evaluation. */
const REQUIRED_FIELDS: (keyof CreditRow)[] = ['billedCredits', 'nonBilledCredits']

/**
 * RFC 4180 CSV reader.
 *
 * Hand-rolled rather than adding a dependency: the export contains agent names
 * and scenario names that routinely carry commas and quotes, so a naive
 * `split(',')` misaligns every column after the first such row — which would
 * show up as credits landing in the wrong environment, not as a parse error.
 */
function parseCsv(text: string): string[][] {
  try {
    return parseCsvRecords(text, { maxRecords: 50_001, maxFields: 256 })
      .filter(row => row.some(cell => cell.trim().length > 0))
  } catch (error) {
    if (error instanceof CsvLimitError) throw new CreditImportError('The CSV exceeds 50,000 rows or 256 columns.')
    throw new CreditImportError('The CSV has malformed quoting.')
  }
}

/**
 * Parse a numeric cell.
 *
 * Permit invariant decimals and properly grouped legacy thousands separators.
 * Missing and malformed quantities cannot safely participate in guardrails.
 */
function parseNumber(value: string | undefined): number {
  const text = value?.trim() ?? ''
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) {
    throw new CreditImportError('A credit quantity is missing or invalid. Both billed and nonbilled values must be numeric.')
  }
  const parsed = Number(text.replace(/,/g, ''))
  if (!Number.isFinite(parsed) || Math.abs(parsed) > Number.MAX_SAFE_INTEGER / 100) {
    throw new CreditImportError('A credit quantity exceeds the supported numeric range.')
  }
  return parsed
}

function trimmed(value: string | undefined): string | undefined {
  const t = value?.trim()
  return t && t.length > 0 ? t : undefined
}

/**
 * Environment identity key. The export sometimes carries only the environment
 * name, so fall back to it rather than dropping otherwise-valid rows.
 */
function environmentKey(row: CreditRow): string | null {
  return row.environmentId?.trim() || row.environmentName?.trim() || null
}

/**
 * Parse a Copilot credit consumption CSV and aggregate it per environment.
 *
 * Throws {@link CreditImportError} only when the file cannot be interpreted at
 * all. A file that parses but is missing optional columns succeeds and reports
 * the gaps in `missingFields`.
 */
export function parseCreditReportCsv(csvText: string): CreditImportResult {
  const rows = parseCsv(csvText)

  if (rows.length === 0) {
    throw new CreditImportError('The file is empty.')
  }

  const headerRow = rows[0]
  const normalizedHeaders = headerRow.map(normalizeHeader)

  const columnToField = new Map<number, keyof CreditRow>()
  const claimedFields = new Set<keyof CreditRow>()

  normalizedHeaders.forEach((normalized, index) => {
    if (!normalized) return
    for (const [field, aliases] of Object.entries(FIELD_ALIASES) as [
      keyof CreditRow,
      string[],
    ][]) {
      if (aliases.includes(normalized)) {
        if (claimedFields.has(field)) throw new CreditImportError(`Multiple columns identify ${field}; remove ambiguous duplicates before importing.`)
        columnToField.set(index, field)
        claimedFields.add(field)
        return
      }
    }
  })

  const missingRequired = REQUIRED_FIELDS.filter((field) => !claimedFields.has(field))
  if (missingRequired.length > 0) {
    throw new CreditImportError(
      'The report must contain both billed and nonbilled credit columns. ' +
        'Use a FeatureDetailsPerResource CSV or a compatible per-agent admin-center export.'
    )
  }

  const unmappedHeaders = headerRow
    .filter((_, index) => !columnToField.has(index))
    .map((h) => h.trim())
    .filter((h) => h.length > 0)

  const missingFields = (Object.keys(FIELD_ALIASES) as (keyof CreditRow)[]).filter(
    (field) => !claimedFields.has(field)
  )

  const byEnvironment = new Map<string, EnvironmentCreditTotals & { agents: Set<string> }>()
  let billedTotal = 0
  let nonBilledTotal = 0
  let skippedRows = 0
  let rowCount = 0

  for (let r = 1; r < rows.length; r += 1) {
    const cells = rows[r]
    if (cells.length !== headerRow.length) throw new CreditImportError('A CSV row does not match the header column count.')
    const row: CreditRow = { billedCredits: 0, nonBilledCredits: 0 }

    columnToField.forEach((field, index) => {
      const raw = cells[index]
      if (field === 'billedCredits') {
        row.billedCredits = parseNumber(raw)
      } else if (field === 'nonBilledCredits') {
        row.nonBilledCredits = parseNumber(raw)
      } else {
        row[field] = trimmed(raw)
      }
    })

    rowCount += 1
    billedTotal += row.billedCredits
    nonBilledTotal += row.nonBilledCredits

    const key = environmentKey(row)
    if (!key) {
      // Counted, not silently dropped: tenant totals stay correct even when a
      // row cannot be attributed to an environment.
      skippedRows += 1
      continue
    }

    const existing = byEnvironment.get(key)
    if (existing) {
      existing.billedCredits += row.billedCredits
      existing.nonBilledCredits += row.nonBilledCredits
      existing.totalCredits += row.billedCredits + row.nonBilledCredits
      if (row.agentId || row.agentName) existing.agents.add(row.agentId || row.agentName || '')
      if (!existing.environmentName && row.environmentName) {
        existing.environmentName = row.environmentName
      }
    } else {
      const agents = new Set<string>()
      if (row.agentId || row.agentName) agents.add(row.agentId || row.agentName || '')
      byEnvironment.set(key, {
        environmentId: row.environmentId?.trim() || key,
        environmentName: row.environmentName,
        billedCredits: row.billedCredits,
        nonBilledCredits: row.nonBilledCredits,
        totalCredits: row.billedCredits + row.nonBilledCredits,
        agentCount: 0,
        agents,
      })
    }
  }

  const environments: EnvironmentCreditTotals[] = Array.from(byEnvironment.values())
    .map(({ agents, ...env }) => ({ ...env, agentCount: agents.size }))
    .sort((a, b) => b.totalCredits - a.totalCredits)

  return {
    rowCount,
    skippedRows,
    totals: {
      billedCredits: billedTotal,
      nonBilledCredits: nonBilledTotal,
      totalCredits: billedTotal + nonBilledTotal,
    },
    environments,
    unmappedHeaders,
    missingFields,
  }
}

/** Match an environment identifier the way the licensing export spells it. */
export function normalizeEnvironmentKey(value: string): string {
  return value.trim().split('/').pop()?.toLowerCase() || value.trim().toLowerCase()
}

/**
 * Look up one environment's credits in an import, tolerating the export
 * carrying either the GUID or the display name.
 */
export function findEnvironmentCredits(
  environments: EnvironmentCreditTotals[],
  environmentId: string,
  environmentName?: string
): EnvironmentCreditTotals | null {
  const wantedId = normalizeEnvironmentKey(environmentId)
  const wantedName = environmentName?.trim().toLowerCase()

  return (
    environments.find((env) => normalizeEnvironmentKey(env.environmentId) === wantedId) ||
    (wantedName
      ? (() => {
        const matches = environments.filter(env => {
          const key = normalizeEnvironmentKey(env.environmentId)
          return !GUID_RE.test(key) && !/^default-/i.test(key) && env.environmentName?.trim().toLowerCase() === wantedName
        })
        return matches.length === 1 ? matches[0] : null
      })()
      : null)
  )
}
