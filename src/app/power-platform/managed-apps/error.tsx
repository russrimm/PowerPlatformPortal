'use client'

import SectionError from '@/app/components/SectionError'

export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <SectionError error={error} reset={reset} section="Managed App Builder" />
}
