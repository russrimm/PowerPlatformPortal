import type { Metadata } from 'next'

import TenantDriftClient from './TenantDriftClient'

export const metadata: Metadata = {
  title: 'Tenant Drift Report | Portal 360°',
  description:
    'Track Power Platform tenant drift across allocations, agent limits, billing plans, capacity, environments, harness adoption, and Azure spend.',
}

export default function TenantDriftPage() {
  return <TenantDriftClient />
}
