import type { Metadata } from 'next'

import DlpImpactClient from './DlpImpactClient'

export const metadata: Metadata = {
  title: 'DLP Impact Analysis | Portal 360°',
  description:
    'See which apps and flows a Power Platform data policy would break, before you enforce it.',
}

export default function DlpImpactPage() {
  return <DlpImpactClient />
}
