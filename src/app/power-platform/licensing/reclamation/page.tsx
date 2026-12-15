import { Suspense } from 'react'

import ReclamationClient from './ReclamationClient'

export const metadata = {
  title: 'Power Platform license reclamation | Portal 360°',
  description: 'Premium Power Apps and Power Automate license holders with no recent use, with the evidence and its limits.',
}

export default function PowerPlatformLicenseReclamationPage() {
  return (
    <Suspense fallback={<p role="status" className="p-6">Loading license reclamation…</p>}>
      <ReclamationClient />
    </Suspense>
  )
}
