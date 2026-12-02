'use client'

import { useMemo, type ReactNode } from 'react'

import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { TableSkeleton } from '@/app/components/Skeleton'
import type { SectionDefinition } from '@/lib/power-platform/purview/registry'
import type { SectionPayload, SectionRow } from '@/lib/power-platform/purview/types'

import { FailureNotice, type ClientFailure } from './failure'
import { MaturityBadge, StatusBadge, Tag, formatCell } from './format'

export interface SectionState {
  payload: SectionPayload | null
  loading: boolean
  failure: ClientFailure | null
}

export const IDLE_SECTION: SectionState = { payload: null, loading: true, failure: null }

interface TableProps {
  def: SectionDefinition
  payload: SectionPayload
  /** Optional trailing column, for example a button that starts a search from a row. */
  action?: { header: string; cell: (row: SectionRow) => ReactNode }
}

/** The rows of one section as a sortable, searchable, exportable table. */
export function SectionTable({ def, payload, action }: TableProps) {
  const columns = useMemo<DataTableColumn<SectionRow>[]>(() => {
    const base = payload.columns.map<DataTableColumn<SectionRow>>((column) => ({
      key: column.key,
      header: column.label,
      rowHeader: column.primary,
      sortable: true,
      numeric: column.type === 'number' || column.type === 'percent',
      className: column.type === 'date' ? 'whitespace-nowrap text-xs' : 'max-w-[320px] [overflow-wrap:anywhere]',
      sortValue: (row) => {
        const value = row[column.key]
        if (typeof value === 'number') return value
        return Array.isArray(value) ? value.join(', ') : (value ?? '').toString()
      },
      exportValue: (row) => formatCell(row[column.key], column.type),
      cell: (row) => formatCell(row[column.key], column.type),
    }))
    if (!action) return base
    return [...base, {
      key: '_action', header: action.header, headerVisuallyHidden: true, exportable: false, disableHiding: true,
      cell: (row) => action.cell(row),
    }]
  }, [payload.columns, action])

  const primary = payload.columns.find((column) => column.primary) ?? payload.columns[0]
  return (
    <DataTable
      caption={`${def.title}`}
      columns={columns}
      rows={payload.rows}
      getRowKey={(row) => row.id}
      search={{ label: `Search ${def.title.toLowerCase()}`, searchValue: (row) => payload.columns.map((column) => formatCell(row[column.key], column.type)).join(' ') }}
      defaultSort={primary ? { key: primary.key, direction: 'asc' } : null}
      exportFileName={`purview-${def.id}`}
      truncation={{
        complete: !payload.truncated,
        shownCount: payload.rows.length,
        noun: def.title.toLowerCase(),
        action: 'Narrow the scope in Purview, or open the Microsoft Purview portal for the full list.',
      }}
      emptyMessage="Nothing to show."
    />
  )
}

interface CardProps {
  def: SectionDefinition
  state: SectionState
  action?: TableProps['action']
  children?: ReactNode
}

/** One Purview API surface: what it is, its version and maturity, its status, and its rows. */
export function SectionCard({ def, state, action, children }: CardProps) {
  const { payload } = state
  return (
    <section aria-labelledby={`purview-${def.id}`} className="portal-card space-y-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={`purview-${def.id}`} className="text-base font-semibold text-(--portal-standard-text)">{def.title}</h2>
          <p className="mt-0.5 text-xs text-(--portal-standard-muted)">{def.description}</p>
        </div>
        <StatusBadge status={state.loading && !payload ? 'loading' : (payload?.status ?? 'unavailable')} />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Tag title="Purview API surface">{def.surface}</Tag>
        <Tag title="api-version sent to Purview">{def.apiVersion}</Tag>
        <MaturityBadge maturity={def.maturity} />
        <Tag title={def.scope === 'tenant' ? 'Always read from the tenant endpoint' : 'Read from the selected account'}>
          {def.scope === 'tenant' ? 'Tenant endpoint' : 'Selected account'}
        </Tag>
      </div>

      {state.failure && <FailureNotice failure={state.failure} />}

      {state.loading && !payload ? (
        <div role="status" aria-label={`Loading ${def.title}`}><TableSkeleton rows={3} cols={4} /></div>
      ) : payload ? (
        <>
          {payload.summary.length > 0 && (
            <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs">
              {payload.summary.map((item) => (
                <div key={item.label} className="flex gap-1.5">
                  <dt className="text-(--portal-standard-muted)">{item.label}:</dt>
                  <dd className="font-medium text-(--portal-standard-text)">{item.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {payload.note && (
            <p role={payload.status === 'available' || payload.status === 'empty' ? 'note' : 'status'} className="text-xs text-(--portal-standard-muted) [overflow-wrap:anywhere]">
              {payload.note}
              {payload.errorCode && payload.status !== 'available' && <span className="ml-1">(Purview code: {payload.errorCode})</span>}
            </p>
          )}
          {children}
          {payload.rows.length > 0 && <SectionTable def={def} payload={payload} action={action} />}
        </>
      ) : null}
    </section>
  )
}
