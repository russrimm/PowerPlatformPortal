import {
  CheckCircleIcon,
  ExclamationTriangleIcon,
  MinusCircleIcon,
  NoSymbolIcon,
  QuestionMarkCircleIcon,
  XCircleIcon,
} from '@heroicons/react/24/outline'
import type { ComponentType } from 'react'

import type {
  DestinationOrigin,
  EnvironmentTelemetryStatus,
  OverviewPayload,
  SourceConfidence,
} from '@/lib/power-platform/environment-telemetry/types'

export const dash = '—'

export function formatInt(value: number | null | undefined): string {
  return value === null || value === undefined ? dash : Math.round(value).toLocaleString('en-US')
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined) return dash
  return `${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`
}

export function formatMs(value: number | null | undefined): string {
  if (value === null || value === undefined) return dash
  if (value < 1000) return `${Math.round(value).toLocaleString('en-US')} ms`
  return `${(value / 1000).toLocaleString('en-US', { maximumFractionDigits: 2 })} s`
}

/** A timestamp in the viewer's locale, or a dash when it is missing or unreadable. */
export function formatWhen(value: string | null | undefined): string {
  if (!value) return dash
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? dash : date.toLocaleString()
}

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

const TONE_CLASSES: Record<Tone, string> = {
  success: 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)',
  warning: 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
  danger: 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)',
  info: 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)',
  neutral: 'border border-(--portal-standard-border) bg-(--portal-standard-surface) text-(--portal-standard-muted)',
}

interface StatusMeta {
  label: string
  tone: Tone
  Icon: ComponentType<{ className?: string }>
  /** Lower sorts first, so problems lead the table. */
  rank: number
}

export function statusMeta(status: EnvironmentTelemetryStatus, basis: OverviewPayload['discovery']['basis']): StatusMeta {
  switch (status) {
    case 'healthy':
      return { label: 'Healthy', tone: 'success', Icon: CheckCircleIcon, rank: 5 }
    case 'degraded':
      return { label: 'Degraded', tone: 'warning', Icon: ExclamationTriangleIcon, rank: 0 }
    case 'no_data':
      return { label: 'No telemetry', tone: 'info', Icon: MinusCircleIcon, rank: 3 }
    case 'no_access':
      return { label: 'No access', tone: 'danger', Icon: NoSymbolIcon, rank: 1 }
    case 'unavailable':
      return { label: 'Unavailable', tone: 'danger', Icon: XCircleIcon, rank: 2 }
    case 'not_configured':
      // Observed discovery cannot prove an environment is not configured.
      return { label: basis === 'dataExport' ? 'Not configured' : 'Not detected', tone: 'neutral', Icon: QuestionMarkCircleIcon, rank: 4 }
  }
}

export function StatusBadge({ status, basis }: { status: EnvironmentTelemetryStatus; basis: OverviewPayload['discovery']['basis'] }) {
  const { label, tone, Icon } = statusMeta(status, basis)
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${TONE_CLASSES[tone]}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {label}
    </span>
  )
}

export const ORIGIN_LABEL: Record<DestinationOrigin, string> = {
  dataExport: 'Data export',
  observed: 'Observed',
  chosen: 'Chosen by you',
}

export const ORIGIN_HINT: Record<DestinationOrigin, string> = {
  dataExport: 'Configured in the Power Platform admin center Data export page (undocumented service).',
  observed: 'Inferred from telemetry found in a resource you can read; not proof of configuration.',
  chosen: 'Picked by you for this view only. Nothing is saved.',
}

export function OriginTag({ origin }: { origin: DestinationOrigin }) {
  return (
    <span
      title={ORIGIN_HINT[origin]}
      className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium ${TONE_CLASSES[origin === 'chosen' ? 'info' : 'neutral']}`}
    >
      {ORIGIN_LABEL[origin]}
    </span>
  )
}

/** Same wording as the tenant drift report, so a source's confidence reads the same on both pages. */
export const CONFIDENCE_COPY: Record<SourceConfidence, { label: string; hint: string }> = {
  documented: { label: 'Documented API', hint: 'Backed by a documented Microsoft REST API.' },
  preview: { label: 'Preview API', hint: 'Backed by a preview API. The contract may change without notice.' },
  undocumented: {
    label: 'Undocumented API',
    hint: 'Backed by an endpoint Microsoft does not document. It can change without notice, so treat results as directional.',
  },
}

export function ConfidenceTag({ confidence }: { confidence: SourceConfidence }) {
  const { label, hint } = CONFIDENCE_COPY[confidence]
  return (
    <span
      title={hint}
      className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium ${TONE_CLASSES[confidence === 'undocumented' ? 'warning' : 'neutral']}`}
    >
      {label}
    </span>
  )
}

/** Failed-share colour, so an error rate is never conveyed by hue alone (the number is always shown). */
export function rateClass(rate: number | null | undefined): string {
  if (rate === null || rate === undefined) return 'text-(--portal-standard-muted)'
  if (rate >= 5) return 'text-(--portal-standard-danger-text)'
  if (rate >= 1) return 'text-(--portal-standard-warning-text)'
  return 'text-(--portal-standard-success-text)'
}
