'use client'

import { useMemo, useState } from 'react'
import type { KnownIssue } from '@/app/api/power-platform/known-issues/_data'
import { formatAbsoluteDateTime } from '@/lib/time'

function getSeverityColor(severity: string) {
  switch (severity?.toLowerCase()) {
    case 'critical': return 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)'
    case 'high':     return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
    case 'medium':   return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
    case 'low':      return 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
    default:         return 'bg-(--portal-standard-surface) text-(--portal-standard-text)'
  }
}

function getStatusColor(status: string) {
  switch (status?.toLowerCase()) {
    case 'resolved':
    case 'fixed':       return 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)'
    case 'investigating':
    case 'identified':  return 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
    case 'monitoring':  return 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)'
    default:            return 'bg-(--portal-standard-surface) text-(--portal-standard-text)'
  }
}

function formatDate(dateString: string) {
  return formatAbsoluteDateTime(dateString, 'N/A')
}

function isResolved(status: string) {
  return ['resolved', 'fixed'].includes(status?.toLowerCase())
}

interface Props {
  issues: KnownIssue[]
}

export default function KnownIssuesList({ issues }: Props) {
  const [hideResolved, setHideResolved] = useState(false)

  // Active issues first, then newest update first.
  const sorted = useMemo(() => {
    const time = (value?: string) => {
      const parsed = value ? Date.parse(value) : NaN
      return Number.isNaN(parsed) ? 0 : parsed
    }
    return [...issues].sort((a, b) => {
      const resolvedDiff = Number(isResolved(a.status)) - Number(isResolved(b.status))
      if (resolvedDiff !== 0) return resolvedDiff
      return time(b.lastUpdated ?? b.publishedDate) - time(a.lastUpdated ?? a.publishedDate)
    })
  }, [issues])

  const visible = hideResolved ? sorted.filter((i) => !isResolved(i.status)) : sorted

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <p role="status" className="text-sm text-(--portal-standard-muted)">
          Showing {visible.length} of {issues.length} known issue{issues.length !== 1 ? 's' : ''}
        </p>
        <button
          type="button"
          aria-pressed={hideResolved}
          onClick={() => setHideResolved((v) => !v)}
          className={`portal-btn ${hideResolved ? 'portal-btn-primary' : 'portal-btn-secondary'}`}
        >
          <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            {hideResolved ? (
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.6 3.6m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
            ) : (
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 12c0 0 3.6-7 9-7s9 7 9 7-3.6 7-9 7-9-7-9-7z M12 12m-3 0a3 3 0 106 0 3 3 0 00-6 0" />
            )}
          </svg>
          {hideResolved ? 'Show resolved' : 'Hide resolved'}
        </button>
      </div>

      {/* Empty state after filtering */}
      {visible.length === 0 && (
        <div className="bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 rounded-lg p-6 text-center">
          <svg className="w-12 h-12 text-(--portal-standard-success-text) mx-auto mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <h3 className="text-lg font-semibold text-(--portal-standard-success-text) mb-1">No active issues</h3>
          <p className="text-(--portal-standard-success-text)">All current issues are resolved</p>
        </div>
      )}

      {/* Issues */}
      {visible.map((issue, index) => (
        <div
          key={issue.id || index}
          className="bg-(--portal-standard-panel) rounded-lg shadow border border-(--portal-standard-border) overflow-hidden"
        >
          <div className="p-4 sm:p-6">
            {/* Badges */}
            <div className="flex flex-wrap items-start gap-3 mb-3">
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${getSeverityColor(issue.severity)}`}>
                {issue.severity || 'Unknown'}
              </span>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${getStatusColor(issue.status)}`}>
                {issue.status || 'Unknown'}
              </span>
            </div>

            {/* Title */}
            <h2 className="text-lg sm:text-xl font-semibold text-(--portal-standard-text) dark:text-white mb-2">
              {issue.title || 'Untitled issue'}
            </h2>

            {/* Description — only shown if it adds value beyond the title */}
            {issue.description && (
              <p className="text-sm sm:text-base text-(--portal-standard-text) mb-4">
                {issue.description}
              </p>
            )}

            {/* Impacted Services */}
            {issue.impactedServices && issue.impactedServices.length > 0 && (
              <div className="mb-4">
                <h3 className="text-sm font-medium text-(--portal-standard-text) dark:text-white mb-2">Impacted services:</h3>
                <div className="flex flex-wrap gap-2">
                  {issue.impactedServices.map((service, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center px-2.5 py-0.5 rounded bg-(--portal-standard-surface) text-xs text-(--portal-standard-text)"
                    >
                      {service}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Workaround */}
            {issue.workaround && (
              <div className="mb-4 p-3 bg-(--portal-standard-info-bg) border border-(--portal-standard-info-text)/30 rounded">
                <h3 className="text-sm font-medium text-(--portal-standard-info-text) mb-1">Workaround:</h3>
                <p className="text-sm text-(--portal-standard-info-text)">{issue.workaround}</p>
              </div>
            )}

            {/* Resolution */}
            {issue.resolution && (
              <div className="mb-4 p-3 bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 rounded">
                <h3 className="text-sm font-medium text-(--portal-standard-success-text) mb-1">Resolution:</h3>
                <p className="text-sm text-(--portal-standard-success-text)">{issue.resolution}</p>
              </div>
            )}

            {/* Metadata */}
            <div className="flex flex-wrap gap-4 text-xs sm:text-sm text-(--portal-standard-muted) pt-3 border-t border-(--portal-standard-border)">
              {issue.publishedDate && (
                <div><span className="font-medium">Published:</span> {formatDate(issue.publishedDate)}</div>
              )}
              {issue.lastUpdated && (
                <div><span className="font-medium">Updated:</span> {formatDate(issue.lastUpdated)}</div>
              )}
              {issue.id && (
                <div><span className="font-medium">ID:</span> {issue.id}</div>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}
