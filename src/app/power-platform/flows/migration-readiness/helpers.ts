import type { Severity } from '@/lib/power-platform/readiness/severity'
import {
  READINESS_STATUS_LABEL,
  type FlowReadiness,
  type ReadinessStatus,
  type ReasonSeverity,
} from '@/lib/power-platform/flow-migration-readiness'

export const STATUS_SEVERITY: Record<ReadinessStatus, Severity> = {
  blocked: 'critical',
  unknown: 'unknown',
  'ready-with-manual-steps': 'warning',
  ready: 'ok',
  'out-of-scope': 'info',
}

export const REASON_SEVERITY_LABEL: Record<ReasonSeverity, string> = {
  blocker: 'Blocks the move',
  unknown: 'Unknown',
  manual: 'Manual step',
  info: 'Note',
  scope: 'Out of scope',
}

export const REASON_SEVERITY: Record<ReasonSeverity, Severity> = {
  blocker: 'critical',
  unknown: 'unknown',
  manual: 'warning',
  info: 'info',
  scope: 'info',
}

export type StatusFilter = 'all' | ReadinessStatus
export type SolutionFilter = 'all' | 'yes' | 'no' | 'unknown'

export interface FlowFilters {
  status: StatusFilter
  solution: SolutionFilter
  premiumOnly: boolean
}

export const DEFAULT_FILTERS: FlowFilters = { status: 'all', solution: 'all', premiumOnly: false }

export function filterFlows(flows: readonly FlowReadiness[], filters: FlowFilters): FlowReadiness[] {
  return flows.filter((flow) => {
    if (filters.status !== 'all' && flow.status !== filters.status) return false
    if (filters.solution !== 'all' && flow.solutionAware !== filters.solution) return false
    if (filters.premiumOnly && !(flow.premiumConnectorCount && flow.premiumConnectorCount > 0)) return false
    return true
  })
}

export function solutionText(flow: FlowReadiness): string {
  if (flow.solutionAware === 'unknown') return 'Unknown'
  if (flow.solutionAware === 'no') return 'No (My flows)'
  const names = flow.solutions?.map((solution) => `${solution.displayName}${solution.isManaged ? ' (managed)' : ' (unmanaged)'}`)
  if (flow.managed === 'yes') return `Yes, managed${names?.length ? `: ${names.join('; ')}` : ''}`
  return names?.length ? `Yes: ${names.join('; ')}` : 'Yes'
}

export function connectorsText(flow: FlowReadiness): string {
  if (flow.connectors === null) return 'Unavailable'
  if (flow.connectors.length === 0) return 'None'
  return flow.connectors
    .map((connector) => `${connector.displayName}${connector.tier === 'Premium' ? ' (premium)' : ''}`)
    .join('; ')
}

export function dlpText(flow: FlowReadiness): string {
  switch (flow.dlp.state) {
    case 'pass':
      return 'No conflict found'
    case 'violation':
      return 'Would be blocked'
    case 'unknown':
      return 'Unknown'
    default:
      return 'Not evaluated'
  }
}

export function triggerText(flow: FlowReadiness): string {
  if (!flow.trigger) return 'Not reported'
  return flow.triggerCount && flow.triggerCount > 1 ? `${flow.trigger.label} (+${flow.triggerCount - 1} more)` : flow.trigger.label
}

export function childFlowText(flow: FlowReadiness): string {
  if (flow.childFlows.state === 'detected') return `${flow.childFlows.count} referenced`
  if (flow.childFlows.state === 'none-detected') return 'None detected'
  return 'Unknown'
}

export function statusText(flow: FlowReadiness): string {
  return READINESS_STATUS_LABEL[flow.status]
}

/** Short count summary for the table; the expandable row has the full reasons. */
export function findingsSummary(flow: FlowReadiness): string {
  const count = (severity: string) => flow.reasons.filter((reason) => reason.severity === severity).length
  const parts: string[] = []
  const blockers = count('blocker')
  const unknowns = count('unknown')
  if (blockers > 0) parts.push(`${blockers} ${blockers === 1 ? 'blocker' : 'blockers'}`)
  if (unknowns > 0) parts.push(`${unknowns} unknown`)
  if (flow.manualSteps.length > 0) parts.push(`${flow.manualSteps.length} manual ${flow.manualSteps.length === 1 ? 'step' : 'steps'}`)
  if (count('scope') > 0) return 'Out of scope'
  return parts.length > 0 ? parts.join(', ') : 'None'
}

/** One plain-text row per flow for the CSV export. The table export neutralizes spreadsheet formulas. */
export function exportReasons(flow: FlowReadiness): string {
  return flow.reasons.filter((reason) => reason.severity !== 'info').map((reason) => reason.message).join(' | ')
}
