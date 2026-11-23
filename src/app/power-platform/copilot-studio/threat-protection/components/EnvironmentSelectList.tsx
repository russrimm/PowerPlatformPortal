'use client'

import { useMemo, useState } from 'react'

import type { EnvironmentOption, ThreatDetectionStatus } from '../types'

interface EnvironmentSelectListProps {
  environments: EnvironmentOption[]
  selectedIds: Set<string>
  statuses: Record<string, ThreatDetectionStatus>
  loading: boolean
  maxSelectable: number
  onToggle: (environmentId: string, checked: boolean) => void
  onSelectAll: (environmentIds: string[]) => void
  onClear: () => void
}

function statusLabel(status: ThreatDetectionStatus | undefined): string | null {
  if (!status) return null
  if (status.state === 'error') return 'Status unavailable'
  return status.enabled ? 'Protected' : 'Not protected'
}

function statusClass(status: ThreatDetectionStatus | undefined): string {
  if (!status) return 'portal-badge portal-badge-neutral'
  if (status.state === 'error') return 'portal-badge portal-badge-danger'
  return status.enabled ? 'portal-badge portal-badge-success' : 'portal-badge portal-badge-neutral'
}

/**
 * Multi-select environment picker for the bulk threat protection form. Shows the
 * last known protection state next to each environment so an admin can tell what
 * a bulk apply will actually change.
 */
export default function EnvironmentSelectList({
  environments,
  selectedIds,
  statuses,
  loading,
  maxSelectable,
  onToggle,
  onSelectAll,
  onClear,
}: EnvironmentSelectListProps) {
  const [filter, setFilter] = useState('')

  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    if (!needle) return environments
    return environments.filter(
      (environment) =>
        environment.label.toLowerCase().includes(needle) ||
        environment.id.toLowerCase().includes(needle)
    )
  }, [environments, filter])

  const selectedCount = selectedIds.size
  const overLimit = selectedCount > maxSelectable

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="text-sm" htmlFor="threat-protection-environment-filter">
          Filter environments
          <input
            id="threat-protection-environment-filter"
            type="search"
            className="portal-input mt-1 w-72 max-w-full rounded-md p-2"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Name or environment ID"
            disabled={loading}
          />
        </label>
        <div className="flex gap-2">
          <button
            type="button"
            className="portal-btn portal-btn-secondary portal-btn-sm"
            onClick={() => onSelectAll(visible.slice(0, maxSelectable).map((option) => option.id))}
            disabled={loading || visible.length === 0}
          >
            Select first {maxSelectable}
          </button>
          <button
            type="button"
            className="portal-btn portal-btn-secondary portal-btn-sm"
            onClick={onClear}
            disabled={loading || selectedCount === 0}
          >
            Clear
          </button>
        </div>
      </div>

      <p className="mt-3 text-sm" aria-live="polite">
        {selectedCount} environment{selectedCount === 1 ? '' : 's'} selected
        {overLimit && <span> — reduce your selection to {maxSelectable} or fewer</span>}
      </p>

      <fieldset className="mt-3 max-h-80 overflow-y-auto rounded-md" disabled={loading}>
        <legend className="sr-only">Environments to update</legend>
        {visible.length === 0 ? (
          <p className="text-sm italic">
            {loading
              ? 'Loading environments…'
              : environments.length === 0
                ? 'No environments were returned for your account.'
                : 'No environments match that filter.'}
          </p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {visible.map((environment) => {
              const status = statuses[environment.id]
              const label = statusLabel(status)
              return (
                <label
                  key={environment.id}
                  className="portal-choice-row flex items-start gap-3 rounded-md p-3 text-sm"
                >
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={selectedIds.has(environment.id)}
                    onChange={(event) => onToggle(environment.id, event.target.checked)}
                  />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{environment.label}</span>
                    <span className="block truncate text-xs opacity-70">{environment.id}</span>
                    {label && (
                      <span className={`${statusClass(status)} mt-1 inline-block`}>{label}</span>
                    )}
                  </span>
                </label>
              )
            })}
          </div>
        )}
      </fieldset>
    </div>
  )
}
