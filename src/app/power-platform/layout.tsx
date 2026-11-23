import { redirect } from 'next/navigation'
import { verifySession } from '@/lib/dal/session'

export default async function PowerPlatformLayout({ children }: { children: React.ReactNode }) {
  const session = await verifySession()
  if (!session) redirect('/')
  return children
}
