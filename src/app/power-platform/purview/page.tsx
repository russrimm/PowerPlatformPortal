import { Suspense } from 'react'

import { CardSkeleton } from '@/app/components/Skeleton'

import PurviewClient from './PurviewClient'

export const metadata = {
  title: 'Microsoft Purview | Portal 360°',
  description:
    'Data Map, scans, glossary, lineage, and Unified Catalog from the Microsoft Purview data governance APIs, read with your own access.',
}

export default function PurviewPage() {
  return (
    <div className="min-h-screen portal-surface">
      <div className="mx-auto max-w-7xl p-4 sm:p-6">
        <Suspense fallback={<CardSkeleton />}>
          <PurviewClient />
        </Suspense>
      </div>
    </div>
  )
}
