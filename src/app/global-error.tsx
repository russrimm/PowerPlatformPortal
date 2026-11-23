'use client'

import { useEffect } from 'react'
import { trackException } from '@/lib/appInsights'
import './globals.css'

/**
 * Last-resort boundary for errors thrown by the root layout or its providers.
 *
 * Next.js replaces the entire document when this renders, so it must supply its
 * own `<html>`/`<body>` and cannot rely on anything from the root layout.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    trackException(error, { errorBoundary: 'GlobalError' })
  }, [error])

  return (
    <html lang="en">
      <body className="min-h-dvh bg-gray-50 text-gray-900 antialiased">
        <div className="flex min-h-dvh flex-col items-center justify-center gap-4 px-4 py-16 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-red-100">
            <svg
              className="h-8 w-8 text-red-600"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.732-.833-2.5 0L4.268 18.5c-.77.833.192 2.5 1.732 2.5z"
              />
            </svg>
          </div>
          <div role="alert" className="flex flex-col items-center gap-2">
            <h1 className="text-2xl font-semibold">Portal 360° failed to start</h1>
            <p className="max-w-md text-gray-600">
              A critical error stopped the application from rendering. Try again, and contact your
              administrator if the problem continues.
            </p>
            {error.digest && (
              <p className="text-xs text-gray-500">Reference: {error.digest}</p>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={reset}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            >
              Try again
            </button>
            {/* A hard navigation is intentional here: the React tree that would
                power client-side routing is the thing that just failed. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a
              href="/"
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            >
              Go to dashboard
            </a>
          </div>
        </div>
      </body>
    </html>
  )
}
