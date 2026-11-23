import { Suspense } from 'react'
import AgentReviewClient from './AgentReviewClient'
import { CardSkeleton } from '@/app/components/Skeleton'

export const metadata = {
  title: 'Agent Review | Portal 360°',
  description:
    'Review an exported Copilot Studio solution against the design anti-patterns used by the Copilot Agent Kit Agent Review Tool',
}

export default function AgentReviewPage() {
  return (
    <div className="min-h-screen portal-surface">
      <div className="max-w-7xl mx-auto p-4 sm:p-6">
        <Suspense fallback={<CardSkeleton />}>
          <AgentReviewClient />
        </Suspense>
      </div>
    </div>
  )
}
