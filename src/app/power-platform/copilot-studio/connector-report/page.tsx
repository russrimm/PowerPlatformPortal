import { Suspense } from 'react'
import AgentConnectorReportClient from './AgentConnectorReportClient'
import { CardSkeleton } from '@/app/components/Skeleton'

export const metadata = {
  title: 'Agent Connector Report | Portal 360°',
  description: 'Flattened report of Copilot Studio agent to connector relationships via Dataverse',
}

export default function AgentConnectorReportPage() {
  return (
    <div className="min-h-screen portal-surface">
      <div className="max-w-7xl mx-auto p-4 sm:p-6">
        <Suspense fallback={<CardSkeleton />}>
          <AgentConnectorReportClient />
        </Suspense>
      </div>
    </div>
  )
}
