import React from 'react'
import { PaginationControls } from '../PaginationControls'

interface EnvironmentPaginationProps {
  currentPage: number
  totalPages: number
  startIndex: number
  endIndex: number
  filteredCount: number
  totalCount: number
  onPageChange: (page: number) => void
}

export function EnvironmentPagination({
  currentPage,
  totalPages,
  startIndex,
  endIndex,
  filteredCount,
  totalCount,
  onPageChange
}: EnvironmentPaginationProps) {
  return (
    <PaginationControls
      currentPage={currentPage}
      totalPages={totalPages}
      startIndex={startIndex}
      endIndex={endIndex}
      filteredCount={filteredCount}
      totalCount={totalCount}
      onPageChange={onPageChange}
    />
  )
}
