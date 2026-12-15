'use client'

import { Callout } from '@/app/power-platform/readiness/components/Severity'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import type { CauseSummary } from '@/lib/power-platform/dataverseStorageCauses'

import { formatBytes } from '../../environments/utils/formatters'

export interface TopCausesPanelProps {
  causes: CauseSummary[]
  /** Which unit the causes are ranked in; rows are never presented as bytes. */
  unit: 'MB' | 'records'
  environmentName: string
}

const numberFormat = new Intl.NumberFormat('en-US')

function formatSize(size: number, unit: 'MB' | 'records'): string {
  return unit === 'MB' ? formatBytes(size) : `${numberFormat.format(size)} rows`
}

function ShareBar({ share }: { share: number }) {
  const percent = Math.max(0, Math.min(100, share * 100))
  return (
    <div className="flex items-center gap-2">
      <div aria-hidden="true" className="h-1.5 w-24 shrink-0 overflow-hidden rounded bg-(--portal-standard-border)/50">
        <div className="h-full bg-(--portal-standard-action)" style={{ width: `${Math.max(percent > 0 ? 2 : 0, percent)}%` }} />
      </div>
      <span className="text-xs tabular-nums text-(--portal-standard-text)">{percent < 1 && percent > 0 ? '<1%' : `${Math.round(percent)}%`}</span>
    </div>
  )
}

export default function TopCausesPanel({ causes, unit, environmentName }: TopCausesPanelProps) {
  const columns: DataTableColumn<CauseSummary>[] = [
    {
      key: 'cause',
      header: 'Cause',
      rowHeader: true,
      disableHiding: true,
      sortable: true,
      sortValue: (row) => row.label,
      exportValue: (row) => row.label,
      cell: (row, index) => (
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="w-6 shrink-0 pt-0.5 text-right text-[11px] tabular-nums text-(--portal-standard-muted)">
            {index + 1}
          </span>
          <div className="min-w-0">
            <div className="font-medium text-(--portal-standard-text)">
              {row.label}
              {row.hasCustomTables && (
                <span className="ml-2 rounded border border-(--portal-standard-border) px-1.5 py-0.5 text-[10px] font-medium text-(--portal-standard-muted)">
                  custom tables
                </span>
              )}
            </div>
            <div className="truncate text-[11px] text-(--portal-standard-muted)">
              {row.topTables.slice(0, 3).map((table) => table.name).join(', ')}
              {row.tableCount > 3 ? ` and ${row.tableCount - 3} more` : ''}
            </div>
          </div>
        </div>
      ),
    },
    {
      key: 'size',
      header: unit === 'MB' ? 'Size' : 'Rows',
      numeric: true,
      sortable: true,
      sortValue: (row) => row.size,
      exportValue: (row) => row.size,
      cell: (row) => <span className="font-semibold text-(--portal-standard-text)">{formatSize(row.size, unit)}</span>,
    },
    {
      key: 'share',
      header: 'Share',
      sortable: true,
      sortValue: (row) => row.share,
      exportValue: (row) => Number((row.share * 100).toFixed(2)),
      cell: (row) => <ShareBar share={row.share} />,
    },
    {
      key: 'tables',
      header: 'Tables',
      numeric: true,
      sortable: true,
      sortValue: (row) => row.tableCount,
      exportValue: (row) => row.tableCount,
      cell: (row) => <span className="tabular-nums text-(--portal-standard-text)">{numberFormat.format(row.tableCount)}</span>,
    },
  ]

  return (
    <div className="space-y-4">
      <p className="text-sm text-(--portal-standard-muted)">
        Tables grouped by what fills them, so you can act on a cause instead of a table list. This view only reads: nothing here deletes data.
        Open a row for what the data is, what an administrator can do about it, and the Microsoft Learn guidance.
      </p>

      {unit === 'records' && (
        <Callout severity="info" role="status" prefix="Ranked by rows.">
          Megabytes are not available for this environment, so causes are ranked by row count. Row count is a proxy for size, not the actual storage used.
        </Callout>
      )}

      <DataTable<CauseSummary>
        caption={`Top Dataverse storage causes in ${environmentName}`}
        columns={columns}
        rows={causes}
        getRowKey={(row) => row.id}
        defaultSort={{ key: 'size', direction: 'desc' }}
        emptyMessage="No tables were returned for this environment, so there are no causes to rank."
        expandable={{
          rowLabel: (row) => row.label,
          renderExpandedRow: (row) => (
            <div className="space-y-2 px-4 py-3 text-sm text-(--portal-standard-text)">
              <p>{row.summary}</p>
              <p>
                <span className="font-medium">What to do: </span>
                {row.action}
              </p>
              <p className="text-xs text-(--portal-standard-muted)">
                Largest tables:{' '}
                {row.topTables
                  .map((table) => `${table.displayName} (${table.name}${table.isCustom ? ', custom' : ''}) ${formatSize(table.size, unit)}`)
                  .join('; ')}
              </p>
              <p>
                <a className="underline" href={row.learnUrl} target="_blank" rel="noopener noreferrer">
                  Microsoft Learn guidance (opens in a new tab)
                </a>
              </p>
            </div>
          ),
        }}
      />
    </div>
  )
}
