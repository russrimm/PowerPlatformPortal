import type { Metadata } from 'next'

import { getRequestedTenantId } from '@/lib/dal/tenant-context'
import MigrationReadinessClient from './MigrationReadinessClient'

export const metadata: Metadata = {
  title: 'Flow migration readiness | Portal 360°',
  description:
    'Read-only preflight that shows which cloud flows could move to another environment and what would still need a person.',
}

export default async function FlowMigrationReadinessPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const query = await searchParams
  const tenant = await getRequestedTenantId()
  const value = (name: string) => (typeof query[name] === 'string' ? query[name] : '')
  return (
    <MigrationReadinessClient
      key={`${tenant}|${value('sourceEnvironmentId')}|${value('targetEnvironmentId')}`}
      requestedTenantId={tenant ?? undefined}
      initialSourceId={value('sourceEnvironmentId')}
      initialTargetId={value('targetEnvironmentId')}
    />
  )
}
