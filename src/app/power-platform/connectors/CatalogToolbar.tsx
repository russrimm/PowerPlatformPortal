'use client'

import { useId } from 'react'
import { CheckIcon, Squares2X2Icon, TableCellsIcon } from '@heroicons/react/24/outline'

import {
  isQueryFiltered,
  type CatalogQuery,
  type CatalogSort,
  type Facet,
  type TierFilter,
} from '@/lib/power-platform/connectorCatalog'

export type CatalogView = 'gallery' | 'table'

export const SORT_OPTIONS: ReadonlyArray<{ id: string; label: string; sort: CatalogSort }> = [
  { id: 'relevance', label: 'Best match', sort: { key: 'relevance', direction: 'asc' } },
  { id: 'name-asc', label: 'Name (A to Z)', sort: { key: 'displayName', direction: 'asc' } },
  { id: 'name-desc', label: 'Name (Z to A)', sort: { key: 'displayName', direction: 'desc' } },
  { id: 'publisher-asc', label: 'Publisher (A to Z)', sort: { key: 'publisher', direction: 'asc' } },
  { id: 'publisher-desc', label: 'Publisher (Z to A)', sort: { key: 'publisher', direction: 'desc' } },
  { id: 'tier-premium', label: 'Tier (Premium first)', sort: { key: 'tier', direction: 'asc' } },
  { id: 'tier-standard', label: 'Tier (Standard first)', sort: { key: 'tier', direction: 'desc' } },
]

export function sortOptionId(sort: CatalogSort): string {
  return SORT_OPTIONS.find(option => option.sort.key === sort.key && (sort.key === 'relevance' || option.sort.direction === sort.direction))?.id
    ?? 'relevance'
}

interface CatalogToolbarProps {
  query: CatalogQuery
  onChange: (patch: Partial<CatalogQuery>) => void
  onClear: () => void
  publishers: readonly Facet[]
  capabilities: readonly Facet[]
  tierCounts: { standard: number; premium: number }
  disabled?: boolean
}

const FIELD = 'portal-input min-h-10 w-full rounded-md px-3 py-2 text-sm'
const LABEL = 'text-sm font-medium text-(--portal-standard-text)'

/** Search and filter controls shared by the gallery and the table. Every control has a visible label. */
export default function CatalogToolbar({
  query, onChange, onClear, publishers, capabilities, tierCounts, disabled = false,
}: CatalogToolbarProps) {
  const id = useId()
  const filtered = isQueryFiltered(query)

  return (
    <div role="search" aria-label="Search and filter the connector catalog" className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-[min(100%,16rem)] flex-1 flex-col gap-1">
          <label htmlFor={`${id}-search`} className={LABEL}>Search connectors</label>
          <input
            id={`${id}-search`}
            type="search"
            value={query.search}
            disabled={disabled}
            autoComplete="off"
            placeholder="Name, publisher, or description"
            onChange={event => onChange({ search: event.target.value })}
            className={FIELD}
          />
        </div>
        {filtered && (
          <button type="button" className="portal-btn portal-btn-ghost portal-btn-sm min-h-10" onClick={onClear}>
            Clear search and filters
          </button>
        )}
      </div>

      <div className={`grid grid-cols-2 gap-3 ${capabilities.length > 0 ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${id}-tier`} className={LABEL}>Tier</label>
          <select
            id={`${id}-tier`}
            value={query.tier}
            disabled={disabled}
            onChange={event => onChange({ tier: event.target.value as TierFilter })}
            className={FIELD}
          >
            <option value="all">All tiers</option>
            <option value="standard">Standard ({tierCounts.standard.toLocaleString()})</option>
            <option value="premium">Premium ({tierCounts.premium.toLocaleString()})</option>
          </select>
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${id}-publisher`} className={LABEL}>Publisher</label>
          <select
            id={`${id}-publisher`}
            value={query.publisher}
            disabled={disabled}
            onChange={event => onChange({ publisher: event.target.value })}
            className={FIELD}
          >
            <option value="">All publishers{publishers.length > 0 ? ` (${publishers.length.toLocaleString()})` : ''}</option>
            {publishers.map(facet => (
              <option key={facet.value} value={facet.value}>{facet.value} ({facet.count.toLocaleString()})</option>
            ))}
          </select>
        </div>

        {capabilities.length > 0 && (
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={`${id}-capability`} className={LABEL}>Capability</label>
            <select
              id={`${id}-capability`}
              value={query.capability}
              disabled={disabled}
              onChange={event => onChange({ capability: event.target.value })}
              className={FIELD}
            >
              <option value="">Any capability</option>
              {capabilities.map(facet => (
                <option key={facet.value} value={facet.value}>{facet.value} ({facet.count.toLocaleString()})</option>
              ))}
            </select>
          </div>
        )}

        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${id}-sort`} className={LABEL}>Sort by</label>
          <select
            id={`${id}-sort`}
            value={sortOptionId(query.sort)}
            disabled={disabled}
            onChange={event => {
              const next = SORT_OPTIONS.find(option => option.id === event.target.value)
              if (next) onChange({ sort: next.sort })
            }}
            className={FIELD}
          >
            {SORT_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </div>
      </div>
    </div>
  )
}

/** Switches between the card gallery and the table. The pressed button says which view is showing. */
export function ViewToggle({ view, onChange }: { view: CatalogView; onChange: (view: CatalogView) => void }) {
  const button = (target: CatalogView, label: string, Icon: typeof Squares2X2Icon) => {
    const pressed = view === target
    return (
      <button
        type="button"
        aria-pressed={pressed}
        onClick={() => onChange(target)}
        className={`portal-btn portal-btn-sm ${pressed ? 'portal-btn-primary' : 'portal-btn-secondary'}`}
      >
        {pressed ? <CheckIcon aria-hidden="true" className="h-4 w-4" /> : <Icon aria-hidden="true" className="h-4 w-4" />}
        {label}
      </button>
    )
  }
  return (
    <div role="group" aria-label="Catalog view" className="inline-flex gap-1">
      {button('gallery', 'Gallery', Squares2X2Icon)}
      {button('table', 'Table', TableCellsIcon)}
    </div>
  )
}
