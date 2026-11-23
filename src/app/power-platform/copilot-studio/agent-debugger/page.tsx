import { Suspense } from 'react'
import { CardSkeleton } from '@/app/components/Skeleton'
import AgentDebuggerClient from './AgentDebuggerClient'

export const metadata = {
  title: 'Agent Debugger | Portal 360°',
  description:
    'Step-by-step breakdown of a Copilot Studio conversation: timed plan steps, arguments, observations, errors, and recommendations.',
}

export default function AgentDebuggerPage() {
  return (
    <div className="min-h-screen portal-surface">
      <div className="mx-auto max-w-7xl p-4 sm:p-6">
        <Suspense fallback={<CardSkeleton />}>
          <AgentDebuggerClient />
        </Suspense>
      </div>
    </div>
  )
}
