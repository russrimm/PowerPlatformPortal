'use client'

import SectionError from '@/app/components/SectionError'

export default function ErrorBoundary({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <SectionError error={error} reset={reset} section="Power Platform Readiness"
    homeHref="/power-platform/environments" homeLabel="Back to environments" />
}
