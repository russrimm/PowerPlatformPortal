import { redirect } from 'next/navigation'

export const metadata = {
  title: 'Copilot Studio Monitoring | Portal 360°',
  description: 'Redirects to the unified Copilot Studio Dashboard monitoring report page',
}

export default function CopilotStudioMonitoringPage() {
  redirect('/power-platform/copilot-studio/dashboard')
}
