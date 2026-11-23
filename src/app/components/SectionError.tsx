'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { trackException } from '@/lib/appInsights'
import ReportIssueButton from './ReportIssueButton'

interface SectionErrorProps {
  error: Error & { digest?: string }
  /** Re-renders the failed segment without a full page reload. */
  reset: () => void
  /** Human-readable section name, e.g. "Conditional Access". Omit for the app-wide boundary. */
  section?: string
  /** Where the secondary link points. Defaults to the dashboard. */
  homeHref?: string
  /** Label for the secondary link. */
  homeLabel?: string
}

/**
 * Shared UI for App Router `error.tsx` boundaries.
 *
 * Section boundaries keep the surrounding navigation usable and scope "Try again"
 * to the segment that failed, so one bad Graph call no longer blanks the portal.
 */
export default function SectionError({
  error,
  reset,
  section,
  homeHref = '/',
  homeLabel = 'Go to dashboard',
}: SectionErrorProps) {
  const [copied, setCopied] = useState(false)
  const boundary = section ? `Section:${section}` : 'NextErrorPage'

  useEffect(() => {
    trackException(error, { errorBoundary: boundary })
  }, [error, boundary])

  const handleCopyDetails = () => {
    const details = [
      `Error: ${error.message}`,
      section ? `Section: ${section}` : '',
      error.digest ? `Digest: ${error.digest}` : '',
      `URL: ${typeof window !== 'undefined' ? window.location.href : ''}`,
      `Time: ${new Date().toISOString()}`,
    ]
      .filter(Boolean)
      .join('\n')
    navigator.clipboard
      .writeText(details)
      .then(() => {
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      })
      .catch(() => {})
  }

  return (
    <div className="flex flex-col items-center justify-center py-16 px-4 text-center gap-4">
      <div className="flex items-center justify-center w-16 h-16 rounded-full bg-red-100 dark:bg-red-900/30">
        <svg
          className="h-8 w-8 text-red-600 dark:text-red-400"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.732-.833-2.5 0L4.268 18.5c-.77.833.192 2.5 1.732 2.5z"
          />
        </svg>
      </div>
      <div role="alert" className="flex flex-col items-center gap-2">
        <h1 className="text-2xl font-semibold text-[color:var(--portal-standard-text)]">
          {section ? `${section} couldn't be loaded` : 'Something went wrong'}
        </h1>
        <p className="portal-standard-muted max-w-md">
          {section
            ? 'This section failed to load. The rest of the portal is still available.'
            : 'An unexpected error occurred. Try again, or return to the dashboard.'}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-3 mt-2">
        <button type="button" onClick={reset} className="portal-btn portal-btn-primary portal-btn-sm">
          Try again
        </button>
        <Link href={homeHref} className="portal-btn portal-btn-secondary portal-btn-sm">
          {homeLabel}
        </Link>
        <ReportIssueButton error={error} boundary={boundary} />
      </div>
      <button
        type="button"
        onClick={handleCopyDetails}
        className="portal-nav-muted mt-2 text-xs transition-colors hover:text-[color:var(--portal-standard-text)]"
      >
        {copied ? '✓ Copied error details' : 'Copy error details for support'}
      </button>
      <span role="status" className="sr-only">
        {copied ? 'Error details copied to the clipboard.' : ''}
      </span>
    </div>
  )
}
