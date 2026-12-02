import { Suspense } from 'react'

import { CardSkeleton } from '@/app/components/Skeleton'
import HumanReviewQueueClient from './HumanReviewQueueClient'

export const metadata = {
  title: 'Human Review Requests | Portal 360°',
  description: 'Central review queue for Copilot Studio connector-risk approvals and human-in-the-loop workflow responses.',
}

export default function HumanReviewQueuePage() {
  return (
    <div className="min-h-screen portal-surface">
      <div className="mx-auto max-w-7xl p-4 sm:p-6">
        <Suspense fallback={<CardSkeleton />}>
          <HumanReviewQueueClient />
        </Suspense>
      </div>
    </div>
  )
}