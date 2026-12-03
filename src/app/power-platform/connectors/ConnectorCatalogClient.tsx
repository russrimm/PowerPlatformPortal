'use client'

import { useDeferredValue, useMemo, useRef, useState } from 'react'
import { ArrowDownTrayIcon, PuzzlePieceIcon } from '@heroicons/react/24/outline'

import PageHeader from '@/app/components/PageHeader'
import PartialResultsBanner from '@/app/components/PartialResultsBanner'
import { AccessStateNotice } from '@/components/ui/access-state'
import { fetcher, useApiData } from '@/lib/apiClient'
import { triggerDownload } from '@/lib/exportUtils'
import {
  DEFAULT_QUERY,
  PARTIAL_REASON_TEXT,
  buildCatalogIndex,
  capabilityFacets,
  isQueryFiltered,
  publisherFacets,
  queryCatalog,
  tierCounts,
  type CatalogPayload,
  type CatalogQuery,
} from '@/lib/power-platform/connectorCatalog'
import { buildDataTableCsv } from '@/lib/table/dataTableCsv'

import { accessStateForCatalogError, emptyCatalogState } from './catalogFailure'
import CatalogToolbar, { ViewToggle, type CatalogView } from './CatalogToolbar'
import { ConnectorGallery, GalleryPagination, GallerySkeleton, GALLERY_PAGE_SIZE } from './ConnectorGallery'
import { CATALOG_CSV_COLUMNS, ConnectorTable, TABLE_PAGE_SIZE } from './ConnectorTable'

const ENDPOINT = '/api/power-platform/connectors/catalog'
const EXPORT_FILE_NAME = 'power-platform-connector-catalog.csv'

