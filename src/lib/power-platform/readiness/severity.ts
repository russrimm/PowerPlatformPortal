import type { EvidenceFinding, ReadinessAssessment } from './contracts'

export type Severity = 'critical' | 'warning' | 'unknown' | 'info' | 'ok'

export const SEVERITY_ORDER: readonly Severity[] = ['critical', 'warning', 'unknown', 'info', 'ok']

export const SEVERITY_LABELS: Record<Severity, string> = {
  critical: 'Critical',
  warning: 'Warning',
  unknown: 'Incomplete',
  info: 'Information',
  ok: 'Ready for review',
}

type FindingStatus = EvidenceFinding['status'] | ReadinessAssessment['status']

export function statusSeverity(status: FindingStatus): Severity {
  switch (status) {
    case 'blocked': return 'critical'
    case 'needs-configuration': return 'warning'
    case 'incomplete':
    case 'evidence-incomplete': return 'unknown'
    case 'info': return 'info'
    case 'ready-for-review': return 'ok'
  }
}

export function checkerSeverity(level: 'none' | 'note' | 'warning' | 'error'): Severity {
  if (level === 'error') return 'critical'
  if (level === 'warning') return 'warning'
  return 'info'
}

export function evaluationOutcomeSeverity(outcome: 'passed' | 'failed' | 'error' | 'unverified'): Severity {
  if (outcome === 'failed' || outcome === 'error') return 'critical'
  if (outcome === 'passed') return 'ok'
  return 'unknown'
}

export function evaluationStateSeverity(state: string): Severity | null {
  if (state === 'Failed') return 'critical'
  if (state === 'Abandoned' || state === 'Cancelled') return 'warning'
  if (state === 'Queued' || state === 'InProgress' || state === 'Unknown') return 'unknown'
  return null
}

export function evidenceStatusSeverity(status: 'available' | 'partial' | 'unsupported'): Severity {
  if (status === 'partial') return 'warning'
  if (status === 'unsupported') return 'unknown'
  return 'info'
}

// Pipeline status labels come from a fixed server mapping; only unambiguous failure and
// not-yet-complete states are flagged so an unrecognized label is shown as plain text.
export function pipelineStatusSeverity(label: string): Severity | null {
  if (/^(failed|error)/i.test(label)) return 'critical'
  if (/^(not started|pending|started)$/i.test(label)) return 'unknown'
  return null
}

export function countBySeverity(findings: readonly Pick<EvidenceFinding, 'status'>[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { critical: 0, warning: 0, unknown: 0, info: 0, ok: 0 }
  for (const finding of findings) counts[statusSeverity(finding.status)] += 1
  return counts
}

// Stable: findings with equal severity keep the order the server returned them in.
export function sortBySeverity<T extends Pick<EvidenceFinding, 'status'>>(findings: readonly T[]): T[] {
  return findings
    .map((finding, index) => ({ finding, index, rank: SEVERITY_ORDER.indexOf(statusSeverity(finding.status)) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(entry => entry.finding)
}
