'use client'

import { BeakerIcon, CheckBadgeIcon, CircleStackIcon, CloudIcon } from '@heroicons/react/24/outline'
import React, { useMemo } from 'react'
import type { EnvironmentRecord } from '../types'
import { getEnvironmentDashboard } from '../utils/environmentDashboard'
import { formatBytes } from '../utils/formatters'

interface EnvironmentDetailsDashboardProps {
  environments: EnvironmentRecord[]
  children?: React.ReactNode
}

function StatCard({ tone, label, value, sub, icon: Icon }: {
  tone: 'blue' | 'green' | 'orange' | 'cyan'
  label: string
  value: string | number
  sub: string
  icon: React.ComponentType<{ className?: string }>
}) {
  return (
    <div className="portal-metric-card rounded-xl p-4" data-tone={tone}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-medium">{label}</h3>
        <span className="portal-metric-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" aria-hidden="true">
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className="mt-2 text-2xl font-semibold tracking-tight">{value}</p>
      <p className="mt-1 text-xs">{sub}</p>
    </div>
  )
}

export function EnvironmentDetailsDashboard({ environments, children }: EnvironmentDetailsDashboardProps) {
  const dashboard = useMemo(() => getEnvironmentDashboard(environments), [environments])

  return (
    <section aria-label="Environment Details dashboard" className="portal-surface rounded-2xl border border-[var(--portal-standard-border)] p-3 sm:p-5">
      <h2 className="sr-only">Environment Details</h2>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard tone="blue" label="Total Environments" value={dashboard.totalCount}
          sub="Across all loaded environment types" icon={CloudIcon} />
        <StatCard tone="green" label="Production" value={dashboard.productionCount}
          sub="Live workloads" icon={CheckBadgeIcon} />
        <StatCard tone="orange" label="Sandbox" value={dashboard.sandboxCount}
          sub="Development and test environments" icon={BeakerIcon} />
        <StatCard tone="cyan" label="Storage used"
          value={dashboard.storageReportingCount ? formatBytes(dashboard.totalStorageMB) : 'Not available'}
          sub={`Reported database + log + file (${dashboard.storageReportingCount}/${dashboard.totalCount} environments)`}
          icon={CircleStackIcon} />
      </div>

      <section aria-label="Environment inventory" className="portal-card mt-6 min-w-0 rounded-xl border p-3 sm:p-4">
        <h3 className="mb-3 text-sm font-semibold text-[var(--portal-standard-text)]">Environments</h3>
        {children}
      </section>
    </section>
  )
}
