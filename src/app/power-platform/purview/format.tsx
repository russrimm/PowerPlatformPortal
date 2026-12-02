import {
  CheckCircleIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  MinusCircleIcon,
  NoSymbolIcon,
  QuestionMarkCircleIcon,
} from '@heroicons/react/24/outline'
import type { ComponentType, ReactNode } from 'react'

import type { SectionDefinition } from '@/lib/power-platform/purview/registry'
import type { CellValue, ColumnType, SectionStatus } from '@/lib/power-platform/purview/types'

export const dash = '—'

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

const TONE_CLASSES: Record<Tone, string> = {
  success: 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)',
  warning: 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
  danger: 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)',
  info: 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)',
  neutral: 'border border-(--portal-standard-border) bg-(--portal-standard-surface) text-(--portal-standard-muted)',
}

export type DisplayStatus = SectionStatus | 'loading'

interface StatusMeta {
  label: string
  tone: Tone
  Icon: ComponentType<{ className?: string }>
  /** Lower sorts first, so problems lead the table. */
  rank: number
}

export function statusMeta(status: DisplayStatus): StatusMeta {
  switch (status) {
    case 'available': return { label: 'Available', tone: 'success', Icon: CheckCircleIcon, rank: 5 }
    case 'empty': return { label: 'Available, none found', tone: 'info', Icon: MinusCircleIcon, rank: 4 }
    case 'no_access': return { label: 'No access', tone: 'danger', Icon: NoSymbolIcon, rank: 0 }
    case 'not_provisioned': return { label: 'Not provisioned', tone: 'neutral', Icon: QuestionMarkCircleIcon, rank: 2 }
    case 'unavailable': return { label: 'Unavailable', tone: 'warning', Icon: ExclamationTriangleIcon, rank: 1 }
    case 'loading': return { label: 'Loading', tone: 'neutral', Icon: ClockIcon, rank: 3 }
  }
}

export function StatusBadge({ status }: { status: DisplayStatus }) {
  const { label, tone, Icon } = statusMeta(status)
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${TONE_CLASSES[tone]}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {label}
    </span>
  )
}

export function MaturityBadge({ maturity }: { maturity: SectionDefinition['maturity'] }) {
  const preview = maturity === 'preview'
  return (
    <span
      title={preview ? 'Preview API version: Microsoft can change it, and it carries no service-level agreement.' : 'Generally available API version.'}
      className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium ${TONE_CLASSES[preview ? 'warning' : 'success']}`}
    >
      {preview ? 'Preview' : 'GA'}
    </span>
  )
}

export function Tag({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-medium ${TONE_CLASSES.neutral}`}>
      {children}
    </span>
  )
}

export function formatNumber(value: number): string {
  return Number.isInteger(value) ? value.toLocaleString('en-US') : value.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

export function formatDate(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? dash : date.toLocaleString()
}

/** Plain text for a table cell, used for display, sorting, and CSV export. */
export function formatCell(value: CellValue | undefined, type?: ColumnType): string {
  if (value === null || value === undefined || value === '') return dash
  if (Array.isArray(value)) return value.length ? value.join(', ') : dash
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return type === 'percent' ? `${formatNumber(value)}%` : formatNumber(value)
  if (type === 'date') return formatDate(value)
  return value
}
