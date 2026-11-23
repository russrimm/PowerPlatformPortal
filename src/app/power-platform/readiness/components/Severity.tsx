import type { ReactNode } from 'react'
import { CircleCheck, CircleHelp, Info, Loader2, OctagonAlert, TriangleAlert, type LucideIcon } from 'lucide-react'
import { SEVERITY_LABELS, type Severity } from '@/lib/power-platform/readiness/severity'

const ICONS: Record<Severity, LucideIcon> = {
  critical: OctagonAlert,
  warning: TriangleAlert,
  unknown: CircleHelp,
  info: Info,
  ok: CircleCheck,
}

export function SeverityIcon({ severity }: { severity: Severity }) {
  const Icon = ICONS[severity]
  return <Icon aria-hidden="true" focusable="false" className="portal-severity-icon" />
}

export function SeverityBadge({ severity, label }: { severity: Severity; label?: string }) {
  return (
    <span className={`portal-severity-badge portal-severity-${severity}`}>
      <SeverityIcon severity={severity} />
      <span>{label ?? SEVERITY_LABELS[severity]}</span>
    </span>
  )
}

export function Pending({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm">
      <Loader2 aria-hidden="true" focusable="false" className="portal-severity-icon motion-safe:animate-spin" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  )
}

export interface SeveritySummaryItem { severity: Severity; label: string; count: number }

// Zero counts stay neutral and iconless so "none found" never reads as a severity or as healthy.
export function SeveritySummary({ items, label }: { items: readonly SeveritySummaryItem[]; label: string }) {
  return (
    <ul aria-label={label} className="grid grid-cols-[repeat(auto-fit,minmax(min(9.5rem,100%),1fr))] gap-3">
      {items.map(item => item.count > 0
        ? <li key={item.severity} className={`portal-severity-surface portal-severity-${item.severity} min-w-0 p-3`}>
          <span className="flex items-center gap-2 text-sm font-semibold">
            <SeverityIcon severity={item.severity} />
            <span className="min-w-0 break-words">{item.label}</span>
          </span>
          <span className="block text-2xl font-bold tabular-nums">{item.count}</span>
        </li>
        : <li key={item.severity} className="min-w-0 rounded-xl border border-[color:var(--portal-standard-border)] p-3 text-[color:var(--portal-standard-muted)]">
          <span className="block text-sm font-semibold break-words">{item.label}</span>
          <span className="block text-2xl font-bold tabular-nums">0</span>
        </li>)}
    </ul>
  )
}

// Announces failures and partial states with an icon and a visible prefix so the
// message is distinguishable from body copy without relying on color.
export function Callout({ severity, role, prefix, children, className = '' }: {
  severity: Severity
  role?: 'alert' | 'status'
  prefix?: string
  children: ReactNode
  className?: string
}) {
  return (
    <div role={role} className={`portal-severity-surface portal-severity-${severity} flex min-w-0 items-start gap-3 p-3 text-sm ${className}`}>
      <span className="mt-0.5"><SeverityIcon severity={severity} /></span>
      <p className="min-w-0 break-words [overflow-wrap:anywhere]">
        {prefix && <strong className="font-bold">{prefix} </strong>}
        {children}
      </p>
    </div>
  )
}
