import { Suspense } from 'react'
import { CardSkeleton } from '@/app/components/Skeleton'
import SolutionAnalysisClient from './SolutionAnalysisClient'

export const metadata = {
  title: 'Solution Analysis | Portal 360°',
  description:
    'Analyze an exported Power Platform solution for security, performance, and ALM readiness',
}

export default function SolutionAnalysisPage() {
  return (
    <div className="min-h-screen portal-surface">
      <div className="max-w-7xl mx-auto p-4 sm:p-6">
        <Suspense fallback={<CardSkeleton />}>
          <SolutionAnalysisClient />
        </Suspense>
      </div>
    </div>
  )
}
