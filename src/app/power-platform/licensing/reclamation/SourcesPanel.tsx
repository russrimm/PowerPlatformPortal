'use client'

import { CheckCircleIcon, ExclamationTriangleIcon, InformationCircleIcon } from '@heroicons/react/24/outline'
import type { ComponentType, SVGProps } from 'react'

import {
  POWER_PLATFORM_ADMIN_CENTER_URL,
  POWER_AUTOMATE_LICENSE_REPORT_DOC_URL,
  POWER_APPS_LICENSE_REPORT_DOC_URL,
  describeSources,
  type SourceTone,
} from '@/lib/power-platform/license-reclamation/present'
import type { ReclamationReport } from '@/lib/power-platform/license-reclamation/types'

const TONE_ICON: Record<SourceTone, ComponentType<SVGProps<SVGSVGElement>>> = {
  ok: CheckCircleIcon,
  warning: ExclamationTriangleIcon,
  info: InformationCircleIcon,
}

/**
 * What each figure rests on, with its own status and date, so a missing or short source is stated
 * next to the numbers it limits. Text always carries the status; the icon is decoration.
 */
export default function SourcesPanel({ report }: { report: ReclamationReport }) {
  const notes = describeSources(report)
  return (
    <section aria-labelledby="reclamation-sources-heading" className="portal-card space-y-3 p-4">
      <h2 id="reclamation-sources-heading" className="text-base font-semibold">Data sources and limits</h2>
      <ul className="grid gap-3 lg:grid-cols-2">
        {notes.map((note) => {
          const Icon = TONE_ICON[note.tone]
          return (
            <li key={note.id} className="flex gap-3 rounded-lg border border-[color:var(--portal-standard-border)] p-3 text-sm">
              <Icon className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-medium">
                  {note.label}: <span data-source-status={note.id}>{note.statusText}</span>
                </p>
                <p className="mt-1 text-[color:var(--portal-standard-muted)] [overflow-wrap:anywhere]">{note.detail}</p>
              </div>
            </li>
          )
        })}
      </ul>
      <p className="text-sm text-[color:var(--portal-standard-muted)]">
        For per-user Power Apps and Power Automate use that this report cannot see, open the{' '}
        <a href={POWER_PLATFORM_ADMIN_CENTER_URL} target="_blank" rel="noopener noreferrer" className="underline">
          Power Platform admin center<span className="sr-only"> (opens in a new tab)</span>
        </a>{' '}
        and go to Licensing, then Power Apps or Power Automate. Microsoft describes the{' '}
        <a href={POWER_APPS_LICENSE_REPORT_DOC_URL} target="_blank" rel="noopener noreferrer" className="underline">
          Power Apps<span className="sr-only"> (opens in a new tab)</span>
        </a>{' '}
        and{' '}
        <a href={POWER_AUTOMATE_LICENSE_REPORT_DOC_URL} target="_blank" rel="noopener noreferrer" className="underline">
          Power Automate<span className="sr-only"> (opens in a new tab)</span>
        </a>{' '}
        license reports, which are in preview.
      </p>
    </section>
  )
}
