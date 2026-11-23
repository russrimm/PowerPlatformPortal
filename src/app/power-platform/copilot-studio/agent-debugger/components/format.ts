import type {
  DebugRecommendation,
  DebugStepKind,
  DebugStepStatus,
} from '@/lib/copilot-studio/debugger/types'

export const STEP_KIND_LABELS: Record<DebugStepKind, string> = {
  topic: 'Topic',
  systemTopic: 'System topic',
  knowledge: 'Knowledge',
  tool: 'Tool',
  connector: 'Connector',
  flow: 'Flow',
  mcp: 'MCP server',
  code: 'Code',
  prompt: 'Custom prompt',
  reasoner: 'Reasoner',
  connectedAgent: 'Connected agent',
  unknown: 'Unclassified',
}

export const STEP_STATUS_LABELS: Record<DebugStepStatus, string> = {
  succeeded: 'Succeeded',
  finished: 'Finished (no status reported)',
  failed: 'Failed',
  cancelled: 'Cancelled',
  incomplete: 'Incomplete (no finish event)',
}

export function statusClass(status: DebugStepStatus): string {
  switch (status) {
    case 'succeeded':
      return 'portal-standard-status-success'
    case 'failed':
      return 'portal-standard-status-danger'
    case 'cancelled':
    case 'incomplete':
      return 'portal-standard-status-warning'
    default:
      return 'portal-standard-status-info'
  }
}

export const SEVERITY_LABELS: Record<DebugRecommendation['severity'], string> = {
  critical: 'High',
  warning: 'Medium',
  info: 'Low',
}

export function severityClass(severity: DebugRecommendation['severity']): string {
  if (severity === 'critical') return 'portal-standard-status-danger'
  if (severity === 'warning') return 'portal-standard-status-warning'
  return 'portal-standard-status-info'
}

/** Formats milliseconds; `precisionMs` of 1000 marks whole-second timestamps. */
export function formatDuration(ms: number | undefined, precisionMs?: number): string {
  if (ms === undefined) return 'Not recorded'
  if (precisionMs && precisionMs >= 1000 && ms < precisionMs) return 'Under 1 s'
  if (ms < 1000) return `${Math.round(ms)} ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds % 60)
  if (minutes < 60) return rest ? `${minutes} min ${rest} s` : `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return `${hours} h ${minutes % 60} min`
}

export function formatDateTime(ms: number | undefined): string {
  if (ms === undefined) return 'Not recorded'
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export function toJson(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}
