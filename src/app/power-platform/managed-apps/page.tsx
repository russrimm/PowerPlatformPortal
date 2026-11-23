import type { Metadata } from 'next'
import ManagedAppsClient from './ManagedAppsClient'

export const metadata: Metadata = { title: 'Managed App Builder' }

export default function ManagedAppsPage() {
  return <ManagedAppsClient />
}
