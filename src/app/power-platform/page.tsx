import { redirect } from 'next/navigation'

// The home page lives at "/" so there is one home. Old bookmarks and links to /power-platform land there.
export default function PowerPlatformPage() {
  redirect('/')
}
