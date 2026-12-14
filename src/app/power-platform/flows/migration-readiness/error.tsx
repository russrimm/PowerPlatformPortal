'use client'

import SectionError from '@/app/components/SectionError'

export default function ErrorBoundary({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <SectionError
      error={error}
      reset={reset}
      section="Flow migration readiness"
      homeHref="/power-platform/flows"
      homeLabel="Back to flows"
    />
  )
}
