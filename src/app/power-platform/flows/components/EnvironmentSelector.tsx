'use client'

import type { Environment } from '../types'

interface EnvironmentSelectorProps {
  environments: Environment[]
  selectedEnvironment: string
  loading: boolean
  errorMessage: string | null
  onChange: (environmentId: string) => void
}

export default function EnvironmentSelector({ environments, selectedEnvironment, loading, errorMessage, onChange }: EnvironmentSelectorProps) {
  return (
    <div className="mb-4 sm:mb-6">
      <h2 className="text-lg sm:text-xl font-semibold mb-2">Select Environment</h2>
      {loading ? (
        <div className="h-10 w-full max-w-xs bg-(--portal-standard-border)/50 animate-pulse rounded" />
      ) : errorMessage ? (
        <div className="mb-4 p-4 border border-(--portal-standard-danger-text) bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text) rounded">
          <div className="flex items-center"><span className="font-bold">Error</span></div>
          <div className="mt-2">{errorMessage}</div>
        </div>
      ) : (
        <select className="w-full sm:max-w-xs p-2 border border-(--portal-standard-border) rounded focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-(--portal-standard-info-text) bg-(--portal-standard-panel) text-(--portal-standard-text)" value={selectedEnvironment} onChange={event => onChange(event.target.value)} aria-label="Select Power Platform environment">
          <option value="" disabled>Select an environment</option>
          {environments.length > 0 ? environments.map(env => <option key={env.name} value={env.name.split('/').pop()}>{env.properties?.displayName || env.name}</option>) : <option value="none" disabled>No environments found</option>}
        </select>
      )}
    </div>
  )
}
