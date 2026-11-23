import { Metadata } from 'next'
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { fetchPowerPlatformKnownIssues } from '@/app/api/power-platform/known-issues/_data'
import NativePortalFallback from '@/components/NativePortalFallback'
import KnownIssuesList from './components/KnownIssuesList'

export const metadata: Metadata = {
  title: 'Power Platform known issues',
  description: 'View known issues and service health for Power Platform'
}

export const dynamic = 'force-dynamic'

export default async function PowerPlatformKnownIssuesPage() {
  let issues: import('@/app/api/power-platform/known-issues/_data').KnownIssue[] = []
  let error: string | null = null
  let apiMessage: string | null = null

  try {
    const data = await fetchPowerPlatformKnownIssues()
    issues = data.value || []
    apiMessage = data.message || null
  } catch (err) {
    // The raw error stays in the server log; the page shows a static message.
    error = 'The known issues feed could not be loaded.'
    console.error('Error fetching Power Platform known issues:', err)
  }

  return (
    <div className="min-h-screen p-4 sm:p-6 lg:p-8">
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <PageHeader
          title="Power Platform known issues"
          description="View known issues, service disruptions, and workarounds for Power Platform services"
          icon={<ExclamationTriangleIcon />}
          accent="blue"
          className="!mb-6 sm:!mb-8"
        />

        {/* Error Display */}
        {error && (
          <div className="mb-6 space-y-4">
          <div role="alert" className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-lg p-4">
              <div className="flex items-start">
                <svg className="w-5 h-5 text-(--portal-standard-danger-text) mr-3 mt-0.5" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
                  <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                </svg>
                <div>
                  <h3 className="text-sm font-medium text-(--portal-standard-danger-text)">Could not load known issues</h3>
                  <p className="text-sm text-(--portal-standard-danger-text) mt-1">{error} Reload the page to try again.</p>
                </div>
              </div>
            </div>
            <NativePortalFallback
              portal="powerPlatformSupport"
              description="Portal 360 could not load this feed. Review current incidents and service health directly in the Power Platform admin center."
            />
          </div>
        )}

        {/* API Message/Notice */}
        {!error && apiMessage && (
          <div className="bg-(--portal-standard-info-bg) border border-(--portal-standard-info-text)/30 rounded-lg p-4 mb-6">
            <div className="flex items-start">
              <svg className="w-5 h-5 text-(--portal-standard-info-text) mr-3 mt-0.5" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
              </svg>
              <div>
                <h3 className="text-sm font-medium text-(--portal-standard-info-text)">Information</h3>
                <p className="text-sm text-(--portal-standard-info-text) mt-1">{apiMessage}</p>
              </div>
            </div>
          </div>
        )}
        {!error && apiMessage && (
          <NativePortalFallback
            portal="powerPlatformSupport"
            description="This integration returned a limited result. Use the native support center for the latest service-health details."
            className="mb-6"
          />
        )}

        {/* No Issues / Empty State */}
        {!error && !apiMessage && issues.length === 0 && (
          <div role="status" className="bg-(--portal-standard-success-bg) border border-(--portal-standard-success-text)/30 rounded-lg p-6 text-center">
            <svg aria-hidden="true" className="w-12 h-12 text-(--portal-standard-success-text) mx-auto mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <h3 className="text-lg font-semibold text-(--portal-standard-success-text) mb-1">No known issues returned</h3>
            <p className="text-(--portal-standard-success-text)">The feed lists no known issues right now. For live service health, use the Power Platform admin center.</p>
          </div>
        )}

        {/* Issues List — client component handles filter toggle */}
        {issues.length > 0 && <KnownIssuesList issues={issues} />}
      </div>
    </div>
  )
}
