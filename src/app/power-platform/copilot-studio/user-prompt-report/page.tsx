import UserPromptReportClient from './UserPromptReportClient'

export const metadata = {
  title: 'User Prompt Report | Portal 360°',
  description:
    'Prompts sent to each Copilot Studio agent by each Entra user, per day, derived from the Dataverse conversationtranscript table',
}

export default function UserPromptReportPage() {
  return (
    <div className="min-h-screen portal-surface">
      <div className="max-w-7xl mx-auto p-4 sm:p-6">
        <UserPromptReportClient />
      </div>
    </div>
  )
}
