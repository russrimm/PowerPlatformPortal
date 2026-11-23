import CopilotStudioMonitoringDashboard from '../monitoring/CopilotStudioMonitoringDashboard'

export const metadata = {
  title: 'Copilot Studio Dashboard | Portal 360°',
  description: 'Copilot Studio dashboard with inventory and governance reports for environments, publish status, solution management, authentication modes, and connector usage',
}

export default function CopilotStudioDashboardPage() {
  return (
    <div className="portal-surface py-2">
      <CopilotStudioMonitoringDashboard />
    </div>
  )
}
