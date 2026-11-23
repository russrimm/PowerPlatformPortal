'use client'
import React, { forwardRef } from 'react'
import { Columns3 } from 'lucide-react'

export interface ColumnsButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** Number of columns currently shown. Announced and shown as a tooltip only. */
  visibleCount?: number
  /** Total number of columns that can be shown. */
  totalCount?: number
}

/**
 * The one trigger every table uses to open its add/remove columns control.
 * Keep the icon, label, size and accessible name identical everywhere; pass
 * disclosure state (`aria-expanded`, `aria-controls`) and `onClick` through.
 * It forwards its ref and props so it also works as a Radix `asChild` trigger.
 */
export const ColumnsButton = forwardRef<HTMLButtonElement, ColumnsButtonProps>(function ColumnsButton(
  { visibleCount, totalCount, className, type = 'button', ...rest },
  ref,
) {
  const counts = typeof visibleCount === 'number' && typeof totalCount === 'number'
    ? ` (${visibleCount} of ${totalCount} shown)`
    : ''
  return (
    <button
      ref={ref}
      type={type}
      aria-label={`Columns: add or remove columns${counts}`}
      title={`Add or remove columns${counts}`}
      className={['portal-btn portal-btn-secondary portal-btn-sm shrink-0', className].filter(Boolean).join(' ')}
      {...rest}
    >
      <Columns3 className="h-4 w-4" aria-hidden="true" />
      <span>Columns</span>
    </button>
  )
})
