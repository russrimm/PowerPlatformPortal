import { Suspense } from 'react'

import CreditGovernanceClient from './CreditGovernanceClient'

export const metadata = {
  title: 'Copilot Credit Governance | Portal 360°',
  description: 'Configure environment allocations and Copilot Studio agent credit limits.',
}

export default function CreditGovernancePage() {
  return <Suspense fallback={<p role="status">Loading credit governance…</p>}><CreditGovernanceClient /></Suspense>
}
