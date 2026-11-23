import React from 'react'

interface EnvironmentFiltersProps {
  envSearch: string
  envTypeFilter: string
  sortBy: string
  viewMode: 'card' | 'list'
  filteredCount: number
  totalCount: number
  onEnvSearchChange: (value: string) => void
  onEnvSearchClear: () => void
  onEnvTypeChange: (value: string) => void
  onSortByChange: (value: string) => void
  onViewModeChange: (mode: 'card' | 'list') => void
  onClearFilters: () => void
}

export function EnvironmentFilters({
  envSearch,
  envTypeFilter,
  sortBy,
  viewMode,
  filteredCount,
  totalCount,
  onEnvSearchChange,
  onEnvSearchClear,
  onEnvTypeChange,
  onSortByChange,
  onViewModeChange,
  onClearFilters
}: EnvironmentFiltersProps) {
  const showClear = Boolean(envSearch) || envTypeFilter !== 'all'

  const inputClass =
    'pl-9 pr-9 py-1.5 border border-(--portal-standard-border)/70 dark:border-white/10 rounded-lg w-full text-sm text-(--portal-standard-text) bg-white/80 dark:bg-(--portal-standard-panel)/60 placeholder:text-(--portal-standard-muted) focus:ring-2 focus:ring-[color:var(--portal-standard-focus)] focus:border-[color:var(--portal-standard-focus)]'
  const selectClass =
    'min-w-0 max-w-full px-2.5 py-1 border border-(--portal-standard-border) dark:border-white/15 rounded-md text-sm font-medium text-(--portal-standard-text) dark:text-white bg-(--portal-standard-panel) hover:border-(--portal-standard-border) dark:hover:border-white/25 focus:ring-2 focus:ring-[color:var(--portal-standard-focus)] focus:border-[color:var(--portal-standard-focus)] focus:outline-none cursor-pointer transition-colors'
  const optionClass = 'bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white'

  return (
    <div className="mb-3">
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-2">
        <div className="relative min-w-0 basis-full sm:flex-1 sm:basis-auto">
          <label htmlFor="env-search" className="sr-only">Search environments</label>
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
            <svg className="h-4 w-4 text-(--portal-standard-muted)" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
          </div>
          <input
            id="env-search"
            type="text"
            value={envSearch}
            onChange={(e) => onEnvSearchChange(e.target.value)}
            placeholder="Search environments by name..."
            className={inputClass}
          />
          {envSearch && (
            <button
              type="button"
              className="absolute inset-y-0 right-0 pr-3 flex items-center text-(--portal-standard-muted) hover:text-(--portal-standard-muted)"
              onClick={onEnvSearchClear}
              aria-label="Clear search"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>

        <div className="text-sm whitespace-nowrap">
          {filteredCount === totalCount ? (
            <span className="inline-flex items-center rounded-full px-2.5 py-0.5 border border-(--portal-standard-border)/70 dark:border-white/10 bg-white/60 dark:bg-(--portal-standard-panel)/60 text-xs font-semibold text-(--portal-standard-text)">
              {totalCount} {totalCount === 1 ? 'environment' : 'environments'}
            </span>
          ) : (
            <span className="inline-flex items-center rounded-full px-2.5 py-0.5 border border-(--portal-standard-border)/70 dark:border-white/10 bg-white/60 dark:bg-(--portal-standard-panel)/60 text-xs font-semibold">
              <span className="text-portal-accent-purple-fg">{filteredCount}</span>
              <span className="text-(--portal-standard-text)">&nbsp;of&nbsp;{totalCount}</span>
            </span>
          )}
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-[11px] font-semibold text-(--portal-standard-muted) uppercase tracking-wide">Filters:</span>

          <div className="flex min-w-0 max-w-full items-center gap-2">
            <label htmlFor="env-type-filter" className="text-sm font-medium text-(--portal-standard-text) whitespace-nowrap">
              Type
            </label>
            <select
              id="env-type-filter"
              value={envTypeFilter}
              onChange={(e) => onEnvTypeChange(e.target.value)}
              className={selectClass}
            >
              <option value="all" className={optionClass}>All Types</option>
              <option value="Production" className={optionClass}>Production</option>
              <option value="Sandbox" className={optionClass}>Sandbox</option>
              <option value="Trial" className={optionClass}>Trial</option>
              <option value="Developer" className={optionClass}>Developer</option>
              <option value="Default" className={optionClass}>Default</option>
              <option value="Teams" className={optionClass}>Teams</option>
              <option value="SubscriptionBasedTrial" className={optionClass}>Subscription Trial</option>
            </select>
          </div>

          <div className="flex min-w-0 max-w-full items-center gap-2">
            <label htmlFor="env-sort" className="text-sm font-medium text-(--portal-standard-text) whitespace-nowrap">
              Sort by
            </label>
            <select
              id="env-sort"
              value={sortBy}
              onChange={(e) => onSortByChange(e.target.value)}
              className={selectClass}
            >
              <option value="default" className={optionClass}>Priority (Default First)</option>
              <option value="name" className={optionClass}>Name (A-Z)</option>
              <option value="storage" className={optionClass}>Storage (High-Low)</option>
              <option value="type" className={optionClass}>Type</option>
            </select>
          </div>

        </div>

        <div className="flex items-center gap-1 rounded-lg border border-(--portal-standard-border) dark:border-white/15 bg-(--portal-standard-panel) p-0.5" role="group" aria-label="Toggle view mode">
          <button
            type="button"
            onClick={() => onViewModeChange('card')}
            aria-pressed={viewMode === 'card'}
            title="Card view"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-sm font-medium rounded-md transition-colors ${
              viewMode === 'card'
                ? 'bg-portal-accent-purple-solid text-white'
                : 'text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30 dark:hover:bg-white/10'
            }`}
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <rect x="4" y="4" width="7" height="7" rx="1" strokeWidth={2} />
              <rect x="13" y="4" width="7" height="7" rx="1" strokeWidth={2} />
              <rect x="4" y="13" width="7" height="7" rx="1" strokeWidth={2} />
              <rect x="13" y="13" width="7" height="7" rx="1" strokeWidth={2} />
            </svg>
            <span className="sr-only sm:not-sr-only">Cards</span>
          </button>
          <button
            type="button"
            onClick={() => onViewModeChange('list')}
            aria-pressed={viewMode === 'list'}
            title="List view"
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-sm font-medium rounded-md transition-colors ${
              viewMode === 'list'
                ? 'bg-portal-accent-purple-solid text-white'
                : 'text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30 dark:hover:bg-white/10'
            }`}
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
            <span className="sr-only sm:not-sr-only">List</span>
          </button>
        </div>

        {showClear && (
          <button
            type="button"
            onClick={onClearFilters}
            className="ml-auto text-xs font-medium text-portal-accent-purple-fg hover:text-portal-accent-purple-fg underline"
          >
            Clear all filters
          </button>
        )}
      </div>
    </div>
  )
}
