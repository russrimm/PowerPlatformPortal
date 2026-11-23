'use client'

import type { Ref } from 'react'

interface AssistantLauncherProps {
  onOpen: () => void
  loading?: boolean
  ref?: Ref<HTMLButtonElement>
}

export default function AssistantLauncher({ onOpen, loading = false, ref }: AssistantLauncherProps) {
  return (
    <button
      ref={ref}
      type="button"
      onClick={onOpen}
      disabled={loading}
      aria-busy={loading}
      className="portal-btn portal-btn-primary fixed! bottom-24 right-4 sm:bottom-6 sm:right-6 z-50 h-12 w-12 rounded-full! shadow-lg hover:shadow-xl transition-all duration-200 motion-reduce:transition-none flex items-center justify-center group"
      aria-label="Open Power Platform Assistant"
      title="Power Platform Assistant"
    >
      <svg
        className="w-6 h-6 motion-safe:group-hover:scale-110 transition-transform motion-reduce:transition-none"
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M13 10V3L4 14h7v7l9-11h-7z"
        />
      </svg>
      <span aria-hidden="true" className="absolute top-0 right-0 h-3 w-3 rounded-full bg-[var(--portal-btn-primary-border)] border-2 border-[var(--portal-btn-primary-text)] motion-safe:animate-pulse" />
    </button>
  )
}
