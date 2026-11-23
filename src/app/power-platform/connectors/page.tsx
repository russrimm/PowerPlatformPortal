'use client'

import { useMemo, useState } from 'react'
import {
  ArrowTopRightOnSquareIcon,
  PuzzlePieceIcon,
} from '@heroicons/react/24/outline'
import { useApiData } from '@/lib/apiClient'
import PageHeader from '@/app/components/PageHeader'
import {
  DataTable,
  type DataTableColumn,
  type DataTableSort,
  type DataTableState,
} from '@/components/ui/data-table'

interface Connector {
  id: string
  name: string
  displayName: string
  iconUri?: string
  publisher: string
  tier: string
  connectorType?: string
  capabilities?: string[]
  description?: string
  createdTime?: string
  changedTime?: string
}

interface CatalogResponse {
  value: Connector[]
  total: number
  catalogError?: string
}

function getTierBadge(tier: string) {
  if (tier?.toLowerCase() === 'premium') {
    return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text) border border-(--portal-standard-warning-text)/30'
  }
  return 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text) border border-(--portal-standard-info-text)/30'
}

/** Derive the Microsoft Learn connector doc URL from the connector name.
 *  E.g. "shared_twitter" → https://learn.microsoft.com/en-us/connectors/twitter/ */
function getLearnDocUrl(name?: string): string | null {
  if (!name) return null
  const slug = name.replace(/^shared_/, '').toLowerCase()
  return slug ? `https://learn.microsoft.com/en-us/connectors/${encodeURIComponent(slug)}/` : null
}

const PAGE_SIZE = 200

