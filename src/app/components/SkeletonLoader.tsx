/**
 * Reusable skeleton loader components for better loading UX
 */

interface TableSkeletonProps {
  rows?: number
  columns?: number
  showHeader?: boolean
}

interface CardSkeletonProps {
  count?: number
}

interface ListSkeletonProps {
  items?: number
}

export function TableSkeleton({ rows = 10, columns = 5, showHeader = true }: TableSkeletonProps) {
  return (
    <div className="animate-pulse">
      {showHeader && (
        <div className="flex gap-4 mb-4 pb-4 border-b border-gray-200 dark:border-gray-700">
          {Array.from({ length: columns }).map((_, i) => (
            <div
              key={i}
              className="h-4 bg-gray-300 dark:bg-gray-700 rounded"
              style={{ width: i === 0 ? '25%' : '15%' }}
            />
          ))}
        </div>
      )}
      <div className="space-y-3">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="flex gap-4 items-center">
            {Array.from({ length: columns }).map((_, j) => (
              <div
                key={j}
                className="h-8 bg-gray-200 dark:bg-gray-800 rounded"
                style={{ width: j === 0 ? '25%' : '15%' }}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

export function CardSkeleton({ count = 4 }: CardSkeletonProps) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="animate-pulse bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4"
        >
          <div className="h-4 bg-gray-300 dark:bg-gray-700 rounded w-3/4 mb-3" />
          <div className="h-8 bg-gray-200 dark:bg-gray-800 rounded w-1/2 mb-2" />
          <div className="h-3 bg-gray-200 dark:bg-gray-800 rounded w-full" />
        </div>
      ))}
    </div>
  )
}

export function ListSkeleton({ items = 8 }: ListSkeletonProps) {
  return (
    <div className="animate-pulse space-y-3">
      {Array.from({ length: items }).map((_, i) => (
        <div
          key={i}
          className="flex items-center gap-4 p-4 bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700"
        >
          <div className="w-10 h-10 bg-gray-300 dark:bg-gray-700 rounded-full flex-shrink-0" />
          <div className="flex-1 space-y-2">
            <div className="h-4 bg-gray-300 dark:bg-gray-700 rounded w-1/4" />
            <div className="h-3 bg-gray-200 dark:bg-gray-800 rounded w-3/4" />
          </div>
          <div className="h-8 bg-gray-200 dark:bg-gray-800 rounded w-20" />
        </div>
      ))}
    </div>
  )
}

export function PageSkeleton() {
  return (
    <div className="animate-pulse p-6">
      <div className="mb-6">
        <div className="h-8 bg-gray-300 dark:bg-gray-700 rounded w-1/4 mb-2" />
        <div className="h-4 bg-gray-200 dark:bg-gray-800 rounded w-1/2" />
      </div>
      <CardSkeleton count={4} />
      <div className="mt-8">
        <TableSkeleton rows={8} columns={6} />
      </div>
    </div>
  )
}
