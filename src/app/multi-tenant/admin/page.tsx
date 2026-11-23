import AdminClient from './AdminClient'
import { redirect } from 'next/navigation'
import { verifySession } from '@/lib/dal/session'
import { hasPermissionForSession } from '@/lib/rbac'

export const dynamic = 'force-dynamic'

export default async function AdminPage() {
  const session = await verifySession()
  if (!session) redirect('/')
  if (!hasPermissionForSession(session, 'rbac.manage')) {
    return <p role="alert" className="p-6">A portal administrator must manage tenant registrations and roles.</p>
  }
  return (
    <div className="min-h-screen p-4 md:p-8 portal-surface">
      <AdminClient />
    </div>
  )
}
