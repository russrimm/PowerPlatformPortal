import { Suspense } from 'react'
import Link from 'next/link'
import AgentBuilderWizard from './AgentBuilderWizard'

export const metadata = {
  title: 'Agent Builder | Copilot Studio | Portal 360°',
  description:
    'Create Microsoft Copilot Studio agent drafts with a guided web interface, then review, test, and publish them in Copilot Studio.',
}

export default function AgentBuilderPage() {
  return (
    <div className="min-h-screen portal-surface">
      <div className="max-w-5xl mx-auto p-4 sm:p-6">
        <div className="portal-card mb-5 rounded-xl border p-4 text-sm">
          This builder creates classic agent drafts. For the GitHub Copilot harness, use the{' '}
          <Link className="underline" href="/power-platform/copilot-studio/agent-request">modern agent request form</Link>.
        </div>
        <Suspense>
          <AgentBuilderWizard />
        </Suspense>
      </div>
    </div>
  )
}
