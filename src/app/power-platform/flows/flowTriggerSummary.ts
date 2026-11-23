import { extractCloudFlowTriggers } from '@/lib/power-platform/cloudFlowTriggers'
import { connectorDisplayNameFromSlug, type ConnectorBadgeInfo } from '../environments/utils/connectorBadges'

export type FlowTriggerCategory =
  | 'manual'
  | 'scheduled'
  | 'automated'
  | 'http'
  | 'powerapps'
  | 'agent'
  | 'other'
  | 'unknown'

export interface FlowTriggerSummary {
  key: string
  category: FlowTriggerCategory
  /** Short, always-visible category text, for example "Manual" or "Automated". */
  categoryLabel: string
  /** Full description, for example "SharePoint: When an item is created". */
  label: string
  connectorId?: string
  connectorName?: string
  connectorIconUri?: string
  operation?: string
}

type JsonRecord = Record<string, unknown>

const UNKNOWN_SUMMARY: FlowTriggerSummary = {
  key: 'unknown',
  category: 'unknown',
  categoryLabel: 'Unknown',
  label: 'Trigger not reported',
}

const OPERATION_LABELS: Record<string, string> = {
  subscribewebhooktrigger: 'When a row is added, modified or deleted',
}

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function humanizeOperation(operationId: string): string {
  const known = OPERATION_LABELS[operationId.toLowerCase()]
  if (known) return known
  return operationId
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/^\w/, (char) => char.toUpperCase())
}

/** Finds the connector slug (for example `shared_sharepointonline`) a connector trigger runs on. */
function connectorSlugFromTrigger(trigger: JsonRecord): string {
  const inputs = isRecord(trigger.inputs) ? trigger.inputs : {}
  const host = isRecord(inputs.host) ? inputs.host : {}
  const api = isRecord(host.api) ? host.api : {}

  const direct = text(host.apiId) || text(api.id) || text(api.name) || text(host.connectionName)
  if (direct) return direct.split('?')[0].split('/').filter(Boolean).pop() ?? ''

  const connection = isRecord(host.connection) ? host.connection : {}
  const reference = text(connection.name) || text(connection.referenceName)
  const match = /\['(shared_[^']+)'\]/i.exec(reference)
  if (match) return match[1]
  return reference.startsWith('shared_') ? reference : ''
}

function describeRecurrence(trigger: JsonRecord): string {
  const recurrence = isRecord(trigger.recurrence) ? trigger.recurrence : {}
  const frequency = text(recurrence.frequency).toLowerCase()
  const interval = typeof recurrence.interval === 'number' ? recurrence.interval : Number(recurrence.interval)
  if (!frequency) return 'Recurrence'
  if (!Number.isFinite(interval) || interval <= 1) return `Recurrence: every ${frequency}`
  return `Recurrence: every ${interval} ${frequency}s`
}

function summarizeTrigger(key: string, trigger: JsonRecord, catalog?: Map<string, ConnectorBadgeInfo>): FlowTriggerSummary {
  const type = text(trigger.type).toLowerCase()
  const kind = text(trigger.kind).toLowerCase()

  if (type === 'request') {
    if (kind === 'button') return { key, category: 'manual', categoryLabel: 'Manual', label: 'Manual: run on demand' }
    if (kind === 'http') return { key, category: 'http', categoryLabel: 'HTTP request', label: 'When an HTTP request is received' }
    if (kind === 'powerapp') return { key, category: 'powerapps', categoryLabel: 'Power Apps', label: 'Power Apps: called from an app' }
    if (kind === 'virtualagent' || kind === 'skills') {
      return { key, category: 'agent', categoryLabel: 'Copilot Studio', label: 'Copilot Studio: called by an agent' }
    }
    return { key, category: 'other', categoryLabel: 'Request', label: kind ? `Request (${text(trigger.kind)})` : 'Request' }
  }

  if (type === 'recurrence') {
    return { key, category: 'scheduled', categoryLabel: 'Scheduled', label: describeRecurrence(trigger) }
  }

  if (type.includes('connection') || type === 'apiconnection') {
    const slug = connectorSlugFromTrigger(trigger)
    const normalized = slug.toLowerCase()
    const catalogEntry = normalized ? catalog?.get(normalized) : undefined
    const connectorName = catalogEntry?.displayName || (slug ? connectorDisplayNameFromSlug(slug) : '')
    const inputs = isRecord(trigger.inputs) ? trigger.inputs : {}
    const host = isRecord(inputs.host) ? inputs.host : {}
    const operationId = text(host.operationId)
    const operation = operationId ? humanizeOperation(operationId) : undefined
    const label = [connectorName, operation].filter(Boolean).join(': ') || 'Connector trigger'
    return {
      key,
      category: 'automated',
      categoryLabel: 'Automated',
      label,
      connectorId: normalized || undefined,
      connectorName: connectorName || undefined,
      connectorIconUri: catalogEntry?.iconUri,
      operation,
    }
  }

  if (type === 'http' || type === 'httpwebhook') {
    return { key, category: 'automated', categoryLabel: 'Automated', label: type === 'http' ? 'HTTP (polling)' : 'HTTP webhook' }
  }

  if (type) return { key, category: 'other', categoryLabel: 'Other', label: text(trigger.type) }
  return { ...UNKNOWN_SUMMARY, key }
}

/**
 * Describes how a cloud flow starts. Returns one entry per trigger found; an
 * empty array means the list item carried no readable trigger metadata, which
 * callers must present as unknown rather than as manual.
 */
export function summarizeFlowTriggers(flow: unknown, catalog?: Map<string, ConnectorBadgeInfo>): FlowTriggerSummary[] {
  return extractCloudFlowTriggers(flow).map(({ key, trigger }) => summarizeTrigger(key, trigger, catalog))
}

/** Same as {@link summarizeFlowTriggers} for a bare workflow definition `triggers` map. */
export function summarizeTriggerMap(triggers: unknown, catalog?: Map<string, ConnectorBadgeInfo>): FlowTriggerSummary[] {
  return summarizeFlowTriggers({ definition: { triggers } }, catalog)
}

/** Single-line text for tables and CSV exports. */
export function formatTriggerSummaryText(summaries: FlowTriggerSummary[]): string {
  if (summaries.length === 0) return UNKNOWN_SUMMARY.label
  const [first, ...rest] = summaries
  const head = first.category === 'automated' ? `Automated · ${first.label}` : first.label
  return rest.length > 0 ? `${head} (+${rest.length} more)` : head
}

export const UNKNOWN_FLOW_TRIGGER = UNKNOWN_SUMMARY
