import { redirect } from 'next/navigation'
import { verifySession } from '@/lib/dal/session'
import { getPowerPlatformEnvironments } from '@/lib/dal/power-platform-environments'
import EnvironmentsClient from './EnvironmentsClient'
import type { EnvironmentRecord } from './types'

export default async function PowerPlatformEnvironmentsPage() {
  const session = await verifySession()
  if (!session) redirect('/')

  const initialEnvironments = await getPowerPlatformEnvironments() as EnvironmentRecord[] | null
  const initialUpdatedAt = initialEnvironments ? new Date().toISOString() : null

  return <EnvironmentsClient initialEnvironments={initialEnvironments} initialUpdatedAt={initialUpdatedAt} />
}
