import type { DataTableColumn } from '@/components/ui/data-table'
import { FLOW_NAME_LIMIT_REASON, FLOW_NAME_REASON, shortId } from '@/lib/power-platform/environment-telemetry/flows'
import {
  PROVIDER_LABELS,
  type FailingOperationRow,
  type FlowNameEntry,
} from '@/lib/power-platform/environment-telemetry/types'

import { dash, formatInt, formatPercent, formatWhen, rateClass } from './format'

/** What the failing-operations table needs to show flows by name. */
export interface FlowNameView {
  names: ReadonlyMap<string, FlowNameEntry>
  /** The lookup is still running. */
  loading: boolean
  /** The lookup request itself failed, so no per-flow status exists. */
  failed: boolean
  /** Flow IDs past the lookup limit. */
  overLimit: ReadonlySet<string>
}

export const NO_FLOW_NAMES: FlowNameView = { names: new Map(), loading: false, failed: false, overLimit: new Set() }

/** The resolved display name, or null when the ID is all there is. */
export function resolvedFlowName(row: FailingOperationRow, view: FlowNameView): string | null {
  const entry = row.flowId ? view.names.get(row.flowId) : undefined
  return entry?.status === 'ok' ? entry.name : null
}

/** Why a flow row still shows an ID, or null when it needs no explanation. */
export function unresolvedFlowReason(row: FailingOperationRow, view: FlowNameView): string | null {
  if (!row.flowId || resolvedFlowName(row, view)) return null
  const entry = view.names.get(row.flowId)
  if (entry && entry.status !== 'ok') return FLOW_NAME_REASON[entry.status]
  if (view.overLimit.has(row.flowId)) return FLOW_NAME_LIMIT_REASON
  if (view.loading) return 'Looking up the flow name…'
  return view.failed ? FLOW_NAME_REASON.unavailable : null
}

/**
 * Failing-operations columns. A cloud flow shows its name when Power Automate
 * returned one, with a shortened ID in its own column; the CSV carries the name
 * (or the ID when there is no name) and the full ID, so neither is lost.
 */
export function buildFailingColumns(view: FlowNameView): DataTableColumn<FailingOperationRow>[] {
  return [
    { key: 'provider', header: 'Source', sortable: true, sortValue: (r) => PROVIDER_LABELS[r.provider], cell: (r) => PROVIDER_LABELS[r.provider], className: 'whitespace-nowrap text-xs' },
    {
      key: 'operation', header: 'Operation', sortable: true, rowHeader: true, className: 'max-w-[320px]',
      sortValue: (r) => resolvedFlowName(r, view) ?? r.operation,
      exportValue: (r) => resolvedFlowName(r, view) ?? r.operation,
      cell: (r) => {
        const name = resolvedFlowName(r, view)
        const reason = unresolvedFlowReason(r, view)
        return (
          <>
            <span className="block truncate" title={name ? `${name} (${r.operation})` : r.operation}>{name ?? r.operation}</span>
            {reason && <span className="block text-xs text-(--portal-standard-muted)">{reason}</span>}
          </>
        )
      },
    },
    {
      key: 'flowId', header: 'Flow ID', sortable: true, sortValue: (r) => r.flowId ?? '', exportValue: (r) => r.flowId ?? '',
      className: 'whitespace-nowrap font-mono text-xs',
      cell: (r) => (r.flowId ? <span title={r.flowId}>{shortId(r.flowId)}</span> : dash),
    },
    { key: 'failed', header: 'Failed', numeric: true, sortable: true, sortValue: (r) => r.failed, cell: (r) => formatInt(r.failed) },
    { key: 'operations', header: 'Total', numeric: true, sortable: true, sortValue: (r) => r.operations, cell: (r) => formatInt(r.operations) },
    { key: 'rate', header: 'Failure rate', numeric: true, sortable: true, sortValue: (r) => r.failureRatePct, cell: (r) => <span className={rateClass(r.failureRatePct)}>{formatPercent(r.failureRatePct)}</span> },
    { key: 'code', header: 'Top result', sortable: true, sortValue: (r) => r.topResultCode ?? '', cell: (r) => r.topResultCode ?? dash, className: 'text-xs' },
    { key: 'first', header: 'First failed', sortable: true, sortValue: (r) => r.firstFailed ?? '', exportValue: (r) => r.firstFailed ?? '', cell: (r) => formatWhen(r.firstFailed), className: 'whitespace-nowrap text-xs' },
    { key: 'last', header: 'Last failed', sortable: true, sortValue: (r) => r.lastFailed ?? '', exportValue: (r) => r.lastFailed ?? '', cell: (r) => formatWhen(r.lastFailed), className: 'whitespace-nowrap text-xs' },
  ]
}
