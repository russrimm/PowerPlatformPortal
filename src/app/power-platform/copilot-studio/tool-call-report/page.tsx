import { Suspense } from 'react'
import ToolCallReportClient from './ToolCallReportClient'
import { CardSkeleton } from '@/app/components/Skeleton'

export const metadata = {
  title: 'Tool & Connector Call Report | Portal 360°',
  description:
    'Runtime report of which connectors and tools each Copilot Studio agent invoked, and when, from environment-level agent telemetry.',
}

export default function ToolCallReportPage() {
  return (
    <div className="min-h-screen portal-surface">
      <div className="mx-auto max-w-7xl p-4 sm:p-6">
        <Suspense fallback={<CardSkeleton />}>
          <ToolCallReportClient />
        </Suspense>
      </div>
    </div>
  )
}
