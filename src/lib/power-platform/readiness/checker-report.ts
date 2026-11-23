import { z } from 'zod'
import { redactSensitive } from '@/lib/errorReport'

export const MAX_CHECKER_REPORT_BYTES = 8 * 1024 * 1024
const MAX_DISPLAYED_FINDINGS = 500
const text = z.string().max(32768)
const message = z.object({ text: text.optional(), markdown: text.optional() })
const descriptor = z.object({
  id: text,
  defaultConfiguration: z.object({ level: z.enum(['none', 'note', 'warning', 'error']).optional() }).optional(),
})
const reportSchema = z.object({
  version: z.enum(['2.0.0', '2.1.0']),
  runs: z.array(z.object({
    tool: z.object({
      driver: z.object({ name: text, version: text.optional(), rules: z.array(descriptor).max(10000).optional() }),
    }),
    invocations: z.array(z.object({
      executionSuccessful: z.boolean().optional(),
      toolExecutionNotifications: z.array(z.object({ level: text.optional() })).max(10000).optional(),
      toolConfigurationNotifications: z.array(z.object({ level: text.optional() })).max(10000).optional(),
    })).max(100).optional(),
    results: z.array(z.object({
      ruleId: text.optional(),
      ruleIndex: z.number().int().min(0).optional(),
      level: z.enum(['none', 'note', 'warning', 'error']).optional(),
      message,
      suppressions: z.array(z.unknown()).max(100).optional(),
      locations: z.array(z.object({
        physicalLocation: z.object({
          artifactLocation: z.object({ uri: text.optional() }).optional(),
          region: z.object({ startLine: z.number().int().positive().optional() }).optional(),
        }).optional(),
      })).max(100).optional(),
    })).max(50000).optional(),
  })).min(1).max(16),
})

export interface CheckerFinding {
  rule: string
  level: 'none' | 'note' | 'warning' | 'error'
  message: string
  location: string
  suppressed: boolean
}

export interface CheckerReport {
  tools: string[]
  findings: CheckerFinding[]
  totalFindings: number
  suppressedFindings: number
  truncated: boolean
  status: 'partial' | 'unverified'
  warnings: string[]
}

function safeText(value: string): string {
  return redactSensitive(value).slice(0, 2000)
}

/** Imported SARIF is evidence supplied by the user, not a signed service result. */
export function parseCheckerReport(input: string): CheckerReport {
  if (new TextEncoder().encode(input).byteLength > MAX_CHECKER_REPORT_BYTES) {
    throw new Error('Checker reports must be 8 MB or smaller.')
  }
  let json: unknown
  try {
    json = JSON.parse(input)
  } catch {
    throw new Error('The selected file is not valid JSON.')
  }
  const parsed = reportSchema.safeParse(json)
  if (!parsed.success) throw new Error('Select a SARIF 2.0.0 or 2.1.0 report with a valid tool and results structure.')

  const findings: CheckerFinding[] = []
  const tools = new Set<string>()
  let totalFindings = 0
  let suppressedFindings = 0
  let partial = false
  let missingExecution = false
  for (const run of parsed.data.runs) {
    tools.add(safeText(`${run.tool.driver.name}${run.tool.driver.version ? ` ${run.tool.driver.version}` : ''}`))
    const invocations = run.invocations ?? []
    if (!invocations.length || invocations.some(invocation => invocation.executionSuccessful === undefined)) {
      missingExecution = true
    }
    if (run.results === undefined || invocations.some(invocation =>
      invocation.executionSuccessful === false ||
      [...(invocation.toolExecutionNotifications ?? []), ...(invocation.toolConfigurationNotifications ?? [])]
        .some(notification => notification.level === 'error' || notification.level === 'warning'),
    )) partial = true
    for (const result of run.results ?? []) {
      totalFindings += 1
      const suppressed = Boolean(result.suppressions?.length)
      if (suppressed) suppressedFindings += 1
      if (findings.length >= MAX_DISPLAYED_FINDINGS) continue
      const rules = run.tool.driver.rules ?? []
      const rule = result.ruleId ? rules.find(candidate => candidate.id === result.ruleId)
        : result.ruleIndex === undefined ? undefined : rules[result.ruleIndex]
      const physical = result.locations?.[0]?.physicalLocation
      // Never turn artifact locations (which can contain signed URLs) into links.
      const path = physical?.artifactLocation?.uri?.split(/[?#]/)[0] ?? ''
      findings.push({
        rule: safeText(result.ruleId ?? rule?.id ?? 'Unspecified rule'),
        level: result.level ?? rule?.defaultConfiguration?.level ?? 'warning',
        message: safeText(result.message.text ?? result.message.markdown ?? 'No description supplied.'),
        location: safeText(`${path}${physical?.region?.startLine ? `:${physical.region.startLine}` : ''}`),
        suppressed,
      })
    }
  }
  const truncated = totalFindings > findings.length
  const warnings = [
    'Imported evidence is not authenticated. Its tool name, scope, ruleset, exclusions, geography, and association with this solution must be reviewed.',
    'A Checker report does not establish target compatibility, connection access, or approval to deploy.',
  ]
  if (missingExecution) warnings.push('The report does not confirm successful execution for every invocation.')
  if (partial) warnings.push('The report contains missing results or execution/configuration warnings or failures. Evidence is incomplete.')
  if (truncated) warnings.push(`Only the first ${MAX_DISPLAYED_FINDINGS} findings are displayed. Review the original report for the remaining findings.`)
  if (suppressedFindings) warnings.push(`${suppressedFindings} findings have suppression metadata; they remain visible and counted.`)
  return {
    tools: [...tools], findings, totalFindings, suppressedFindings, truncated,
    status: partial || truncated ? 'partial' : 'unverified', warnings,
  }
}
