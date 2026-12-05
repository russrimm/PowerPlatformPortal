/**
 * Rolls probe results up into a summary, and into the plain-text copy.
 *
 * Client-safe. The text is built from the same fixed wording the page shows, so
 * it holds no token, tenant or object ID, user name, host name or setting value,
 * and can be pasted into a ticket or an email to an administrator.
 */

import { AREA_TITLES } from './catalog'
import { describeResult } from './presentation'
import type { OverallResult, ProbeResult, ReportSummary, SetupVerificationReport } from './types'

const ATTENTION = new Set(['needs_consent', 'needs_mfa', 'needs_role', 'unavailable'])

export function summarize(probes: readonly ProbeResult[]): ReportSummary {
  const automated = probes.filter(probe => probe.automated)
  const count = (status: ProbeResult['status']) => automated.filter(probe => probe.status === status).length
  const passed = count('passed')
  const passedPartial = automated.filter(probe => probe.status === 'passed' && probe.coverage === 'partial').length

  let overall: OverallResult
  if (automated.some(probe => probe.requirement === 'core' && probe.status !== 'passed')) overall = 'blocked'
  else if (automated.some(probe => ATTENTION.has(probe.status) || (probe.status === 'not_configured' && probe.requirement !== 'optional'))) {
    overall = 'attention'
  } else if (automated.some(probe => probe.status === 'not_run')) overall = 'incomplete'
  else overall = 'passed'

  return {
    automated: automated.length,
    passed,
    passedPartial,
    needsConsent: count('needs_consent'),
    needsMfa: count('needs_mfa'),
    needsRole: count('needs_role'),
    unavailable: count('unavailable'),
    notConfigured: count('not_configured'),
    notRun: count('not_run'),
    manual: probes.length - automated.length,
    overall,
  }
}

export const OVERALL_LABEL: Record<OverallResult, string> = {
  blocked: 'Core checks failed',
  attention: 'Needs attention',
  incomplete: 'Incomplete',
  passed: 'Automated checks passed',
}

export const OVERALL_SENTENCE: Record<OverallResult, string> = {
  blocked: 'At least one check that every page depends on did not pass. Fix those first.',
  attention: 'The core checks passed, but a feature check needs consent, a role, an extra sign-in step or a setting.',
  incomplete: 'Every check that ran passed, but some did not run. Run the verification again.',
  passed: 'Every automated check passed. The manual steps in the checklist still need a person.',
}

export function summaryCounts(summary: ReportSummary): string {
  const parts = [
    `${summary.passed} passed${summary.passedPartial ? ` (${summary.passedPartial} partial)` : ''}`,
    summary.needsConsent ? `${summary.needsConsent} need consent` : '',
    summary.needsMfa ? `${summary.needsMfa} need MFA` : '',
    summary.needsRole ? `${summary.needsRole} need a role` : '',
    summary.unavailable ? `${summary.unavailable} unavailable` : '',
    summary.notConfigured ? `${summary.notConfigured} not configured` : '',
    summary.notRun ? `${summary.notRun} not run` : '',
  ].filter(Boolean)
  return `${summary.automated} automated checks: ${parts.join(', ')}`
}

/** The copyable summary: plain text, no sensitive values. */
export function buildPlainTextSummary(report: SetupVerificationReport): string {
  const lines: string[] = [
    'Setup verification (read-only automated checks)',
    `Result: ${OVERALL_LABEL[report.summary.overall]}`,
    `Finished: ${report.finishedAt} (${(report.durationMs / 1000).toFixed(1)} s)`,
    summaryCounts(report.summary),
    '',
  ]

  const automated = report.probes.filter(probe => probe.automated)
  const areas = [...new Set(automated.map(probe => probe.area))]
  for (const area of areas) {
    lines.push(AREA_TITLES[area] ?? area)
    for (const probe of automated.filter(entry => entry.area === area)) {
      const view = describeResult(probe)
      lines.push(`  [${view.statusLabel}] ${probe.label}${probe.requirement === 'optional' ? ' (optional)' : ''}`)
      lines.push(`    ${view.detail}`)
      if (view.storageNote) lines.push(`    ${view.storageNote}`)
      for (const fact of probe.facts) lines.push(`    - ${fact.label}: ${fact.value}`)
      if (view.access) {
        lines.push(`    Who can fix it: ${view.access.fixerLabel}`)
        if (view.access.requirement) lines.push(`    What is needed: ${view.access.requirement}`)
      } else if (view.own) {
        lines.push(`    Who can fix it: ${view.own.fixerLabel}`)
        lines.push(`    Next: ${view.own.nextStep}`)
      }
    }
    lines.push('')
  }

  const manual = report.probes.filter(probe => !probe.automated)
  lines.push(`Manual steps not run by this page: ${manual.length} (docs/LIVE-ACCEPTANCE.md)`)
  for (const step of manual) lines.push(`  - ${step.label}`)
  lines.push('')
  lines.push('What this does not prove:')
  for (const limit of report.limits) lines.push(`  - ${limit}`)
  return lines.join('\n')
}
