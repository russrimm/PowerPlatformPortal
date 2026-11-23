import { redirect } from 'next/navigation'

// Environment Groups moved from its own left-nav page to a tab on the
// Power Platform Environments page. Keep this route so old links/bookmarks
// still land somewhere useful.
export default function PowerPlatformEnvironmentGroupsRedirect() {
  redirect('/power-platform/environments?tab=groups')
}
