'use client'

import { useState } from 'react'
import { useApiData } from '@/lib/apiClient'
import PageHeader from '@/app/components/PageHeader'
import { ArrowPathIcon, ArrowRightIcon, ChartBarIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'
import { formatAbsoluteDateTime, formatCalendarDate } from '@/lib/time'

interface TenantCapacityData {
  capacitySummary?: {
    status?: string
    statusMessage?: string
    statusMessageCode?: string
    finOpsStatus?: string
    finOpsStatusMessage?: string
    finOpsStatusMessageCode?: string
  }
  tenantCapacities?: TenantCapacity[]
  licenseModelType?: string
  temporaryLicenseInfo?: {
    hasTemporaryLicense?: boolean
    temporaryLicenseExpiryDate?: string
  }
  legacyModelCapacity?: {
    totalCapacity: number
    totalConsumption: number
    capacityUnits: string
  }
  tenantId?: string
}

interface TenantCapacity {
  capacityType: string
  capacityUnits: string
  totalCapacity: number
  maxCapacity: number
  status: string
  consumption?: {
    actual: number
    rated: number
    actualUpdatedOn?: string
    ratedUpdatedOn?: string
  }
  overflowCapacity?: OverflowCapacity[]
  capacityEntitlements?: CapacityEntitlement[]
}

interface OverflowCapacity {
  capacityType: string
  value: number
}

interface CapacityEntitlement {
  capacityType: string
  capacitySubType: string
  totalCapacity: number
  licenses?: License[]
}

interface License {
  displayName?: string
  entitlementCode?: string
  paid?: { enabled: number }
  trial?: { enabled: number }
}

export default function TenantCapacityPage() {
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  // Use SWR for data fetching with automatic caching and error handling
  const { data, error: fetchError, isLoading, isValidating, mutate: refetch } = useApiData<TenantCapacityData>('/api/power-platform/licensing/tenant-capacity', {
    dedupingInterval: 60000, // Cache for 60 seconds
    onSuccess: () => setUpdatedAt(new Date().toISOString()),
    // Don't retry on 403/404 errors (API unavailable)
    shouldRetryOnError: (error) => {
      return !(error.status === 403 || error.status === 404 || error.status === 401)
    }
  })

  const header = (
    <PageHeader
      eyebrow="Power Platform"
      title="Tenant Capacity Details"
      description="View tenant-wide licensed capacity and aggregate consumption"
      icon={ChartBarIcon}
      accent="teal"
      updatedAt={data ? updatedAt : null}
      stale={Boolean(fetchError && data)}
      onRefresh={() => refetch()}
      refreshing={isLoading || isValidating}
    />
  )

  // Detect API availability issues based on error status or response
  const error = fetchError 
    ? (fetchError.message?.includes('Admin consent required') || fetchError.message?.includes('consent')
        ? 'Admin consent required: The Power Platform Licensing API requires admin consent for this application. Please have your tenant administrator grant consent for the https://api.powerplatform.com/.default API permission in Azure Portal > App registrations > API permissions.'
        : fetchError.status === 403 || fetchError.status === 404 || 
          (fetchError.status === 401 && fetchError.message?.includes('insufficient')) ||
          fetchError.message?.includes('non-JSON')
        ? 'The Power Platform Licensing API is not accessible with current permissions. This endpoint may require Power Platform Administrator role or may not be available in your tenant.'
        : fetchError.message || 'Failed to fetch tenant capacity')
    : null

  const fetchCapacityData = async () => {
    await refetch()
  }

  const formatBytes = (bytes: number | undefined, units: string = 'MB'): string => {
    if (!bytes && bytes !== 0) return 'N/A'
    
    // The Power Platform Licensing API returns values already in MB, not bytes
    // Convert MB to GB for better readability
    if (units === 'MB') {
      const gb = bytes / 1024
      return `${gb.toFixed(2)} GB`
    } else if (units === 'GB') {
      return `${bytes.toFixed(2)} GB`
    }
    return `${bytes} ${units}`
  }

  const getCapacityTypeLabel = (type: string): string => {
    const labels: Record<string, string> = {
      'Database': 'Database storage',
      'File': 'File storage',
      'Log': 'Log storage',
      'M365Database': 'M365 database',
      'TrialDatabase': 'Trial database',
      'TrialFile': 'Trial file',
      'TrialLog': 'Trial log',
      'FinOpsDatabase': 'FinOps database',
      'FinOpsFile': 'FinOps file',
      'ApiCallCount': 'API Calls',
      'CapacityPass': 'Capacity pass',
    }
    return labels[type] || type
  }

  const getStatusColor = (status: string | undefined): string => {
    switch (status?.toLowerCase()) {
      case 'available':
        return 'text-(--portal-standard-success-text)'
      case 'availablebyoverflow':
        return 'text-(--portal-standard-warning-text)'
      case 'notavailable':
        return 'text-(--portal-standard-danger-text)'
      default:
        return 'text-(--portal-standard-muted)'
    }
  }

  const getStatusBadgeColor = (status: string | undefined): string => {
    switch (status?.toLowerCase()) {
      case 'available':
        return 'portal-standard-status-success'
      case 'availablebyoverflow':
        return 'portal-standard-status-warning'
      case 'notavailable':
        return 'portal-standard-status-danger'
      default:
        return 'portal-standard-status-info'
    }
  }

  if (isLoading) {
    return (
      <div className="p-4 sm:p-6 space-y-4">
        {header}
        <div role="status" className="flex flex-col items-center justify-center py-12">
          <div aria-hidden="true" className="animate-spin motion-reduce:animate-none rounded-full h-12 w-12 border-b-2 border-(--portal-standard-accent) mb-4"></div>
          <span className="text-lg text-(--portal-standard-muted)">Loading tenant capacity details…</span>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="p-4 sm:p-6 space-y-4">
        {header}
        <div role="alert" className="portal-card rounded-2xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-text)/5 p-4 sm:p-6">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="text-(--portal-standard-danger-text) text-xl">⚠️</span>
            <div className="flex-1">
              <h3 className="font-semibold text-(--portal-standard-danger-text) mb-2">Could not load tenant capacity</h3>
              <p className="text-sm text-(--portal-standard-text) whitespace-pre-wrap">{error}</p>

              <button
                type="button"
                onClick={fetchCapacityData}
                className="portal-btn portal-btn-danger mt-4"
              >
                <ArrowPathIcon aria-hidden="true" className="h-4 w-4" />
                Retry
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (!data) {
    return (
      <div className="p-4 sm:p-6 space-y-4">
        {header}
        <div className="text-(--portal-standard-muted)">No capacity data was returned for this tenant.</div>
      </div>
    )
  }

  const { capacitySummary, tenantCapacities, licenseModelType, temporaryLicenseInfo, legacyModelCapacity } = data

  return (
    <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
      {header}

      {/* Quick Links */}
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href="/power-platform/licensing/billing-policies"
          className="portal-btn portal-btn-secondary inline-flex items-center gap-2"
        >
          Billing plans
          <ArrowRightIcon aria-hidden="true" className="h-3.5 w-3.5" />
        </Link>
      </div>

      {/* Summary Status */}
      {capacitySummary && (
        <div className="portal-card rounded-2xl border border-white/10 p-6">
          <h2 className="text-lg font-semibold text-(--portal-standard-text) mb-4">Capacity summary</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <div className="text-sm text-(--portal-standard-muted) mb-1">Overall Status</div>
              <div className={`text-lg font-semibold ${getStatusColor(capacitySummary.status)}`}>
                {capacitySummary.status || 'Unknown'}
              </div>
              {capacitySummary.statusMessage && (
                <div className="text-sm text-(--portal-standard-text) mt-1">{capacitySummary.statusMessage}</div>
              )}
            </div>
            {capacitySummary.finOpsStatus && (
              <div>
                <div className="text-sm text-(--portal-standard-muted) mb-1">FinOps status</div>
                <div className={`text-lg font-semibold ${getStatusColor(capacitySummary.finOpsStatus)}`}>
                  {capacitySummary.finOpsStatus || 'Unknown'}
                </div>
                {capacitySummary.finOpsStatusMessage && (
                  <div className="text-sm text-(--portal-standard-text) mt-1">{capacitySummary.finOpsStatusMessage}</div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* License Model Type */}
      <div className="portal-card rounded-2xl border border-white/10 p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-(--portal-standard-text)">License model</h2>
          <span className="portal-standard-status portal-standard-status-info">
            {licenseModelType === 'StorageDriven' ? 'Pay-as-you-go' : (licenseModelType || 'Unknown')}
          </span>
        </div>
        {temporaryLicenseInfo?.hasTemporaryLicense && temporaryLicenseInfo.temporaryLicenseExpiryDate && (
          <div className="mt-3 text-sm text-(--portal-standard-warning-text)">
            ⚠️ Temporary license expires: {formatCalendarDate(temporaryLicenseInfo.temporaryLicenseExpiryDate)}
          </div>
        )}
      </div>

      {/* Legacy Capacity (if applicable) */}
      {legacyModelCapacity && (
        <div className="portal-card rounded-2xl border border-white/10 p-6">
          <h2 className="text-lg font-semibold text-(--portal-standard-text) mb-4">Legacy capacity</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <div className="text-sm text-(--portal-standard-muted)">Total capacity</div>
              <div className="text-xl font-bold text-(--portal-standard-text)">
                {formatBytes(legacyModelCapacity.totalCapacity, legacyModelCapacity.capacityUnits)}
              </div>
            </div>
            <div>
              <div className="text-sm text-(--portal-standard-muted)">Total consumption</div>
              <div className="text-xl font-bold text-(--portal-standard-text)">
                {formatBytes(legacyModelCapacity.totalConsumption, legacyModelCapacity.capacityUnits)}
              </div>
            </div>
            <div>
              <div className="text-sm text-(--portal-standard-muted)">Usage percentage</div>
              <div className="text-xl font-bold text-(--portal-standard-text)">
                {legacyModelCapacity.totalCapacity > 0
                  ? `${((legacyModelCapacity.totalConsumption / legacyModelCapacity.totalCapacity) * 100).toFixed(1)}%`
                  : 'N/A'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tenant Capacities */}
      {tenantCapacities && tenantCapacities.length > 0 && (
        <div className="space-y-4">
          <h2 className="text-xl font-semibold text-(--portal-standard-text)">Capacity breakdown</h2>
          {tenantCapacities.map((capacity: TenantCapacity, index: number) => (
            <div
              key={index}
              className="portal-card rounded-2xl border border-white/10 p-6"
            >
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-(--portal-standard-text)">
                  {getCapacityTypeLabel(capacity.capacityType)}
                </h3>
                <span className={`portal-standard-status ${getStatusBadgeColor(capacity.status)}`}>
                  Status: {capacity.status}
                </span>
              </div>

              {/* Consumption vs Capacity */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
                <div>
                  <div className="text-sm text-(--portal-standard-muted)">Total capacity</div>
                  <div className="text-lg font-bold text-(--portal-standard-text)">
                    {formatBytes(capacity.totalCapacity, capacity.capacityUnits)}
                  </div>
                </div>
                <div>
                  <div className="text-sm text-(--portal-standard-muted)">Max capacity</div>
                  <div className="text-lg font-bold text-(--portal-standard-text)">
                    {formatBytes(capacity.maxCapacity, capacity.capacityUnits)}
                  </div>
                </div>
                <div>
                  <div className="text-sm text-(--portal-standard-muted)">Current usage (actual)</div>
                  <div className="text-lg font-bold text-(--portal-standard-info-text)">
                    {formatBytes(capacity.consumption?.actual, capacity.capacityUnits)}
                  </div>
                  {capacity.consumption?.actualUpdatedOn && (
                    <div className="text-xs text-(--portal-standard-muted)">
                      Updated: {formatAbsoluteDateTime(capacity.consumption.actualUpdatedOn)}
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-sm text-(--portal-standard-muted)">Rated usage</div>
                  <div className="text-lg font-bold text-(--portal-standard-text)">
                    {formatBytes(capacity.consumption?.rated, capacity.capacityUnits)}
                  </div>
                  {capacity.consumption?.ratedUpdatedOn && (
                    <div className="text-xs text-(--portal-standard-muted)">
                      Updated: {formatAbsoluteDateTime(capacity.consumption.ratedUpdatedOn)}
                    </div>
                  )}
                </div>
              </div>

              {/* Usage Bar */}
              {capacity.totalCapacity > 0 && capacity.consumption?.actual !== undefined && (() => {
                const percentage = Math.min((capacity.consumption.actual / capacity.totalCapacity) * 100, 100)
                const colorClass = percentage > 85 ? 'bg-(--portal-standard-danger-text)' : percentage > 70 ? 'bg-(--portal-standard-warning-text)' : 'bg-(--portal-standard-success-text)'

                return (
                  <div className="mb-4">
                    <div className="flex items-center justify-between text-sm mb-1">
                      <span className="text-(--portal-standard-muted)">Usage</span>
                      <span className="font-medium text-(--portal-standard-text)">
                        {percentage.toFixed(1)}%
                      </span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label={`${getCapacityTypeLabel(capacity.capacityType)} usage`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(percentage)}
                      className="w-full bg-(--portal-standard-border)/50 rounded-full h-3 relative overflow-hidden"
                    >
                      <div className={`h-3 rounded-full transition-all motion-reduce:transition-none ${colorClass}`} style={{ width: `${percentage}%` }}></div>
                    </div>
                  </div>
                )
              })()}

              {/* Overflow Capacity */}
              {capacity.overflowCapacity && capacity.overflowCapacity.length > 0 && (
                <div className="mt-4 p-3 bg-(--portal-standard-warning-text)/10 rounded-lg border border-(--portal-standard-warning-text)/30">
                  <div className="text-sm font-medium text-(--portal-standard-warning-text) mb-2">Overflow capacity</div>
                  <div className="space-y-1">
                    {capacity.overflowCapacity.map((overflow: OverflowCapacity, oIndex: number) => (
                      <div key={oIndex} className="text-sm text-(--portal-standard-warning-text)">
                        {getCapacityTypeLabel(overflow.capacityType)}: {formatBytes(overflow.value, capacity.capacityUnits)}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Entitlements */}
              {capacity.capacityEntitlements && capacity.capacityEntitlements.length > 0 && (
                <div className="mt-4">
                  <details className="group">
                    <summary className="cursor-pointer text-sm font-medium text-(--portal-standard-text) hover:text-(--portal-standard-text)">
                      View Entitlements ({capacity.capacityEntitlements.length})
                    </summary>
                    <div className="mt-3 space-y-3">
                      {capacity.capacityEntitlements.map((entitlement: CapacityEntitlement, eIndex: number) => (
                        <div key={eIndex} className="p-3 bg-(--portal-standard-surface) dark:bg-white/5 rounded-lg border border-(--portal-standard-border) dark:border-white/10">
                          <div className="flex items-center justify-between mb-2">
                            <span className="text-sm font-medium text-(--portal-standard-text)">
                              {entitlement.capacitySubType || entitlement.capacityType}
                            </span>
                            <span className="text-sm font-bold text-(--portal-standard-info-text)">
                              {formatBytes(entitlement.totalCapacity, capacity.capacityUnits)}
                            </span>
                          </div>
                          {entitlement.licenses && entitlement.licenses.length > 0 && (
                            <div className="text-xs text-(--portal-standard-muted) space-y-1">
                              {entitlement.licenses.map((license: License, lIndex: number) => (
                                <div key={lIndex} className="flex items-center justify-between">
                                  <span>{license.displayName || license.entitlementCode}</span>
                                  <span>
                                    Paid: {license.paid?.enabled || 0}, Trial: {license.trial?.enabled || 0}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </details>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