export default function ConnectorCatalogClient() {
  const { data, error, isLoading, mutate } = useApiData<CatalogPayload>(ENDPOINT, { dedupingInterval: 600_000 })

  const [query, setQuery] = useState<CatalogQuery>(DEFAULT_QUERY)
  const [view, setView] = useState<CatalogView>('gallery')
  const [page, setPage] = useState(1)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshFailure, setRefreshFailure] = useState<unknown>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)

  // Typing stays responsive: the match list follows the deferred text, the input follows the keystroke.
  const deferredSearch = useDeferredValue(query.search)
  const effectiveQuery = useMemo(() => ({ ...query, search: deferredSearch }), [query, deferredSearch])

  const connectors = useMemo(() => data?.value ?? [], [data])
  const index = useMemo(() => buildCatalogIndex(connectors), [connectors])
  const results = useMemo(() => queryCatalog(index, effectiveQuery), [index, effectiveQuery])
  const publishers = useMemo(() => publisherFacets(connectors), [connectors])
  const capabilities = useMemo(() => capabilityFacets(connectors), [connectors])
  const counts = useMemo(() => tierCounts(connectors), [connectors])

  const pageSize = view === 'gallery' ? GALLERY_PAGE_SIZE : TABLE_PAGE_SIZE
  const pageCount = Math.max(1, Math.ceil(results.length / pageSize))
  const currentPage = Math.min(page, pageCount)
  const pageRows = useMemo(
    () => results.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [results, currentPage, pageSize],
  )

  const filtered = isQueryFiltered(query)
  const loadFailure = error && !data ? accessStateForCatalogError(error) : null
  const staleFailure = error && data ? accessStateForCatalogError(error) : null
  const refreshState = refreshFailure ? accessStateForCatalogError(refreshFailure) : null

  const updateQuery = (patch: Partial<CatalogQuery>) => {
    setQuery(current => ({ ...current, ...patch }))
    setPage(1)
  }

  const goToPage = (next: number) => {
    setPage(next)
    headingRef.current?.focus()
    headingRef.current?.scrollIntoView?.({ block: 'start' })
  }

  const refresh = async () => {
    setRefreshing(true)
    setRefreshFailure(null)
    try {
      const next = await fetcher<CatalogPayload>(`${ENDPOINT}?refresh=1`)
      await mutate(next, { revalidate: false })
    } catch (caught) {
      setRefreshFailure(caught)
    } finally {
      setRefreshing(false)
    }
  }

  const exportCsv = () => {
    const csv = buildDataTableCsv(results, CATALOG_CSV_COLUMNS)
    triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), EXPORT_FILE_NAME)
  }

  const shownFrom = results.length === 0 ? 0 : (currentPage - 1) * pageSize + 1
  const shownTo = Math.min(currentPage * pageSize, results.length)
  const loaded = Boolean(data)
  const isEmptyCatalog = loaded && connectors.length === 0
  const failure = loadFailure ?? refreshState ?? staleFailure

  return (
    <div className="space-y-6">
      <PageHeader
        title="Connector Catalog"
        description="Browse every Power Platform connector your account can list, with its icon, publisher, tier, and description. Switch to the table to sort columns or export to CSV."
        icon={PuzzlePieceIcon}
        accent="blue"
        className="!mb-0"
        onRefresh={() => void refresh()}
        refreshing={isLoading || refreshing}
      />

      {failure && <AccessStateNotice state={failure} onRetry={() => void refresh()} />}

      {data && !data.complete && data.partialReason && (
        <PartialResultsBanner
          complete={false}
          shownCount={data.total}
          noun="connectors"
          reason={PARTIAL_REASON_TEXT[data.partialReason](data.total.toLocaleString())}
          action="Use Refresh to read the catalog again."
        />
      )}

      {isEmptyCatalog && <AccessStateNotice state={emptyCatalogState()} />}

      {!loadFailure && !isEmptyCatalog && (
        <>
          <CatalogToolbar
            query={query}
            onChange={updateQuery}
            onClear={() => updateQuery({ ...DEFAULT_QUERY, sort: query.sort })}
            publishers={publishers}
            capabilities={capabilities}
            tierCounts={counts}
            disabled={!loaded}
          />

          {!loaded ? (
            <section aria-label="Connectors" className="space-y-3">
              <p role="status" className="text-sm text-(--portal-standard-muted)">
                Loading the connector catalog. The full list is read page by page, so this can take a few seconds.
              </p>
              <GallerySkeleton />
            </section>
          ) : (
            <section aria-labelledby="connector-results-heading" className="space-y-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2
                    id="connector-results-heading"
                    ref={headingRef}
                    tabIndex={-1}
                    className="text-lg font-semibold text-(--portal-standard-text)"
                  >
                    {results.length.toLocaleString()} {results.length === 1 ? 'connector' : 'connectors'}
                    {filtered ? ' match' : ''}
                  </h2>
                  <p className="text-sm text-(--portal-standard-muted)">
                    {results.length === 0
                      ? `None of the ${connectors.length.toLocaleString()} loaded connectors match.`
                      : `Showing ${shownFrom.toLocaleString()} to ${shownTo.toLocaleString()} of ${results.length.toLocaleString()}${filtered ? ` (${connectors.length.toLocaleString()} loaded)` : ''}.`}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <ViewToggle
                    view={view}
                    onChange={next => { setView(next); setPage(1) }}
                  />
                  <button
                    type="button"
                    className="portal-btn portal-btn-secondary portal-btn-sm"
                    onClick={exportCsv}
                    disabled={results.length === 0}
                  >
                    <ArrowDownTrayIcon aria-hidden="true" className="h-4 w-4" />
                    Export {results.length.toLocaleString()} to CSV
                  </button>
                </div>
              </div>

              <p role="status" className="sr-only">
                {results.length.toLocaleString()} of {connectors.length.toLocaleString()} connectors shown.
              </p>

              {view === 'table' ? (
                <ConnectorTable
                  rows={pageRows}
                  totalMatches={results.length}
                  page={currentPage}
                  onPageChange={goToPage}
                  sort={query.sort}
                  onSortChange={sort => updateQuery({ sort })}
                  filtered={filtered}
                />
              ) : results.length === 0 ? (
                <div className="portal-card space-y-3 rounded-xl border p-6 text-sm">
                  <p>No connectors match the current search and filters.</p>
                  {filtered && (
                    <button
                      type="button"
                      className="portal-btn portal-btn-secondary portal-btn-sm"
                      onClick={() => updateQuery({ ...DEFAULT_QUERY, sort: query.sort })}
                    >
                      Clear search and filters
                    </button>
                  )}
                </div>
              ) : (
                <>
                  <ConnectorGallery connectors={pageRows} />
                  <GalleryPagination page={currentPage} pageCount={pageCount} onPageChange={goToPage} />
                </>
              )}
            </section>
          )}

          <p className="text-xs text-(--portal-standard-muted)">
            Tier is the catalog&apos;s own classification, not a license entitlement or a data policy decision.
            Connector lists can differ by license, region, environment, and role, so this list may not match another view.
          </p>
        </>
      )}
    </div>
  )
}
