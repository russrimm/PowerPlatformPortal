'use client'

import Link from 'next/link'
import { useMemo } from 'react'
import {
  POWER_APP_KIND_INFO, classifyPowerApp, emptyPowerAppKindCounts, powerAppKindFilterOrder,
  type PowerAppClassification, type PowerAppKind,
} from '@/lib/power-platform/powerAppKinds'

type Row = Record<string, unknown>

/**
 * Classification of a report row. The Code Apps and Managed and App Builder reports query a single
 * resource type, so their rows may not name it; the All Power Apps report rows carry `resourceType`.
 */
export function reportRowClassification(reportId: string, row: Row): PowerAppClassification {
  const fixedType = reportId === 'code-apps' ? 'microsoft.powerapps/codeapps'
    : reportId === 'app-builder-apps' ? 'microsoft.powerapps/apps' : row.resourceType
  return classifyPowerApp(fixedType, row.subType)
}

/** Kind of an All Power Apps report row. */
export function reportRowKind(row: Row): PowerAppKind {
  return reportRowClassification('power-apps', row).kind
}

interface AppTypeFilterProps {
  rows: readonly Row[]
  value: 'all' | PowerAppKind
  onChange: (value: 'all' | PowerAppKind) => void
  /** More rows exist beyond the loaded page, so the counts below cover only what is loaded. */
  hasMore: boolean
}

/** Type filter with counts for the loaded rows of the All Power Apps report. */
export function AppTypeFilter({ rows, value, onChange, hasMore }: AppTypeFilterProps) {
  const counts = useMemo(() => {
    const next = emptyPowerAppKindCounts()
    for (const row of rows) next[reportRowKind(row)] += 1
    return next
  }, [rows])
  const kinds = powerAppKindFilterOrder(counts)

  return (
    <div className="mb-4 flex flex-col gap-2">
      <div role="group" aria-label="App type" className="flex flex-wrap gap-2">
        {(['all', ...kinds] as const).map(kind => {
          const label = kind === 'all' ? 'All' : POWER_APP_KIND_INFO[kind].pluralLabel
          const count = kind === 'all' ? rows.length : counts[kind]
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={value === kind}
              onClick={() => onChange(kind)}
              className={`portal-btn portal-btn-sm ${value === kind ? 'portal-btn-primary' : 'portal-btn-secondary'}`}
            >
              {label} <span className="tabular-nums">({count.toLocaleString('en-US')})</span>
            </button>
          )
        })}
      </div>
      {hasMore && (
        <p className="portal-standard-muted text-sm">
          Counts cover the {rows.length.toLocaleString('en-US')} rows loaded on this page. Load more pages to include more apps.
        </p>
      )}
    </div>
  )
}

const RELATED_REPORTS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'power-apps', label: 'All Power Apps' },
  { id: 'code-apps', label: 'Code Apps' },
  { id: 'app-builder-apps', label: 'Managed and App Builder Apps' },
]

interface AppInventoryLinksProps {
  currentReportId: string
  hrefFor: (reportId: string) => string
}

/** Cross-links between the per-type app inventories and the per-environment Power Apps list. */
export function AppInventoryLinks({ currentReportId, hrefFor }: AppInventoryLinksProps) {
  return (
    <nav aria-label="Related app inventories" className="portal-standard-muted flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      <span>Related inventories:</span>
      {RELATED_REPORTS.filter(report => report.id !== currentReportId).map(report => (
        <Link key={report.id} href={hrefFor(report.id)} className="underline">{report.label}</Link>
      ))}
      <Link href="/power-platform/apps" className="underline">Power Apps by environment</Link>
    </nav>
  )
}
