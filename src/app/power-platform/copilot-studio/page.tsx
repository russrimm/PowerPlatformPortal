import { Suspense } from 'react'
import CopilotStudioDashboard from './CopilotStudioDashboard'

export const metadata = {
  title: 'Copilot Studio Agents | Portal 360°',
  description: 'Monitor all Copilot Studio agents across Power Platform environments',
}

export default function CopilotStudioPage() {
  return (
    <div className="min-h-screen portal-surface">
      <div className="max-w-7xl mx-auto p-4 sm:p-6">
        <Suspense>
          <CopilotStudioDashboard />
        </Suspense>
      </div>
    </div>
  )
}
