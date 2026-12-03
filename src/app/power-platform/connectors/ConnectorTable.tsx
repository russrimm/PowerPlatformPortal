'use client'

import { ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline'

import {
  DataTable,
  type DataTableColumn,
  type DataTableSort,
} from '@/components/ui/data-table'
import {
  connectorLearnUrl,
  tierLabel,
  type CatalogConnector,
  type CatalogSortKey,
} from '@/lib/power-platform/connectorCatalog'
import type { DataTableCsvColumn } from '@/lib/table/dataTableCsv'

import { ConnectorIcon, TierBadge } from './ConnectorCard'

export const TABLE_PAGE_SIZE = 100

export const connectorTableColumns: DataTableColumn<CatalogConnector>[] = [
  {
    key: 'displayName',
    header: 'Connector',
    sortable: true,
    disableHiding: true,
    rowHeader: true,
    cell: connector => (
      <div className="flex items-start gap-3">
        <ConnectorIcon connector={connector} size="sm" />
        <div className="min-w-56">
          <p className="font-medium text-(--portal-standard-text)">{connector.displayName}</p>
          {connector.description && (
            <p className="line-clamp-2 max-w-xl break-words text-xs text-(--portal-standard-muted)">{connector.description}</p>
          )}
        </div>
      </div>
    ),
    exportValue: connector => connector.displayName,
  },
  {
    key: 'publisher',
    header: 'Publisher',
    sortable: true,
    className: 'text-(--portal-standard-muted)',
    cell: connector => connector.publisher,
  },
  {
    key: 'tier',
    header: 'Tier',
    sortable: true,
    className: 'whitespace-nowrap',
    cell: connector => <TierBadge tier={connector.tier} />,
    exportValue: connector => tierLabel(connector.tier),
  },
  {
    key: 'docs',
    header: 'Docs',
    className: 'whitespace-nowrap',
    cell: connector => {
      const learnUrl = connectorLearnUrl(connector)
      return learnUrl ? (
        <a
          href={learnUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 rounded text-xs font-medium text-(--portal-standard-info-text) underline underline-offset-2"
        >
          Learn docs
          <ArrowTopRightOnSquareIcon aria-hidden="true" className="h-3 w-3" />
          <span className="sr-only"> for {connector.displayName} (opens in a new tab)</span>
        </a>
      ) : (
        <span className="text-xs text-(--portal-standard-muted)">No published page</span>
      )
    },
    exportValue: connector => connectorLearnUrl(connector) ?? '',
  },
]

/** Columns of the CSV export. It covers every connector that matches the filters, not just the visible page. */
export const CATALOG_CSV_COLUMNS: readonly DataTableCsvColumn<CatalogConnector>[] = [
  { header: 'Connector', value: connector => connector.displayName },
  { header: 'Connector name', value: connector => connector.name },
  { header: 'Publisher', value: connector => connector.publisher },
  { header: 'Tier', value: connector => tierLabel(connector.tier) },
  { header: 'Release stage', value: connector => connector.releaseTag ?? '' },
  { header: 'Capabilities', value: connector => connector.capabilities.join('; ') },
  { header: 'Description', value: connector => connector.description ?? '' },
  { header: 'Learn docs', value: connector => connectorLearnUrl(connector) ?? '' },
]

interface ConnectorTableProps {
  rows: CatalogConnector[]
  totalMatches: number
  page: number
  onPageChange: (page: number) => void
  /** `relevance` has no table column, so no header shows as sorted. */
  sort: { key: CatalogSortKey; direction: 'asc' | 'desc' }
  onSortChange: (sort: { key: CatalogSortKey; direction: 'asc' | 'desc' }) => void
  filtered: boolean
}

/** The original tabular view of the catalog. Search, filters and export live in the shared toolbar. */
export function ConnectorTable({ rows, totalMatches, page, onPageChange, sort, onSortChange, filtered }: ConnectorTableProps) {
  const tableSort: DataTableSort | null = sort.key === 'relevance' ? null : { key: sort.key, direction: sort.direction }
  return (
    <DataTable<CatalogConnector>
      caption="Connector catalog"
      columns={connectorTableColumns}
      rows={rows}
      loadedCount={totalMatches}
      getRowKey={connector => connector.id}
      emptyMessage={filtered ? 'No connectors match the current search and filters.' : 'The catalog returned no connectors.'}
      sort={tableSort}
      onSortChange={next => onSortChange({ key: next.key as CatalogSortKey, direction: next.direction })}
      pagination={{ page, pageSize: TABLE_PAGE_SIZE, totalItems: totalMatches, onPageChange }}
    />
  )
}
