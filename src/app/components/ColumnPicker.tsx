'use client'
import { useRouter } from 'next/navigation'

interface Column {
  key: string
  label: string
  disabled?: boolean
}

interface Props {
  allColumns: Column[]
  selectedColumns: string[]
  searchParams?: unknown
  onSelectedColumnsChange?: (columns: string[]) => void
  onClose?: () => void
}

export default function ColumnPicker({
  allColumns,
  selectedColumns,
  onSelectedColumnsChange,
  onClose,
}: Props) {
  const router = useRouter()

  function handleChange(colKey: string, disabled?: boolean) {
    if (disabled) return
    const newCols = selectedColumns.includes(colKey)
      ? selectedColumns.filter(k => k !== colKey)
      : [...selectedColumns, colKey]
    if (onSelectedColumnsChange) {
      onSelectedColumnsChange(newCols.length ? newCols : selectedColumns)
      return
    }
    // Build params from current URL to avoid object/array coercion issues
    const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '')
    params.set('columns', newCols.join(','))
    params.delete('next')
    params.delete('prev')
    // Use replace instead of push to avoid history pollution and reduce re-renders
    router.replace(`?${params.toString()}`, { scroll: false })
  }

  return (
    <div className="portal-card w-60 rounded-lg p-4 shadow-lg z-20 relative">
      {onClose && (
        <button
          className="portal-btn portal-btn-ghost portal-btn-xs absolute right-2 top-2"
          onClick={onClose}
          aria-label="Close"
          type="button"
        >
          ×
        </button>
      )}
      <div className="mb-2 font-medium">Columns</div>
      <div className="flex flex-col gap-2">
        {allColumns.map(col => (
          <label key={col.key} className="flex items-center gap-2 text-sm portal-standard-muted">
            <input
              type="checkbox"
              name="columns"
              value={col.key}
              checked={selectedColumns.includes(col.key)}
              disabled={col.disabled}
              onChange={() => handleChange(col.key, col.disabled)}
            />
            {col.label}
          </label>
        ))}
      </div>
    </div>
  )
} 