import React from 'react'
import { EnvironmentFilters } from './EnvironmentFilters'
import { EnvironmentPagination } from './EnvironmentPagination'
import { EnvironmentCardsGrid } from './EnvironmentCardsGrid'
import { EnvironmentDetailsDashboard } from './EnvironmentDetailsDashboard'
import type { EnvironmentRecord } from '../types'

interface EnvironmentDetailsSectionProps {
  environments: EnvironmentRecord[]
  envSearch: string
  envTypeFilter: string
  sortBy: string
  viewMode: 'card' | 'list'
  filteredCount: number
  totalCount: number
  currentPage: number
  totalPages: number
  startIndex: number
  endIndex: number
  onEnvSearchChange: (value: string) => void
  onEnvSearchClear: () => void
  onEnvTypeChange: (value: string) => void
  onSortByChange: (value: string) => void
  onViewModeChange: (mode: 'card' | 'list') => void
  onClearFilters: () => void
  onPageChange: (page: number) => void
  children: React.ReactNode
}

export function EnvironmentDetailsSection({
  environments,
  envSearch,
  envTypeFilter,
  sortBy,
  viewMode,
  filteredCount,
  totalCount,
  currentPage,
  totalPages,
  startIndex,
  endIndex,
  onEnvSearchChange,
  onEnvSearchClear,
  onEnvTypeChange,
  onSortByChange,
  onViewModeChange,
  onClearFilters,
  onPageChange,
  children
}: EnvironmentDetailsSectionProps) {
  return (
    <EnvironmentDetailsDashboard environments={environments}>
      <EnvironmentFilters
        envSearch={envSearch}
        envTypeFilter={envTypeFilter}
        sortBy={sortBy}
        viewMode={viewMode}
        filteredCount={filteredCount}
        totalCount={totalCount}
        onEnvSearchChange={onEnvSearchChange}
        onEnvSearchClear={onEnvSearchClear}
        onEnvTypeChange={onEnvTypeChange}
        onSortByChange={onSortByChange}
        onViewModeChange={onViewModeChange}
        onClearFilters={onClearFilters}
      />

      {filteredCount === 0 ? (
        <p role="status" className="py-10 text-center text-sm text-[var(--portal-standard-muted)]">
          No environments match your filters.
        </p>
      ) : (
        <EnvironmentCardsGrid viewMode={viewMode}>{children}</EnvironmentCardsGrid>
      )}
      <p className="mt-3 text-xs text-[var(--portal-standard-muted)]">
        Storage bars compare reported usage with the largest loaded environment, not allocated capacity.
      </p>

      {totalPages > 1 && (
        <div className="mt-4">
          <EnvironmentPagination
            currentPage={currentPage}
            totalPages={totalPages}
            startIndex={startIndex}
            endIndex={endIndex}
            filteredCount={filteredCount}
            totalCount={totalCount}
            onPageChange={onPageChange}
          />
        </div>
      )}
    </EnvironmentDetailsDashboard>
  )
}