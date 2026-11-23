import { CardSkeleton, ListSkeleton, TableSkeleton } from './SkeletonLoader'

interface SectionLoadingProps {
  /** Human-readable section name used for the screen-reader announcement. */
  section?: string
  /** Shape of the placeholder content. Defaults to summary cards plus a table. */
  variant?: 'table' | 'cards' | 'list'
  /** Number of skeleton rows for the `table` variant. */
  rows?: number
}

/**
 * Shared UI for App Router `loading.tsx` boundaries.
 *
 * Renders an accessible placeholder while a segment's server work (usually a
 * Graph-backed fetch) resolves, instead of leaving the content area blank.
 */
export default function SectionLoading({
  section,
  variant = 'table',
  rows = 10,
}: SectionLoadingProps) {
  return (
    <div
      className="p-4 md:p-6 min-w-0"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <span className="sr-only">{section ? `Loading ${section}…` : 'Loading…'}</span>

      <div aria-hidden="true" className="max-w-[1920px] mx-auto">
        <div className="animate-pulse mb-6">
          <div className="h-8 bg-gray-300 dark:bg-gray-700 rounded w-64 mb-2" />
          <div className="h-4 bg-gray-200 dark:bg-gray-800 rounded w-96 max-w-full" />
        </div>

        <CardSkeleton count={4} />

        {variant === 'table' && (
          <div className="mt-8 bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-700 p-4">
            <TableSkeleton rows={rows} columns={5} showHeader />
          </div>
        )}

        {variant === 'list' && (
          <div className="mt-8">
            <ListSkeleton items={6} />
          </div>
        )}
      </div>
    </div>
  )
}
