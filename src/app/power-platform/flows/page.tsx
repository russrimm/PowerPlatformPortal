'use client'

import { Suspense } from 'react'
import PageErrorBoundary from '../../components/PageErrorBoundary'
import PowerAutomateFlowsContent from './components/PowerAutomateFlowsContent'
import FlowAuthState from './components/FlowAuthState'

export default function PowerAutomateFlowsPage() {
  return (
    <PageErrorBoundary pageName="Power Automate Flows">
      <Suspense fallback={<FlowAuthState message="Loading flows..." />}>
        <PowerAutomateFlowsContent />
      </Suspense>
    </PageErrorBoundary>
  )
}
