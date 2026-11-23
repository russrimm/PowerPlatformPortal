'use client'

import { useEffect, useRef } from 'react'

interface SelectionHeaderProps {
  selectedCount: number
  pageCount: number
  onChange: (selected: boolean) => void
}

export function RowSelectionHeader({
  selectedCount,
  pageCount,
  onChange,
}: SelectionHeaderProps) {
  const checkbox = useRef<HTMLInputElement>(null)
  const allSelected = pageCount > 0 && selectedCount === pageCount

  useEffect(() => {
    if (checkbox.current) {
      checkbox.current.indeterminate = selectedCount > 0 && !allSelected
    }
  }, [allSelected, selectedCount])

  return (
    <input
      ref={checkbox}
      type="checkbox"
      checked={allSelected}
      disabled={pageCount === 0}
      aria-label={`Select all ${pageCount} items on this page`}
      onChange={(event) => onChange(event.target.checked)}
    />
  )
}

interface SelectionCellProps {
  checked: boolean
  label: string
  onChange: (selected: boolean) => void
}

export function RowSelectionCell({ checked, label, onChange }: SelectionCellProps) {
  return (
    <input
      type="checkbox"
      checked={checked}
      aria-label={`Select ${label}`}
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => onChange(event.target.checked)}
    />
  )
}
