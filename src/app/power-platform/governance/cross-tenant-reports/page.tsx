'use client'

import { useEffect, useState } from 'react'
import { CloudArrowUpIcon, DocumentMagnifyingGlassIcon, ArrowPathIcon } from '@heroicons/react/24/outline'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn, type DataTableState } from '@/components/ui/data-table'
import { formatAbsoluteDateTime, formatCalendarDate } from '@/lib/time'
import { recoverPortalSession } from '@/lib/clientAuthRecovery'

function dateSortValue(value: string | undefined): number | null {
  const time = value ? Date.parse(value) : Number.NaN
  return Number.isNaN(time) ? null : time
}

interface CrossTenantReport {
  reportId: string  // Changed from 'id' to match API response
  status: string
  requestDate: string  // Changed from 'createdDateTime'
  startDate: string
  endDate: string
  tenantId: string
  '@odata.nextLink'?: string
  connections?: Array<{
    connectionType: 'Inbound' | 'Outbound'
    tenantId: string
  }>
}

export default function CrossTenantReportsPage() {
  const [reports, setReports] = useState<CrossTenantReport[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [selectedReport, setSelectedReport] = useState<CrossTenantReport | null>(null)
  const [showDetails, setShowDetails] = useState(false)

  useEffect(() => {
    loadReports()
  }, [])

  const loadReports = async () => {
    setLoading(true)
    setError(null)

    try {
      const response = await fetch('/api/power-platform/governance/cross-tenant-reports')
      
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}))
        
        // Check if this is an auth error
        if (errorData.requiresAuth || response.status === 401) {
          throw new Error(errorData.message || errorData.error || 'Authentication required. Please sign in again.')
        }
        
        throw new Error(errorData.error || 'Failed to load reports')
      }

      const data = await response.json()
      const reportsList = data.value || []
      
      // Log to debug if IDs are unique
      // console.log('Reports loaded:', reportsList.length)
      // console.log('Report IDs:', reportsList.map((r: CrossTenantReport) => r.reportId))
      
      setReports(reportsList)
    } catch (err) {
      console.error('Error loading reports:', err)
      setError(err instanceof Error ? err.message : 'An error occurred')
    } finally {
      setLoading(false)
    }
  }

  const createReport = async () => {
    setCreating(true)
    setError(null)

    try {
      const response = await fetch('/api/power-platform/governance/cross-tenant-reports', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          name: `Cross-Tenant Report ${new Date().toISOString()}`
        })
      })

      if (!response.ok) {
        const errorData = await response.json()
        throw new Error(errorData.error || 'Failed to create report')
      }

      // Reload reports after creation
      await loadReports()
    } catch (err) {
      console.error('Error creating report:', err)
      setError(err instanceof Error ? err.message : 'An error occurred')
    } finally {
      setCreating(false)
    }
  }

  const viewReportDetails = async (report: CrossTenantReport) => {
    try {
      const response = await fetch(`/api/power-platform/governance/cross-tenant-reports/${report.reportId}`)
      
      if (!response.ok) {
        const errorData = await response.json()
        throw new Error(errorData.error || 'Failed to load report details')
      }

      const data = await response.json()
      setSelectedReport(data)
      setShowDetails(true)
    } catch (err) {
      console.error('Error loading report details:', err)
      setError(err instanceof Error ? err.message : 'An error occurred')
    }
  }

  const getStatusBadge = (status: string) => {
    const statusLower = status?.toLowerCase() || ''

    if (statusLower.includes('completed') || statusLower.includes('success')) {
      return <span className="px-2 py-1 text-xs font-semibold rounded-full bg-(--portal-standard-success-text)/15 text-(--portal-standard-success-text) border border-(--portal-standard-success-text)/30">
        {status}
      </span>
    } else if (statusLower.includes('running') || statusLower.includes('processing')) {
      return <span className="px-2 py-1 text-xs font-semibold rounded-full bg-portal-accent-teal-bg text-portal-accent-teal-fg border border-portal-accent-teal-border">
        {status}
      </span>
    } else if (statusLower.includes('failed') || statusLower.includes('error')) {
      return <span className="px-2 py-1 text-xs font-semibold rounded-full bg-(--portal-standard-danger-text)/15 text-(--portal-standard-danger-text) border border-(--portal-standard-danger-text)/30">
        {status}
      </span>
    }

    return <span className="px-2 py-1 text-xs font-semibold rounded-full bg-(--portal-standard-surface) text-(--portal-standard-muted) border border-(--portal-standard-border)">
      {status}
    </span>
  }

  const tableState: DataTableState = loading && reports.length === 0 ? 'loading'
    : error && reports.length === 0 ? 'error'
      : reports.length === 0 ? 'empty'
        : 'ready'

  const columns: DataTableColumn<CrossTenantReport>[] = [
    {
      key: 'reportId',
      header: 'Report ID',
      cell: (report) => <span className="whitespace-nowrap font-medium">{report.reportId}</span>,
      sortable: true,
      sortValue: (report) => report.reportId,
      rowHeader: true,
      disableHiding: true,
    },
    {
      key: 'status',
      header: 'Status',
      cell: (report) => getStatusBadge(report.status),
      exportValue: (report) => report.status,
      sortable: true,
      sortValue: (report) => report.status,
    },
    {
      key: 'requestDate',
      header: 'Requested',
      label: 'Requested',
      cell: (report) => formatAbsoluteDateTime(report.requestDate),
      exportValue: (report) => report.requestDate,
      sortable: true,
      sortValue: (report) => dateSortValue(report.requestDate),
    },
    {
      key: 'dateRange',
      header: 'Date range',
      cell: (report) => `${formatCalendarDate(report.startDate)} - ${formatCalendarDate(report.endDate)}`,
      exportValue: (report) => `${report.startDate} - ${report.endDate}`,
      sortable: true,
      sortValue: (report) => dateSortValue(report.startDate),
    },
    {
      key: 'actions',
      header: 'Actions',
      cell: (report) => (
        <>
          <button
            type="button"
            onClick={() => viewReportDetails(report)}
            aria-label={`View details for report ${report.reportId}`}
            className="text-portal-accent-teal-fg hover:text-portal-accent-teal-fg mr-4"
          >
            View Details
          </button>
          {report.connections && report.connections.length > 0 && (
            <span className="text-(--portal-standard-muted)">
              {report.connections.length} connections
            </span>
          )}
        </>
      ),
      exportable: false,
      disableHiding: true,
    },
  ]

  return (
    <div className="min-h-screen">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        {/* Header */}
        <PageHeader
          eyebrow="Power Platform"
          title="Cross-tenant connection reports"
          description="Monitor and analyze cross-tenant connections in your Power Platform environment"
          icon={DocumentMagnifyingGlassIcon}
          accent="teal"
          actions={
            <div className="flex flex-wrap gap-2">
              <button
                onClick={createReport}
                disabled={creating}
                className="portal-btn portal-btn-primary"
              >
                <CloudArrowUpIcon className="h-5 w-5" />
                {creating ? 'Creating report…' : 'Create new report'}
              </button>
              <button
                onClick={loadReports}
                disabled={loading}
                className="portal-btn portal-btn-secondary"
              >
                <ArrowPathIcon className={`h-5 w-5 ${loading ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>
          }
        />

        {/* Error Message */}
        {error && (
          <div className="portal-card rounded-2xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-text)/5 p-4">
            <div className="flex items-start gap-3">
              <span className="text-(--portal-standard-danger-text) text-xl">⚠️</span>
              <div className="flex-1">
                <p className="text-(--portal-standard-danger-text) font-semibold mb-2">{error}</p>
                {error.includes('session') || error.includes('Authentication') || error.includes('sign in') ? (
                  <button
                    onClick={recoverPortalSession}
                    className="portal-btn portal-btn-danger portal-btn-sm"
                  >
                    <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15M12 9l-3 3m0 0l3 3m-3-3h12.75" />
                    </svg>
                    Sign In Again
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        )}

        <DataTable<CrossTenantReport>
          caption="Cross-tenant reports"
          columns={columns}
          rows={reports}
          getRowKey={(report) => report.reportId}
          state={tableState}
          errorMessage="Reports could not be loaded. Use Refresh to try again."
          emptyMessage="No reports found. Use Create new report to analyze cross-tenant connections."
          filteredEmptyMessage="No loaded reports match that search."
          onRetry={() => { void loadReports() }}
          search={{
            label: 'Search loaded reports',
            placeholder: 'Search by report ID or status',
            searchValue: (report) => `${report.reportId} ${report.status ?? ''}`,
          }}
          columnPicker={{ storageKey: 'portal360.power-platform.cross-tenant-reports.columns' }}
          exportFileName="power-platform-cross-tenant-reports.csv"
        />

        {/* Report Details Modal */}
        {showDetails && selectedReport && (
          <Dialog open={showDetails} onOpenChange={(open) => { if (!open) setShowDetails(false) }}>
            <DialogContent
              size="full"
              unstyled
              showClose={false}
              aria-describedby={undefined}
              className="portal-card rounded-2xl border border-white/10 overflow-y-auto"
            >
              <div className="p-4 sm:p-6">
                <div className="flex justify-between items-start mb-4">
                  <DialogTitle className="text-2xl font-bold text-(--portal-standard-text)">
                    Report details
                  </DialogTitle>
                  <button
                    onClick={() => setShowDetails(false)}
                    className="text-(--portal-standard-muted) hover:text-(--portal-standard-muted)"
                    aria-label="Close"
                  >
                    <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>

                <div className="space-y-4">
                  <dl className="space-y-4">
                    <div>
                      <dt className="block text-sm font-medium text-(--portal-standard-muted) mb-1">
                        Report ID
                      </dt>
                      <dd className="text-(--portal-standard-text) font-mono text-sm break-all">
                        {selectedReport.reportId}
                      </dd>
                    </div>

                    <div>
                      <dt className="block text-sm font-medium text-(--portal-standard-muted) mb-1">
                        Tenant ID
                      </dt>
                      <dd className="text-(--portal-standard-text) font-mono text-sm break-all">
                        {selectedReport.tenantId}
                      </dd>
                    </div>

                    <div>
                      <dt className="block text-sm font-medium text-(--portal-standard-muted) mb-1">
                        Status
                      </dt>
                      <dd>{getStatusBadge(selectedReport.status)}</dd>
                    </div>

                    <div>
                      <dt className="block text-sm font-medium text-(--portal-standard-muted) mb-1">
                        Requested
                      </dt>
                      <dd className="text-(--portal-standard-text)">
                        {formatAbsoluteDateTime(selectedReport.requestDate)}
                      </dd>
                    </div>

                    <div>
                      <dt className="block text-sm font-medium text-(--portal-standard-muted) mb-1">
                        Start date
                      </dt>
                      <dd className="text-(--portal-standard-text)">
                        {formatCalendarDate(selectedReport.startDate)}
                      </dd>
                    </div>

                    <div>
                      <dt className="block text-sm font-medium text-(--portal-standard-muted) mb-1">
                        End date
                      </dt>
                      <dd className="text-(--portal-standard-text)">
                        {formatCalendarDate(selectedReport.endDate)}
                      </dd>
                    </div>
                  </dl>

                  {selectedReport.connections && selectedReport.connections.length > 0 && (
                    <div>
                      <h3 className="block text-sm font-medium text-(--portal-standard-muted) mb-2">
                        Cross-tenant connections ({selectedReport.connections.length})
                      </h3>
                      <div className="max-h-60 overflow-y-auto space-y-2">
                        {selectedReport.connections.map((conn, idx) => (
                          <div key={idx} className="p-2 bg-(--portal-standard-surface) rounded border border-(--portal-standard-border)">
                            <p className="text-xs font-mono text-(--portal-standard-text) break-all mb-1">
                              {conn.tenantId}
                            </p>
                            <span className={`inline-block px-2 py-1 text-xs rounded ${
                              conn.connectionType === 'Inbound'
                                ? 'bg-portal-accent-teal-bg text-portal-accent-teal-fg border border-portal-accent-teal-border'
                                : 'bg-(--portal-standard-success-text)/15 text-(--portal-standard-success-text) border border-(--portal-standard-success-text)/30'
                            }`}>
                              {conn.connectionType}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="mt-6 flex justify-end">
                  <button
                    onClick={() => setShowDetails(false)}
                    className="portal-btn portal-btn-secondary"
                  >
                    Close
                  </button>
                </div>
              </div>
              </DialogContent>
            </Dialog>
        )}
      </div>
    </div>
  )
}
