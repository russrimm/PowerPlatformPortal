'use client'

import { useId, useState } from 'react'

interface ChipListProps {
  /** Values to show, one chip each. Empty and duplicate-free input is expected. */
  items: readonly string[]
  /** Chips shown before the "+N more" toggle. Defaults to 3. */
  max?: number
  /** Names the list for assistive technology, for example "Roles". */
  label: string
  /** Text shown when `items` is empty. Defaults to "None". */
  emptyText?: string
  className?: string
}

/**
 * Renders a list of tags, roles, or scopes as individual chips with a capped
 * "+N more" toggle, instead of a comma-joined string. Long values wrap inside
 * their chip rather than stretching the table cell.
 */
export function ChipList({ items, max = 3, label, emptyText = 'None', className = '' }: ChipListProps) {
  const [expanded, setExpanded] = useState(false)
  const listId = useId()

  if (items.length === 0) {
    return <span className="portal-standard-muted text-sm">{emptyText}</span>
  }

  const limit = Math.max(1, max)
  const hidden = items.length - limit
  const visible = expanded || hidden <= 0 ? items : items.slice(0, limit)

  return (
    <div className={`portal-chip-list ${className}`}>
      <ul id={listId} aria-label={label} className="flex min-w-0 flex-wrap items-center gap-1.5">
        {visible.map((item, index) => (
          <li key={`${item}-${index}`} className="max-w-full">
            <span className="portal-badge portal-badge-neutral portal-badge-plain">{item}</span>
          </li>
        ))}
        {hidden > 0 && (
          <li>
            <button
              type="button"
              className="portal-btn portal-btn-ghost portal-btn-sm"
              aria-expanded={expanded}
              aria-controls={listId}
              onClick={() => setExpanded((open) => !open)}
            >
              {expanded ? 'Show fewer' : `+${hidden} more`}
              <span className="sr-only"> {label.toLowerCase()}</span>
            </button>
          </li>
        )}
      </ul>
    </div>
  )
}

export default ChipList
