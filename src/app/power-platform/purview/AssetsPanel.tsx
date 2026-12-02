'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline'

import { TableSkeleton } from '@/app/components/Skeleton'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { layoutLineage } from '@/lib/power-platform/purview/lineageLayout'
import { getSection } from '@/lib/power-platform/purview/registry'
import {
  LINEAGE_DIRECTIONS,
  LINEAGE_LIMITS,
  SEARCH_LIMITS,
  type LineageDirection,
  type LineageEdge,
  type LineageNode,
  type LineagePayload,
  type SearchFilters,
  type SearchPayload,
  type SearchResultRow,
  type SectionRow,
} from '@/lib/power-platform/purview/types'

import { fetchLineage, postSearch } from './api'
import { FailureNotice, type ClientFailure } from './failure'
import { StatusBadge, Tag, dash, formatDate } from './format'
import { SectionCard, type SectionState } from './SectionTable'

const FACET_FILTER: Record<string, keyof SearchFilters> = {
  'Asset type': 'assetType',
  'Entity type': 'entityType',
  Classification: 'classification',
  Label: 'label',
  'Glossary term': 'term',
}

const FILTER_LABEL: Record<keyof SearchFilters, string> = {
  entityType: 'Entity type', assetType: 'Asset type', classification: 'Classification', label: 'Label', term: 'Term', collectionId: 'Collection',
}

const DIRECTION_LABEL: Record<LineageDirection, string> = { BOTH: 'Upstream and downstream', INPUT: 'Upstream only', OUTPUT: 'Downstream only' }

interface SearchState {
  payload: SearchPayload | null
  loading: boolean
  failure: ClientFailure | null
}

const inputClass =
  'rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-sm text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)'

function layerTitle(distance: number | null): string {
  if (distance === null) return 'Related'
  if (distance === 0) return 'This asset'
  return distance < 0 ? `Upstream ${Math.abs(distance)}` : `Downstream ${distance}`
}

