import { Suspense } from 'react'

import { CardSkeleton } from '@/app/components/Skeleton'

import EnvironmentTelemetryClient from './EnvironmentTelemetryClient'

export const metadata = {
  title: 'Environment telemetry | Portal 360°',
  description:
    'Errors and metrics from the Application Insights resource each Power Platform environment reports to, read with your own access.',
}

export default function EnvironmentTelemetryPage() {
  return (
    <div className="min-h-screen portal-surface">
      <div className="mx-auto max-w-7xl p-4 sm:p-6">
        <Suspense fallback={<CardSkeleton />}>
          <EnvironmentTelemetryClient />
        </Suspense>
      </div>
    </div>
  )
}
