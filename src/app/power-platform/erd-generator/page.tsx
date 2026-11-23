import { redirect } from 'next/navigation'
import { verifySession } from '@/lib/dal/session'
import { getPowerPlatformEnvironments } from '@/lib/dal/power-platform-environments'
import ERDGeneratorClient from './ERDGeneratorClient'

type InitialEnvironment = { id: string; displayName: string; instanceUrl: string }

export default async function ERDGeneratorPage() {
  const session = await verifySession()
  if (!session) redirect('/')

  const rawEnvs = await getPowerPlatformEnvironments()
  const initialEnvironments: InitialEnvironment[] = (rawEnvs ?? [])
    .map((env) => {
      const e = env as {
        id?: string
        name?: string
        properties?: {
          linkedEnvironmentMetadata?: {
            friendlyName?: string
            instanceUrl?: string
          }
        }
      }
      const displayName = e?.properties?.linkedEnvironmentMetadata?.friendlyName || e?.name || 'Unnamed'
      const instanceUrl = e?.properties?.linkedEnvironmentMetadata?.instanceUrl
      if (!e?.id || !instanceUrl) return null
      return { id: e.id, displayName, instanceUrl }
    })
    .filter((item): item is InitialEnvironment => item !== null)

  return <ERDGeneratorClient initialEnvironments={initialEnvironments} />
}
