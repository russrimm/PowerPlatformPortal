'use client'

import { useMemo, useState } from 'react'
import { ClientDataTable } from '@/components/ui/client-data-table'
import type { DataTableColumn } from '@/components/ui/data-table'
import { formatCalendarDate } from '@/lib/time'
import {
  READINESS_STATUS_LABEL,
  READINESS_STATUS_RANK,
  type FlowReadiness,
  type ReadinessStatus,
} from '@/lib/power-platform/flow-migration-readiness'
import FlowReadinessDetails from './FlowReadinessDetails'
import ReadinessStatusBadge from './ReadinessStatusBadge'
import {
  childFlowText,
  connectorsText,
  DEFAULT_FILTERS,
  dlpText,
  exportReasons,
  filterFlows,
  findingsSummary,
  solutionText,
  statusText,
  triggerText,
  type FlowFilters,
  type SolutionFilter,
  type StatusFilter,
} from './helpers'

const STATUS_OPTIONS: StatusFilter[] = ['all', 'blocked', 'unknown', 'ready-with-manual-steps', 'ready', 'out-of-scope']

function timeOrNull(value: string | null): number | null {
  if (!value) return null
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : time
}

function dlpClass(flow: FlowReadiness): string {
  if (flow.dlp.state === 'violation') return 'portal-badge portal-badge-danger'
  return 'portal-badge portal-badge-neutral portal-badge-plain'
}

/** Table columns, also used by the CSV export. Cell text is untrusted; the export neutralizes spreadsheet formulas. */
export function readinessColumns(): DataTableColumn<FlowReadiness>[] {
  return [
    {
      key: 'name',
      header: 'Flow',
      label: 'Flow',
      rowHeader: true,
      sortable: true,
      disableHiding: true,
      sortValue: (flow) => flow.displayName,
      exportValue: (flow) => flow.displayName,
      className: 'min-w-48 font-medium',
      cell: (flow) => <span className="wrap-anywhere">{flow.displayName}</span>,
    },
    {
      key: 'status',
      header: 'Readiness',
      label: 'Readiness',
      sortable: true,
      sortValue: (flow) => READINESS_STATUS_RANK[flow.status],
      exportValue: (flow) => statusText(flow),
      className: 'whitespace-nowrap',
      cell: (flow) => <ReadinessStatusBadge status={flow.status} />,
    },
    {
      key: 'solution',
      header: 'In a solution',
      label: 'In a solution',
      sortable: true,
      sortValue: (flow) => solutionText(flow),
      exportValue: (flow) => solutionText(flow),
      className: 'min-w-40',
      cell: (flow) => <span className="wrap-anywhere">{solutionText(flow)}</span>,
    },
    {
      key: 'state',
      header: 'State',
      label: 'State',
      sortable: true,
      sortValue: (flow) => flow.state,
      exportValue: (flow) => flow.state ?? '',
      className: 'whitespace-nowrap',
      cell: (flow) => flow.state ?? 'Not reported',
    },
    {
      key: 'trigger',
      header: 'Trigger',
      label: 'Trigger',
      sortable: true,
      sortValue: (flow) => triggerText(flow),
      exportValue: (flow) => triggerText(flow),
      className: 'min-w-40',
      cell: (flow) => <span className="wrap-anywhere">{triggerText(flow)}</span>,
    },
    {
      key: 'connectors',
      header: 'Connectors',
      label: 'Connectors',
      sortable: true,
      sortValue: (flow) => (flow.connectors === null ? null : flow.connectors.length),
      exportValue: (flow) => connectorsText(flow),
      className: 'min-w-40',
      cell: (flow) => {
        if (flow.connectors === null) return 'Unavailable'
        if (flow.connectors.length === 0) return 'None'
        const premium = flow.premiumConnectorCount ?? 0
        return (
          <span className="wrap-anywhere">
            {flow.connectors.length} {flow.connectors.length === 1 ? 'connector' : 'connectors'}
            {premium > 0 ? `, ${premium} premium` : ''}
          </span>
        )
      },
    },
    {
      key: 'dlp',
      header: 'Target data policy',
      label: 'Target data policy',
      sortable: true,
      sortValue: (flow) => dlpText(flow),
      exportValue: (flow) => dlpText(flow),
      className: 'whitespace-nowrap',
      cell: (flow) => <span className={dlpClass(flow)}>{dlpText(flow)}</span>,
    },
    {
      key: 'children',
      header: 'Other flows referenced',
      label: 'Other flows referenced',
      sortable: true,
      sortValue: (flow) => childFlowText(flow),
      exportValue: (flow) => childFlowText(flow),
      className: 'whitespace-nowrap',
      cell: (flow) => childFlowText(flow),
    },
    {
      key: 'owner',
      header: 'Owner',
      label: 'Owner',
      sortable: true,
      sortValue: (flow) => flow.owner,
      exportValue: (flow) => flow.owner ?? '',
      className: 'min-w-40',
      cell: (flow) => <span className="wrap-anywhere">{flow.owner ?? 'Not reported'}</span>,
    },
    {
      key: 'modified',
      header: 'Last modified',
      label: 'Last modified',
      sortable: true,
      sortValue: (flow) => timeOrNull(flow.lastModified),
      exportValue: (flow) => flow.lastModified ?? '',
      className: 'whitespace-nowrap',
      cell: (flow) => formatCalendarDate(flow.lastModified, 'Not reported'),
    },
    {
      key: 'findings',
      header: 'Findings',
      label: 'Findings',
      sortable: true,
      sortValue: (flow) => flow.reasons.filter((reason) => reason.severity === 'blocker' || reason.severity === 'unknown').length,
      exportHeader: 'Reasons and manual steps',
      exportValue: (flow) => [exportReasons(flow), ...flow.manualSteps].filter(Boolean).join(' | '),
      className: 'min-w-44',
      cell: (flow) => <span className="wrap-anywhere">{findingsSummary(flow)}</span>,
    },
  ]
}

