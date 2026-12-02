'use client'

import { useMemo } from 'react'

import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import {
  PROVIDER_LABELS,
  type EnvironmentTelemetryRow,
  type OverviewPayload,
} from '@/lib/power-platform/environment-telemetry/types'

import { OriginTag, StatusBadge, dash, formatInt, formatMs, formatPercent, rateClass, statusMeta } from './format'

function when(value: string | null): string {
  if (!value) return dash
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? dash : date.toLocaleString()
}

function exportSummary(row: EnvironmentTelemetryRow): string {
  if (!row.exports.length) return dash
  const names = [...new Set(row.exports.map((entry) => (entry.provider === 'other' ? entry.label : PROVIDER_LABELS[entry.provider])))]
  const problems = row.exports.flatMap((entry) => entry.scenarios).filter((scenario) => !/^connected$/i.test(scenario.state)).length
  return `${names.join(', ')}${problems ? ` (${problems} not connected)` : ''}`
}

interface Props {
  rows: EnvironmentTelemetryRow[]
  basis: OverviewPayload['discovery']['basis']
  selectedId: string | null
  onSelect: (environmentId: string) => void
  loading?: boolean
}

/** One row per environment: destination, status, failure rate, latency, and last telemetry. */
export default function OverviewTable({ rows, basis, selectedId, onSelect, loading }: Props) {
  const columns = useMemo<DataTableColumn<EnvironmentTelemetryRow>[]>(() => [
    {
      key: 'environment', header: 'Environment', rowHeader: true, sortable: true, sortValue: (row) => row.displayName,
      exportValue: (row) => row.displayName, className: 'max-w-[240px]',
      cell: (row) => (
        <>
          <button
            type="button"
            onClick={() => onSelect(row.environmentId)}
            aria-pressed={row.environmentId === selectedId}
            aria-label={`Show telemetry details for ${row.displayName}`}
            className="max-w-full truncate rounded text-left font-medium text-(--portal-standard-info-text) underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {row.displayName}
          </button>
          <span className="block text-xs text-(--portal-standard-muted)">{[row.sku, row.isManaged ? 'Managed' : null].filter(Boolean).join(' · ') || dash}</span>
        </>
      ),
    },
    {
      key: 'status', header: 'Status', sortable: true, sortValue: (row) => statusMeta(row.status, basis).rank,
      exportValue: (row) => `${statusMeta(row.status, basis).label}${row.reason ? ` - ${row.reason}` : ''}`, className: 'max-w-[320px]',
      cell: (row) => (
        <>
          <StatusBadge status={row.status} basis={basis} />
          {row.reason && <span className="mt-1 block text-xs text-(--portal-standard-muted) [overflow-wrap:anywhere]" title={row.reason}>{row.reason}</span>}
        </>
      ),
    },
    {
      key: 'destination', header: 'Destination', sortable: true, sortValue: (row) => row.destinations[0]?.name ?? '',
      exportValue: (row) => row.destinations.map((destination) => `${destination.name} (${destination.origin})`).join('; '),
      className: 'max-w-[240px]',
      cell: (row) => row.destinations.length === 0 ? dash : (
        <>
          <span className="block truncate" title={row.destinations[0].resourceId}>{row.destinations[0].name}</span>
          <OriginTag origin={row.destinations[0].origin} />
          {row.destinations.length > 1 && <span className="ml-1 text-xs text-(--portal-standard-muted)">+{row.destinations.length - 1} more</span>}
        </>
      ),
    },
    {
      key: 'errorRate', header: 'Failed operations', numeric: true, sortable: true, sortValue: (row) => row.errorRatePct ?? -1,
      exportValue: (row) => row.errorRatePct ?? '',
      cell: (row) => <span className={rateClass(row.errorRatePct)} title={row.failed !== null ? `${formatInt(row.failed)} failed` : undefined}>{formatPercent(row.errorRatePct)}</span>,
    },
    { key: 'operations', header: 'Operations', numeric: true, sortable: true, sortValue: (row) => row.operations ?? -1, exportValue: (row) => row.operations ?? '', cell: (row) => formatInt(row.operations) },
    { key: 'p95', header: 'Dataverse p95', numeric: true, sortable: true, sortValue: (row) => row.p95Ms ?? -1, exportValue: (row) => row.p95Ms ?? '', cell: (row) => formatMs(row.p95Ms) },
    { key: 'lastSeen', header: 'Last telemetry', sortable: true, sortValue: (row) => row.lastSeen ?? '', exportValue: (row) => row.lastSeen ?? '', className: 'whitespace-nowrap text-xs', cell: (row) => when(row.lastSeen) },
    { key: 'exports', header: 'Exports', sortable: true, sortValue: (row) => exportSummary(row), exportValue: (row) => exportSummary(row), className: 'max-w-[220px] text-xs', cell: (row) => exportSummary(row) },
  ], [basis, onSelect, selectedId])

  return (
    <DataTable
      caption="Environment telemetry overview"
      columns={columns}
      rows={rows}
      getRowKey={(row) => row.environmentId}
      loading={loading}
      defaultSort={{ key: 'status', direction: 'asc' }}
      search={{ label: 'Search environments', searchValue: (row) => `${row.displayName} ${row.destinations.map((destination) => destination.name).join(' ')}` }}
      exportFileName="environment-telemetry-overview"
      emptyMessage="No environments were returned for your account."
    />
  )
}
