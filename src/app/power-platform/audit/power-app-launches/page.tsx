import { ClipboardDocumentListIcon } from '@heroicons/react/24/outline'

import PageHeader from '@/app/components/PageHeader'
import PowerAppLaunchesClient from './PowerAppLaunchesClient'

export default function PowerAppLaunchesPage() {
  return (
    <div className="p-4 min-w-0 flex-1 min-h-0 flex flex-col">
      <PageHeader
        eyebrow="Power Platform"
        title="Power Platform audit activity"
        description="Activity counts, launch insights, and security-focused details over the last 30 days."
        icon={<ClipboardDocumentListIcon />}
        accent="slate"
      />
      <PowerAppLaunchesClient />
    </div>
  )
}
