import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { verifySession } from '@/lib/dal/session'
import { getPowerPlatformEnvironments } from '@/lib/dal/power-platform-environments'
import DataverseAnalyticsClient from './DataverseAnalyticsClient'

type EnvironmentOption = { id: string; name: string; displayName: string; instanceUrl: string }

function toDataverseApiUrl(instanceUrl: string): string {
  const cleaned = instanceUrl.replace(/\/+$/, '')
  if (/\.api\.crm\d*\.dynamics\.com/i.test(cleaned)) return cleaned
  return cleaned.replace(/\.crm(\d*)\.dynamics\.com/i, '.api.crm$1.dynamics.com')
}

export default async function PowerPlatformDataverseAnalyticsPage() {
  const session = await verifySession()
  if (!session) redirect('/')

  const rawEnvs = await getPowerPlatformEnvironments()

  const initialEnvironments: EnvironmentOption[] = (rawEnvs ?? [])
    .map((env) => {
      const e = env as {
        id?: string
        name?: string
        properties?: {
          displayName?: string
          linkedEnvironmentMetadata?: { instanceUrl?: string }
        }
      }
      const displayName = e?.properties?.displayName || e?.name || 'Unnamed environment'
      const instanceUrl = e?.properties?.linkedEnvironmentMetadata?.instanceUrl
      if (!e?.id || !e?.name || !instanceUrl) return null
      return { id: e.id, name: e.name, displayName, instanceUrl: toDataverseApiUrl(instanceUrl) }
    })
    .filter((item): item is EnvironmentOption => item !== null)

  return (
    <Suspense
      fallback={
        <div className="min-h-screen portal-surface p-4 md:p-6 flex items-center justify-center">
          <div className="animate-pulse text-(--portal-standard-muted)">Loading analytics…</div>
        </div>
      }
    >
      <DataverseAnalyticsClient initialEnvironments={initialEnvironments} />
    </Suspense>
  )
}
