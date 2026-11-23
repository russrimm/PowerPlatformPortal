import type { Metadata } from 'next'

import AlertsClient from './AlertsClient'

export const metadata: Metadata = {
  title: 'Alerts | Portal 360°',
  description:
    'Send a notification to Teams or a webhook when drift, failed admin actions, or pending reviews need attention.',
}

export default function AlertsPage() {
  return <AlertsClient />
}
