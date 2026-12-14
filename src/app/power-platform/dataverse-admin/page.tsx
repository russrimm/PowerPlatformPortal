import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { verifySession } from '@/lib/dal/session'
import { loadPowerPlatformEnvironments } from '@/lib/dal/power-platform-environments'
import { toDataverseEnvironmentOptions } from '@/lib/power-platform/dataverseEnvironmentOptions'
import DataverseAdminClient from './DataverseAdminClient'

export default async function DataverseAdminPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await verifySession()
  if (!session) redirect('/')

  const { refresh } = await searchParams
  const result = await loadPowerPlatformEnvironments(refresh === 'true')

  const loaded = result.ok ? toDataverseEnvironmentOptions(result.environments) : null

  return (
    <Suspense fallback={<div className="p-6 text-(--portal-standard-muted)">Loading Dataverse administration…</div>}>
      <DataverseAdminClient
        initialEnvironments={loaded?.options ?? []}
        loadFailure={result.ok ? null : result.reason}
        truncated={result.ok ? result.truncated : false}
        totalEnvironments={loaded?.total ?? 0}
      />
    </Suspense>
  )
}
