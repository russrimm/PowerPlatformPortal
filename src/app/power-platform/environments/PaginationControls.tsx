'use client'

interface PaginationControlsProps {
  currentPage: number
  totalPages: number
  startIndex: number
  endIndex: number
  filteredCount: number
  totalCount: number
  onPageChange: (page: number) => void
}

/**
 * Pagination controls for the environments list
 * Displays the current page range and navigation buttons
 */
export function PaginationControls({ 
  currentPage, 
  totalPages, 
  startIndex, 
  endIndex, 
  filteredCount, 
  totalCount, 
  onPageChange 
}: PaginationControlsProps) {
  const shouldPaginate = totalPages > 1

  return (
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <div className="text-sm text-(--portal-standard-muted)">
        Showing {startIndex + 1}-{Math.min(endIndex, filteredCount)} of {filteredCount}
        {totalCount !== filteredCount && ` (filtered from ${totalCount} total)`}
      </div>
      {shouldPaginate && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => onPageChange(Math.max(1, currentPage - 1))}
            disabled={currentPage === 1}
            className="px-3 py-1 text-sm border rounded disabled:opacity-50 disabled:cursor-not-allowed hover:bg-(--portal-standard-border)/30"
          >
            Previous
          </button>
          <span className="text-sm text-(--portal-standard-muted)">
            Page {currentPage} of {totalPages}
          </span>
          <button
            onClick={() => onPageChange(Math.min(totalPages, currentPage + 1))}
            disabled={currentPage === totalPages}
            className="px-3 py-1 text-sm border rounded disabled:opacity-50 disabled:cursor-not-allowed hover:bg-(--portal-standard-border)/30"
          >
            Next
          </button>
        </div>
      )}
    </div>
  )
}
