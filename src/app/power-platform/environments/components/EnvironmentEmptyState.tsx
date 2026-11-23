import React from 'react'

export function EnvironmentEmptyState() {
  return (
    <div className="portal-card rounded-2xl border border-white/10 text-center py-12 text-(--portal-standard-muted)">
      <p className="text-lg font-medium text-(--portal-standard-text)">No environments found</p>
      <p className="text-sm mt-1">Unable to fetch environment data or no environments are available.</p>
    </div>
  )
}
