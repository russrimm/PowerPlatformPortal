'use client'

import { ChevronDownIcon } from '@heroicons/react/24/outline'
import React, { useLayoutEffect, useRef, useState } from 'react'
import type { EnvironmentRecord } from '../types'
import { getEnvironmentAccent, getEnvironmentStorageMB, getEnvironmentType } from '../utils/environmentDashboard'
import { formatBytes } from '../utils/formatters'

interface EnvironmentDashboardCardProps {
  environment: EnvironmentRecord
  maxStorageMB: number
  isExpanded: boolean
  detailsId: string
  onToggle: () => Promise<void>
}

export function EnvironmentDashboardCard({ environment, maxStorageMB, isExpanded, detailsId, onToggle }: EnvironmentDashboardCardProps) {
  const [pending, setPending] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)
  const name = environment.properties.displayName || environment.displayName || environment.name
  const type = getEnvironmentType(environment)
  const accent = getEnvironmentAccent(type)
  const storage = getEnvironmentStorageMB(environment)
  const region = environment.properties.azureRegion || environment.properties.location || environment.properties.geo || 'Unknown region'

  useLayoutEffect(() => {
    // Expanded-first ordering can move the focused card's DOM node.
    if (restoreFocus.current && document.activeElement === document.body) {
      buttonRef.current?.focus({ preventScroll: true })
    }
    restoreFocus.current = false
  }, [isExpanded])

  return (
    <button
      ref={buttonRef}
      type="button"
      className="portal-choice-row w-full rounded-lg p-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--portal-standard-focus)] aria-disabled:cursor-wait"
      aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${name} environment details`}
      aria-describedby={`${detailsId}-metadata ${detailsId}-storage`}
      aria-expanded={isExpanded}
      aria-controls={detailsId}
      aria-busy={pending}
      aria-disabled={pending}
      onClick={async () => {
        if (pending) return
        restoreFocus.current = document.activeElement === buttonRef.current
        setPending(true)
        try {
          await onToggle()
        } finally {
          setPending(false)
        }
      }}
    >
      <span className="flex items-start gap-3">
        <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: accent }} aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="flex items-start justify-between gap-2">
            <span className="break-words text-sm font-medium text-[var(--portal-standard-text)] [overflow-wrap:anywhere]">{name}</span>
            <ChevronDownIcon className={`h-4 w-4 shrink-0 text-[var(--portal-standard-muted)] ${isExpanded ? 'rotate-180' : ''}`} aria-hidden="true" />
          </span>
          <span id={`${detailsId}-metadata`} className="mt-1 block break-words text-xs text-[var(--portal-standard-muted)]">
            {type === 'SubscriptionBasedTrial' ? 'Subscription Trial' : type} / {region}
          </span>
          <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-[var(--portal-standard-border)]" aria-hidden="true">
            <span className="block h-full" style={{ width: `${storage === null ? 0 : Math.min(storage / maxStorageMB * 100, 100)}%`, backgroundColor: accent }} />
          </span>
          <span id={`${detailsId}-storage`} className="mt-1 block text-xs text-[var(--portal-standard-muted)]">
            {pending ? 'Loading details...' : storage === null ? 'Storage not available' : `${formatBytes(storage)} used`}
          </span>
        </span>
      </span>
    </button>
  )
}
