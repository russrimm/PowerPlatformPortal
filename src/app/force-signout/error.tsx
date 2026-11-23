'use client'

import SectionError from '../components/SectionError'

export default function ForceSignoutError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return <SectionError error={error} reset={reset} section="Sign Out" />
}
