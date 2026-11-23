import React from 'react'

interface EnvironmentCardsGridProps {
  viewMode?: 'card' | 'list'
  children: React.ReactNode
}

export function EnvironmentCardsGrid({ viewMode = 'card', children }: EnvironmentCardsGridProps) {
  if (viewMode === 'list') {
    // List view: single-column stack of compact rows
    return <div className="flex flex-col gap-2">{children}</div>
  }

  // Expanded cards span both columns without reordering keyboard navigation.
  return (
    <div className="grid gap-3 grid-cols-1 md:grid-cols-2">
      {children}
    </div>
  )
}
