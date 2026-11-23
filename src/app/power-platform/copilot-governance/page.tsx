import { Suspense } from 'react'
import CopilotGovernancePanel from './CopilotGovernancePanel'
import ExternalModelsPanel from './ExternalModelsPanel'

export const dynamic = 'force-dynamic'

export default function CopilotGovernancePage() {
  return (
    <div className="portal-surface p-4 sm:p-6 space-y-6">
      <Suspense fallback={<div className="text-(--portal-standard-muted)">Loading…</div>}>
        <CopilotGovernancePanel />
        <ExternalModelsPanel />
      </Suspense>
    </div>
  )
}
