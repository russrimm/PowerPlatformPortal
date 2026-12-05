import { redirect } from 'next/navigation'

import { verifySession } from '@/lib/dal/session'
import { hasPermissionForSession } from '@/lib/rbac'
import SetupVerificationClient from './SetupVerificationClient'

export const dynamic = 'force-dynamic'

export default async function SetupVerificationPage() {
  const session = await verifySession()
  if (!session) redirect('/')
  if (!hasPermissionForSession(session, 'rbac.manage')) {
    return <p role="alert" className="p-6">A portal administrator must run Setup verification.</p>
  }
  return (
    <div className="min-h-screen p-4 md:p-8 portal-surface">
      <SetupVerificationClient />
    </div>
  )
}
