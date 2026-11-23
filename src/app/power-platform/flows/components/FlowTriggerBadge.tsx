'use client'

import { ConnectorBadgeStrip, connectorIconUriFromId } from '../../environments/utils/connectorBadges'
import { formatTriggerSummaryText, type FlowTriggerCategory, type FlowTriggerSummary } from '../flowTriggerSummary'

const CATEGORY_STYLES: Record<FlowTriggerCategory, string> = {
  manual: 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)',
  scheduled: 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text) ring-1 ring-inset ring-(--portal-standard-info-text)/40',
  automated: 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)',
  http: 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
  powerapps: 'bg-(--portal-standard-surface) text-(--portal-standard-text) ring-1 ring-inset ring-(--portal-standard-border)',
  agent: 'bg-(--portal-standard-accent)/15 text-(--portal-standard-text) ring-1 ring-inset ring-(--portal-standard-accent)/50',
  other: 'bg-(--portal-standard-surface) text-(--portal-standard-text)',
  unknown: 'bg-(--portal-standard-surface) text-(--portal-standard-muted)',
}

interface FlowTriggerBadgeProps {
  summaries: FlowTriggerSummary[]
  className?: string
}

/** Shows how a flow starts: its category in text, plus the connector for connector triggers. */
export default function FlowTriggerBadge({ summaries, className = '' }: FlowTriggerBadgeProps) {
  const primary = summaries[0]
  const category = primary?.category ?? 'unknown'
  const categoryLabel = primary?.categoryLabel ?? 'Unknown'
  const detail = primary?.category === 'automated' ? primary.connectorName ?? primary.label : null
  const extra = summaries.length > 1 ? ` +${summaries.length - 1}` : ''
  const fullText = formatTriggerSummaryText(summaries)

  return (
    <span
      title={`Trigger: ${fullText}`}
      className={`inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${CATEGORY_STYLES[category]} ${className}`}
    >
      {primary?.connectorId && (
        <ConnectorBadgeStrip
          compact
          connectors={[{ id: primary.connectorId, displayName: primary.connectorName ?? primary.connectorId, iconUri: connectorIconUriFromId(primary.connectorId, primary.connectorIconUri) }]}
        />
      )}
      <span className="sr-only">Trigger: </span>
      <span className="truncate">{detail ? `${categoryLabel} · ${detail}` : categoryLabel}{extra}</span>
    </span>
  )
}
