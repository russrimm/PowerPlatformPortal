import type { Metadata } from 'next'

import AdminActivityClient from './AdminActivityClient'

export const metadata: Metadata = {
  title: 'Admin activity | Portal 360°',
  description:
    'Review who changed what in the portal, investigate what changed before an incident, and declare change freeze windows.',
}

export default function AdminActivityPage() {
  return <AdminActivityClient />
}
