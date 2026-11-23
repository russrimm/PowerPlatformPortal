import React from 'react'

interface EnvironmentTabsProps {
  activeTab: 'summary' | 'details' | 'groups'
  onSelectSummary: () => void
  onSelectDetails: () => void
  onSelectGroups: () => void
}

export function EnvironmentTabs({
  activeTab,
  onSelectSummary,
  onSelectDetails,
  onSelectGroups
}: EnvironmentTabsProps) {
  const tabClass = (active: boolean) =>
    `relative px-5 py-2 text-sm font-semibold transition-all ${
      active
        ? 'text-portal-accent-purple-fg'
        : 'text-(--portal-standard-muted) hover:text-(--portal-standard-text)'
    }`

  return (
    <div className={activeTab === 'summary' ? 'mb-1' : 'mb-3'}>
      <nav className="flex flex-wrap gap-2 border-b border-(--portal-standard-border)/70" aria-label="Tabs">
        <button
          type="button"
          onClick={onSelectSummary}
          className={tabClass(activeTab === 'summary')}
        >
          Environment Overview
          {activeTab === 'summary' && (
            <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-gradient-to-r from-portal-accent-purple-solid to-portal-accent-purple-solid-hover forced-colors:bg-none forced-colors:bg-[Highlight] rounded-t-full"></span>
          )}
        </button>
        <button
          type="button"
          onClick={onSelectDetails}
          className={tabClass(activeTab === 'details')}
        >
          Environment Details
          {activeTab === 'details' && (
            <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-gradient-to-r from-portal-accent-purple-solid to-portal-accent-purple-solid-hover forced-colors:bg-none forced-colors:bg-[Highlight] rounded-t-full"></span>
          )}
        </button>
        <button
          type="button"
          onClick={onSelectGroups}
          className={tabClass(activeTab === 'groups')}
        >
          Environment Groups
          {activeTab === 'groups' && (
            <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-gradient-to-r from-portal-accent-purple-solid to-portal-accent-purple-solid-hover forced-colors:bg-none forced-colors:bg-[Highlight] rounded-t-full"></span>
          )}
        </button>
      </nav>
    </div>
  )
}
