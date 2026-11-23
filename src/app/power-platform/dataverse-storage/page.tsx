import { redirect } from 'next/navigation'
import { verifySession } from '@/lib/dal/session'
import { getPowerPlatformEnvironments } from '@/lib/dal/power-platform-environments'
import DataverseStorageClient from './DataverseStorageClient'

export const dynamic = 'force-dynamic'

export default async function DataverseStoragePage() {
  const session = await verifySession()
  if (!session) redirect('/')

  const initialEnvironments = await getPowerPlatformEnvironments()

  return <DataverseStorageClient initialEnvironments={initialEnvironments ?? null} />
}
