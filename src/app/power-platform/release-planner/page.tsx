import { CalendarDaysIcon } from '@heroicons/react/24/outline'

import PageHeader from '@/app/components/PageHeader'
import ReleasePlanner from '../components/ReleasePlanner'
import RecentGAReleases from '../components/RecentGAReleases'

export default function PowerPlatformReleasePlannerPage() {
  return (
    <div className="p-4 min-w-0">
      <PageHeader
        eyebrow="Power Platform"
        title="Power Platform and Copilot Studio release plans"
        description="Upcoming and recently released features for Power Platform and Copilot Studio."
        icon={<CalendarDaysIcon />}
        accent="blue"
      />
      <RecentGAReleases />
      <ReleasePlanner />
    </div>
  )
}