const COLUMNS = readinessColumns()

export default function FlowReadinessTable({
  flows,
  scopeKey,
  sourceName,
  listComplete,
  shownCount,
}: {
  flows: FlowReadiness[]
  scopeKey: string
  sourceName: string
  listComplete: boolean
  shownCount: number
}) {
  const [filters, setFilters] = useState<{ scopeKey: string; value: FlowFilters }>({ scopeKey, value: DEFAULT_FILTERS })
  // Filters belong to one source/target pair; a different pair starts unfiltered.
  const active = filters.scopeKey === scopeKey ? filters.value : DEFAULT_FILTERS
  const setActive = (patch: Partial<FlowFilters>) => setFilters({ scopeKey, value: { ...active, ...patch } })

  const rows = useMemo(() => filterFlows(flows, active), [flows, active])

  return (
    <ClientDataTable<FlowReadiness>
      caption={`Cloud flows in ${sourceName} and their migration readiness`}
      rows={rows}
      columns={COLUMNS}
      getRowKey={(flow) => flow.id}
      state="ready"
      emptyMessage="This environment has no cloud flows. Nothing needs to move."
      filteredEmptyMessage="No flows match the current filters."
      defaultSort={{ key: 'status', direction: 'asc' }}
      searchLabel="Search flows by name, owner, connector, or solution"
      searchPlaceholder="Search flows"
      searchValue={(flow) =>
        `${flow.displayName} ${flow.owner ?? ''} ${connectorsText(flow)} ${solutionText(flow)} ${statusText(flow)}`
      }
      columnPickerKey="flow-migration-readiness-columns"
      exportFileName="flow-migration-readiness"
      truncation={{
        complete: listComplete,
        shownCount,
        noun: 'flows',
        action: 'Narrow the source environment or ask for a native export to reach the rest.',
      }}
      toolbar={(
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="fmr-status-filter" className="text-sm font-medium">Readiness</label>
            <select
              id="fmr-status-filter"
              className="portal-input min-h-10"
              value={active.status}
              onChange={(event) => setActive({ status: event.target.value as StatusFilter })}
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option === 'all' ? 'All statuses' : READINESS_STATUS_LABEL[option as ReadinessStatus]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="fmr-solution-filter" className="text-sm font-medium">In a solution</label>
            <select
              id="fmr-solution-filter"
              className="portal-input min-h-10"
              value={active.solution}
              onChange={(event) => setActive({ solution: event.target.value as SolutionFilter })}
            >
              <option value="all">Any</option>
              <option value="yes">Yes</option>
              <option value="no">No (My flows)</option>
              <option value="unknown">Unknown</option>
            </select>
          </div>
          <label className="flex min-h-10 items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={active.premiumOnly}
              onChange={(event) => setActive({ premiumOnly: event.target.checked })}
            />
            Premium connectors only
          </label>
        </div>
      )}
      expandable={{
        rowLabel: (flow) => flow.displayName,
        renderExpandedRow: (flow) => <FlowReadinessDetails flow={flow} />,
      }}
    />
  )
}