const connectorColumns: DataTableColumn<Connector>[] = [
  {
    key: 'displayName',
    header: 'Connector',
    sortable: true,
    disableHiding: true,
    rowHeader: true,
    cell: (c) => (
      <div className="flex items-center gap-3">
        {c.iconUri ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={c.iconUri}
            alt=""
            aria-hidden="true"
            className="h-7 w-7 rounded object-contain flex-shrink-0 bg-white border border-(--portal-standard-border)"
          />
        ) : (
          <PuzzlePieceIcon aria-hidden="true" className="h-7 w-7 flex-shrink-0 text-(--portal-standard-muted)" />
        )}
        <div>
          <p className="font-medium text-(--portal-standard-text)">{c.displayName}</p>
          {c.description && (
            <p className="text-xs text-(--portal-standard-muted) max-w-xs truncate">{c.description}</p>
          )}
        </div>
      </div>
    ),
    exportValue: (c) => c.displayName,
  },
  {
    key: 'publisher',
    header: 'Publisher',
    sortable: true,
    className: 'text-(--portal-standard-muted) whitespace-nowrap',
    cell: (c) => c.publisher,
  },
  {
    key: 'tier',
    header: 'Tier',
    sortable: true,
    className: 'whitespace-nowrap',
    cell: (c) => (
      <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${getTierBadge(c.tier)}`}>
        {c.tier}
      </span>
    ),
    exportValue: (c) => c.tier,
  },
  {
    key: 'docs',
    header: 'Docs',
    className: 'whitespace-nowrap',
    cell: (c) => {
      const learnUrl = getLearnDocUrl(c.name)
      return learnUrl ? (
        <a
          href={learnUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-(--portal-standard-info-text) hover:text-(--portal-standard-info-text) hover:underline"
        >
          Learn docs
          <ArrowTopRightOnSquareIcon aria-hidden="true" className="h-3 w-3" />
        </a>
      ) : (
        <span className="text-xs text-(--portal-standard-muted)">—</span>
      )
    },
    exportValue: (c) => getLearnDocUrl(c.name) ?? '',
  },
]

function connectorSortText(connector: Connector, key: string): string {
  if (key === 'publisher') return connector.publisher ?? ''
  if (key === 'tier') return connector.tier ?? ''
  return connector.displayName ?? ''
}

export default function ConnectorCatalogPage() {
  const { data, isLoading, isValidating, mutate, error } = useApiData<CatalogResponse>(
    '/api/power-platform/connectors/catalog',
    { dedupingInterval: 600_000 }
  )

  const [search, setSearch] = useState('')
  const [tierFilter, setTierFilter] = useState('all')
  const [page, setPage] = useState(1)
  const [sort, setSort] = useState<DataTableSort>({ key: 'displayName', direction: 'asc' })

  // The catalog holds hundreds of connectors, so filter and sort the whole set
  // here and let the table render one page of the result.
  const filtered = useMemo(() => {
    const raw = data?.value ?? []
    const q = search.trim().toLowerCase()
    const direction = sort.direction === 'asc' ? 1 : -1
    return raw.filter((c) => {
      const matchSearch =
        !q ||
        c.displayName.toLowerCase().includes(q) ||
        c.publisher.toLowerCase().includes(q) ||
        (c.description ?? '').toLowerCase().includes(q)
      const matchTier =
        tierFilter === 'all' || c.tier?.toLowerCase() === tierFilter
      return matchSearch && matchTier
    }).sort((a, b) =>
      direction * connectorSortText(a, sort.key).localeCompare(connectorSortText(b, sort.key), undefined, { sensitivity: 'base' })
      || a.displayName.localeCompare(b.displayName)
    )
  }, [data?.value, search, tierFilter, sort])

  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / PAGE_SIZE)))
  const pageRows = useMemo(
    () => filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filtered, currentPage],
  )
  const loadedCount = data?.value?.length ?? 0
  const catalogPartial = typeof data?.total === 'number' && data.total > loadedCount
  const tableState: DataTableState | undefined = isLoading
    ? 'loading'
    : error && !data
      ? 'error'
      : undefined

  return (
    <div className="space-y-6">
      {/* Page header */}
      <PageHeader
        title="Connector Catalog"
        description="All Power Platform connectors with publisher details and links to Microsoft Learn documentation."
        icon={PuzzlePieceIcon}
        accent="blue"
        className="!mb-0"
        onRefresh={() => mutate()}
        refreshing={isLoading || isValidating}
      />

      {data?.catalogError && (
        <div role="alert" className="rounded-md bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 px-4 py-3 text-sm text-(--portal-standard-danger-text)">
          <strong>Catalog error:</strong> {data.catalogError}
        </div>
      )}

      {catalogPartial && (
        <p role="status" className="rounded-md border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-text)/10 px-4 py-2 text-sm text-(--portal-standard-warning-text)">
          Partial catalog: {loadedCount.toLocaleString()} of {data?.total.toLocaleString()} connectors were loaded.
        </p>
      )}

      {data && error && (
        <p role="alert" className="rounded-md border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-text)/10 px-4 py-2 text-sm text-(--portal-standard-warning-text)">
          The latest refresh failed. Showing the last loaded catalog.
        </p>
      )}

      <DataTable<Connector>
        caption="Connector catalog"
        columns={connectorColumns}
        rows={pageRows}
        loadedCount={filtered.length}
        getRowKey={(c) => c.id}
        state={tableState}
        errorMessage={`Failed to load connector catalog. ${error instanceof Error ? error.message : String(error)}`}
        onRetry={() => void mutate()}
        emptyMessage={
          loadedCount === 0
            ? 'The catalog returned no connectors. Use Refresh to try again.'
            : 'No connectors match the current filters.'
        }
        sort={sort}
        onSortChange={(next) => { setSort(next); setPage(1) }}
        pagination={{
          page: currentPage,
          pageSize: PAGE_SIZE,
          totalItems: filtered.length,
          onPageChange: setPage,
        }}
        search={{
          label: 'Search connectors',
          labelVisuallyHidden: true,
          placeholder: 'Search by name, publisher…',
          value: search,
          onChange: (value) => { setSearch(value); setPage(1) },
        }}
        toolbar={
          <div className="flex min-w-[10rem] flex-col gap-1">
            <label htmlFor="connector-tier-filter" className="text-sm font-medium">Tier</label>
            <select
              id="connector-tier-filter"
              value={tierFilter}
              onChange={(e) => { setTierFilter(e.target.value); setPage(1) }}
              className="portal-input min-h-10"
            >
              <option value="all">All tiers</option>
              <option value="standard">Standard</option>
              <option value="premium">Premium</option>
            </select>
          </div>
        }
        exportFileName="power-platform-connector-catalog.csv"
      />
    </div>
  )
}