function LineagePanel({ account, asset }: { account: string; asset: SearchResultRow }) {
  const [direction, setDirection] = useState<LineageDirection>('BOTH')
  const [depth, setDepth] = useState<number>(LINEAGE_LIMITS.defaultDepth)
  const [payload, setPayload] = useState<LineagePayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<ClientFailure | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      setLoading(true)
      setFailure(null)
      const result = await fetchLineage(account, asset.guid, direction, depth, controller.signal)
      if (!result) return
      if (result.ok) setPayload(result.data)
      else { setPayload(null); setFailure(result.failure) }
      setLoading(false)
    })()
    return () => controller.abort()
  }, [account, asset.guid, direction, depth])

  const layers = useMemo(() => (payload ? layoutLineage(payload.nodes, payload.edges, payload.baseGuid) : []), [payload])
  const names = useMemo(() => new Map((payload?.nodes ?? []).map((node) => [node.guid, node.name])), [payload])
  const edgeColumns = useMemo<DataTableColumn<LineageEdge>[]>(() => [
    { key: 'from', header: 'From', rowHeader: true, sortable: true, sortValue: (edge) => names.get(edge.from) ?? edge.from, exportValue: (edge) => names.get(edge.from) ?? edge.from, cell: (edge) => names.get(edge.from) ?? edge.from },
    { key: 'to', header: 'To', sortable: true, sortValue: (edge) => names.get(edge.to) ?? edge.to, exportValue: (edge) => names.get(edge.to) ?? edge.to, cell: (edge) => names.get(edge.to) ?? edge.to },
  ], [names])

  return (
    <section aria-labelledby="purview-lineage" className="portal-card space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id="purview-lineage" className="text-base font-semibold text-(--portal-standard-text)">Lineage for {asset.name}</h2>
          <p className="mt-0.5 text-xs text-(--portal-standard-muted)">Data Map lineage (GA 2023-09-01). It shows only what sources and tools have reported to Purview.</p>
        </div>
        {payload && <StatusBadge status={payload.status} />}
      </div>
      <div className="flex flex-wrap gap-4">
        <div>
          <label htmlFor="purview-lineage-direction" className="mb-1 block text-xs font-medium text-(--portal-standard-text)">Direction</label>
          <select id="purview-lineage-direction" value={direction} onChange={(event) => setDirection(event.target.value as LineageDirection)} className={inputClass}>
            {LINEAGE_DIRECTIONS.map((value) => <option key={value} value={value}>{DIRECTION_LABEL[value]}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="purview-lineage-depth" className="mb-1 block text-xs font-medium text-(--portal-standard-text)">Depth</label>
          <select id="purview-lineage-depth" value={depth} onChange={(event) => setDepth(Number(event.target.value))} className={inputClass}>
            {Array.from({ length: LINEAGE_LIMITS.maxDepth }, (_, index) => index + 1).map((value) => <option key={value} value={value}>{value} {value === 1 ? 'hop' : 'hops'}</option>)}
          </select>
        </div>
      </div>

      {failure && <FailureNotice failure={failure} />}
      {loading && !payload ? <div role="status" aria-label="Loading lineage"><TableSkeleton rows={3} cols={3} /></div> : null}
      {payload?.note && <p role="status" className="text-xs text-(--portal-standard-muted) [overflow-wrap:anywhere]">{payload.note}</p>}
      {payload?.truncated && <p role="status" className="text-xs text-(--portal-standard-warning-text)">Showing the first {LINEAGE_LIMITS.maxNodes} nodes; more exist. Reduce the depth to narrow the graph.</p>}

      {payload && payload.nodes.length > 0 && (
        <>
          <div className="flex gap-3 overflow-x-auto pb-1" role="group" aria-label="Lineage by distance from the selected asset">
            {layers.map((layer) => (
              <div key={String(layer.distance)} className="min-w-[14rem] max-w-[18rem] shrink-0 space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted)">{layerTitle(layer.distance)} ({layer.nodes.length})</h3>
                <ul className="space-y-2">
                  {layer.nodes.map((node: LineageNode) => (
                    <li key={node.guid} className={`rounded-lg border p-2 text-sm ${node.isBase ? 'border-(--portal-standard-info-text) bg-(--portal-standard-info-bg)' : 'border-(--portal-standard-border) bg-(--portal-standard-panel)'}`}>
                      <span className="block font-medium text-(--portal-standard-text) [overflow-wrap:anywhere]">{node.name}</span>
                      <span className="block text-xs text-(--portal-standard-muted) [overflow-wrap:anywhere]">{node.typeName ?? dash}</span>
                      {node.classifications.length > 0 && <span className="mt-1 flex flex-wrap gap-1">{node.classifications.slice(0, 3).map((name) => <Tag key={name}>{name}</Tag>)}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          {payload.edges.length > 0 && (
            <DataTable caption="Lineage relations" columns={edgeColumns} rows={payload.edges} getRowKey={(edge, index) => `${edge.from}>${edge.to}#${index}`} exportFileName="purview-lineage" emptyMessage="No relations." />
          )}
        </>
      )}
    </section>
  )
}

interface Props {
  account: string
  state: SectionState
}

/** Asset estate counts, a Data Map search, and lineage for the asset the user picks. */
export default function AssetsPanel({ account, state }: Props) {
  const [keywords, setKeywords] = useState('')
  const [filters, setFilters] = useState<SearchFilters>({})
  const [search, setSearch] = useState<SearchState>({ payload: null, loading: false, failure: null })
  const [selected, setSelected] = useState<SearchResultRow | null>(null)
  const controller = useRef<AbortController | null>(null)

  const run = useCallback(async (next: { keywords: string; filters: SearchFilters; offset: number }) => {
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    setSearch((previous) => ({ ...previous, loading: true, failure: null }))
    const result = await postSearch(account, { ...next, limit: SEARCH_LIMITS.defaultLimit }, current.signal)
    if (!result) return
    setSearch(result.ok ? { payload: result.data, loading: false, failure: null } : { payload: null, loading: false, failure: result.failure })
  }, [account])

  useEffect(() => () => controller.current?.abort(), [])

  const applyFilter = useCallback((key: keyof SearchFilters, value: string) => {
    const next = { ...filters, [key]: value }
    setFilters(next)
    setSelected(null)
    void run({ keywords, filters: next, offset: 0 })
  }, [filters, keywords, run])
  const removeFilter = (key: keyof SearchFilters) => {
    const next = { ...filters }
    delete next[key]
    setFilters(next)
    setSelected(null)
    void run({ keywords, filters: next, offset: 0 })
  }

  const facetAction = useMemo(() => ({
    header: 'Find assets',
    cell: (row: SectionRow) => {
      const key = FACET_FILTER[String(row.facet)]
      if (!key || typeof row.value !== 'string') return null
      const value = row.value
      return (
        <button type="button" onClick={() => applyFilter(key, value)} aria-label={`Find assets with ${FILTER_LABEL[key].toLowerCase()} ${value}`} className="portal-btn text-xs">
          <MagnifyingGlassIcon className="h-4 w-4" aria-hidden="true" />
          Find
        </button>
      )
    },
  }), [applyFilter])

  const powerPlatformFilters = useMemo(
    () => (state.payload?.rows ?? []).filter((row) => row.powerPlatform === 'Yes' && FACET_FILTER[String(row.facet)]).slice(0, 8),
    [state.payload],
  )

  const resultColumns = useMemo<DataTableColumn<SearchResultRow>[]>(() => [
    {
      key: 'name', header: 'Asset', rowHeader: true, sortable: true, sortValue: (row) => row.name, exportValue: (row) => row.name, className: 'max-w-[300px]',
      cell: (row) => (
        <>
          <button type="button" onClick={() => setSelected(row)} aria-pressed={selected?.guid === row.guid} aria-label={`Show lineage for ${row.name}`}
            className="max-w-full truncate rounded text-left font-medium text-(--portal-standard-info-text) underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2">
            {row.name}
          </button>
          {row.qualifiedName && <span className="block truncate text-xs text-(--portal-standard-muted)" title={row.qualifiedName}>{row.qualifiedName}</span>}
        </>
      ),
    },
    {
      key: 'type', header: 'Type', sortable: true, sortValue: (row) => row.entityType ?? '', exportValue: (row) => row.entityType ?? '',
      cell: (row) => (<>{row.entityType ?? dash}{row.powerPlatformRelated && <span className="ml-1.5"><Tag title="Dataverse, Power BI, or Fabric type">Power Platform family</Tag></span>}</>),
    },
    { key: 'classifications', header: 'Classifications', exportValue: (row) => row.classifications.join('; '), className: 'max-w-[240px] text-xs', cell: (row) => (row.classifications.length ? row.classifications.join(', ') : dash) },
    { key: 'terms', header: 'Glossary terms', exportValue: (row) => row.terms.join('; '), className: 'max-w-[200px] text-xs', cell: (row) => (row.terms.length ? row.terms.join(', ') : dash) },
    { key: 'owner', header: 'Owner', sortable: true, sortValue: (row) => row.owner ?? '', exportValue: (row) => row.owner ?? '', cell: (row) => row.owner ?? dash },
    { key: 'updated', header: 'Updated', sortable: true, sortValue: (row) => row.updated ?? '', exportValue: (row) => row.updated ?? '', className: 'whitespace-nowrap text-xs', cell: (row) => (row.updated ? formatDate(row.updated) : dash) },
  ], [selected])

  const payload = search.payload
  const page = payload ? Math.floor(payload.offset / SEARCH_LIMITS.defaultLimit) + 1 : 1

  return (
    <div className="space-y-6">
      <SectionCard def={getSection('assets')} state={state} action={facetAction}>
        {powerPlatformFilters.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs font-medium text-(--portal-standard-text)">Dataverse, Power BI, and Fabric assets</p>
            <div className="flex flex-wrap gap-2">
              {powerPlatformFilters.map((row) => (
                <button key={row.id} type="button" onClick={() => applyFilter(FACET_FILTER[String(row.facet)], String(row.value))} className="portal-btn text-xs">
                  {String(row.value)} ({typeof row.count === 'number' ? row.count.toLocaleString('en-US') : dash})
                </button>
              ))}
            </div>
          </div>
        )}
      </SectionCard>

      <section aria-labelledby="purview-search" className="portal-card space-y-3 p-4">
        <div>
          <h2 id="purview-search" className="text-base font-semibold text-(--portal-standard-text)">Search assets</h2>
          <p className="mt-0.5 text-xs text-(--portal-standard-muted)">Data Map search (GA 2023-09-01). Results are limited to assets your Purview role can see.</p>
        </div>
        <form
          onSubmit={(event) => { event.preventDefault(); setSelected(null); void run({ keywords, filters, offset: 0 }) }}
          className="flex flex-wrap items-end gap-3"
        >
          <div className="min-w-[16rem] flex-1">
            <label htmlFor="purview-keywords" className="mb-1 block text-xs font-medium text-(--portal-standard-text)">Keywords</label>
            <input id="purview-keywords" type="search" value={keywords} maxLength={200} onChange={(event) => setKeywords(event.target.value)} placeholder="Name, description, or qualified name; leave empty for everything" className={`${inputClass} w-full`} />
          </div>
          <button type="submit" disabled={search.loading} className="portal-btn portal-btn-primary inline-flex items-center gap-1.5">
            <MagnifyingGlassIcon className="h-4 w-4" aria-hidden="true" />
            Search
          </button>
        </form>
        {Object.keys(filters).length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label="Active filters">
            {(Object.entries(filters) as Array<[keyof SearchFilters, string]>).map(([key, value]) => (
              <li key={key}>
                <button type="button" onClick={() => removeFilter(key)} aria-label={`Remove ${FILTER_LABEL[key]} filter ${value}`} className="portal-btn inline-flex items-center gap-1 text-xs">
                  {FILTER_LABEL[key]}: {value}
                  <XMarkIcon className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {search.failure && <FailureNotice failure={search.failure} onRetry={() => void run({ keywords, filters, offset: payload?.offset ?? 0 })} busy={search.loading} />}
        {payload && payload.status !== 'available' && payload.status !== 'empty' && (
          <p role="status" className="text-xs text-(--portal-standard-muted) [overflow-wrap:anywhere]">
            <StatusBadge status={payload.status} /> {payload.note}
          </p>
        )}
        {payload && (payload.status === 'available' || payload.status === 'empty') && (
          <>
            <p role="status" className="text-xs text-(--portal-standard-muted)">
              {payload.total !== null ? `${payload.total.toLocaleString('en-US')}${payload.approximate ? ' (approximate)' : ''} matching assets.` : 'Matching assets.'}
              {payload.note ? ` ${payload.note}` : ''}
            </p>
            {payload.rows.length > 0 && (
              <DataTable
                caption="Asset search results"
                columns={resultColumns}
                rows={payload.rows}
                getRowKey={(row) => row.guid}
                loading={search.loading}
                exportFileName="purview-asset-search"
                pagination={{
                  page,
                  pageSize: SEARCH_LIMITS.defaultLimit,
                  hasNext: payload.hasMore,
                  hasPrev: payload.offset > 0,
                  onPageChange: (next) => void run({ keywords, filters, offset: (next - 1) * SEARCH_LIMITS.defaultLimit }),
                }}
                emptyMessage="No assets matched."
              />
            )}
          </>
        )}
      </section>

      <div>
        {selected ? <LineagePanel key={`${account}:${selected.guid}`} account={account} asset={selected} /> : (
          <p className="text-sm text-(--portal-standard-muted)">Search for an asset and select its name to see its lineage.</p>
        )}
      </div>
    </div>
  )
}
