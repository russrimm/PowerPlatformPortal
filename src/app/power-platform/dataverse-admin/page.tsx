import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import { verifySession } from '@/lib/dal/session'
import { getPowerPlatformEnvironments } from '@/lib/dal/power-platform-environments'
import DataverseAdminClient from './DataverseAdminClient'

type EnvironmentOption = {
  id: string
  name: string
  displayName: string
  instanceUrl: string
}

function toDataverseApiUrl(instanceUrl: string): string {
  const cleaned = instanceUrl.replace(/\/+$/, '')
  if (/\.api\.crm\d*\.dynamics\.com/i.test(cleaned)) return cleaned
  return cleaned.replace(/\.crm(\d*)\.dynamics\.com/i, '.api.crm$1.dynamics.com')
}

export default async function DataverseAdminPage() {
  const session = await verifySession()
  if (!session) redirect('/')

  const rawEnvironments = await getPowerPlatformEnvironments()
  const initialEnvironments: EnvironmentOption[] = (rawEnvironments ?? [])
    .map((env) => {
      const item = env as {
        id?: string
        name?: string
        properties?: {
          displayName?: string
          linkedEnvironmentMetadata?: { instanceApiUrl?: string; instanceUrl?: string }
        }
      }
      const instanceUrl = item.properties?.linkedEnvironmentMetadata?.instanceApiUrl || item.properties?.linkedEnvironmentMetadata?.instanceUrl
      if (!item.id || !item.name || !instanceUrl) return null
      return {
        id: item.id,
        name: item.name,
        displayName: item.properties?.displayName || item.name,
        instanceUrl: toDataverseApiUrl(instanceUrl),
      }
    })
    .filter((item): item is EnvironmentOption => item !== null)

  return (
    <Suspense fallback={<div className="p-6 text-(--portal-standard-muted)">Loading Dataverse administration…</div>}>
      <DataverseAdminClient initialEnvironments={initialEnvironments} />
    </Suspense>
  )
}