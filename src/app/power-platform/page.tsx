import { redirect } from 'next/navigation'
import { verifySession } from '@/lib/dal/session'
import Overview from './Overview'

export default async function PowerPlatformPage() {
  const session = await verifySession()
  if (!session) redirect('/')
  return <Overview />
}
