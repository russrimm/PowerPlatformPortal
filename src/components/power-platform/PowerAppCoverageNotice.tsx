'use client'

import { describePowerAppCoverage, type PowerAppTypeStatus } from '@/lib/power-platform/powerAppKinds'

interface PowerAppCoverageNoticeProps {
  typeStatus: readonly PowerAppTypeStatus[] | null | undefined
  className?: string
}

/**
 * Says which Power Apps types could not be read or were cut off, so a missing type is never mistaken
 * for an empty one. Renders nothing when every type was read in full.
 */
export function PowerAppCoverageNotice({ typeStatus, className = '' }: PowerAppCoverageNoticeProps) {
  const issues = describePowerAppCoverage(typeStatus)
  if (issues.length === 0) return null

  return (
    <div
      role="status"
      data-testid="power-app-coverage-notice"
      className={`rounded border border-(--portal-standard-warning-text)/40 bg-(--portal-standard-warning-bg) px-4 py-3 text-sm text-(--portal-standard-warning-text) ${className}`}
    >
      <p className="font-medium">This app list is incomplete</p>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {issues.map(issue => (
          <li key={`${issue.state}-${issue.label}`} className="wrap-anywhere">
            {issue.state === 'unavailable' ? (
              <>
                <strong>{issue.label}: Unavailable.</strong> {issue.reason.charAt(0).toUpperCase()}{issue.reason.slice(1)}.{' '}
                {issue.count > 0
                  ? `Only ${issue.count.toLocaleString('en-US')} were read before the failure.`
                  : 'These apps are not listed and their count is unknown, not zero.'}
              </>
            ) : (
              <>
                <strong>{issue.label}:</strong> showing the first {issue.count.toLocaleString('en-US')}; more exist ({issue.reason}).
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

export default PowerAppCoverageNotice
