'use client'

import { BugAntIcon } from '@heroicons/react/24/outline'
import { useState } from 'react'
import ReportIssueModal from './ReportIssueModal'

interface ReportIssueButtonProps {
  error: Error & { digest?: string }
  /** Identifies the surface that caught the error, included in the report. */
  boundary?: string
  /** `link` suits dense error panels; `button` suits primary error pages. */
  variant?: 'button' | 'link'
  className?: string
}

/**
 * Drop-in "Report this error" control for error boundaries and error pages.
 *
 * Owns its own modal state so callers only need to pass the error.
 */
export default function ReportIssueButton({
  error,
  boundary,
  variant = 'button',
  className = '',
}: ReportIssueButtonProps) {
  const [isOpen, setIsOpen] = useState(false)

  const classes =
    variant === 'link'
      ? `text-xs text-gray-400 dark:text-slate-500 hover:text-gray-600 dark:hover:text-slate-300 transition-colors ${className}`
      : `portal-btn portal-btn-secondary portal-btn-sm ${className}`

  return (
    <>
      <button type="button" onClick={() => setIsOpen(true)} className={classes.trim()}>
        {variant === 'button' && <BugAntIcon className="h-4 w-4" aria-hidden="true" />}
        Report this error
      </button>

      {isOpen && (
        <ReportIssueModal
          isOpen={isOpen}
          error={error}
          boundary={boundary}
          onClose={() => setIsOpen(false)}
        />
      )}
    </>
  )
}
