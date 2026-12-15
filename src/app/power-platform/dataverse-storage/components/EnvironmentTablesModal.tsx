'use client'

import { ArrowPathIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'

import { Callout, Pending } from '@/app/power-platform/readiness/components/Severity'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { buildCauseSummaries } from '@/lib/power-platform/dataverseStorageCauses'
import { formatBytes } from '../../environments/utils/formatters'
import TopCausesPanel from './TopCausesPanel'

export interface TableStorageRow {
  name: string
  displayName: string
  database: number
  file: number
  log: number
  total: number
  recordCount: number | null
  isCustom: boolean | null
}

interface TableStorageResponse {
  source: 'licensing' | 'recordCount'
  unit: 'MB' | 'records'
  tables: TableStorageRow[]
  note: string
  degradedReason?: string
}

export type DrillTab = 'causes' | 'tables'

const TABS: ReadonlyArray<{ id: DrillTab; label: string }> = [
  { id: 'causes', label: 'Top causes' },
  { id: 'tables', label: 'All tables' },
]

export interface EnvironmentTablesModalProps {
  isOpen: boolean
  onClose: () => void
  environmentId: string | null
  environmentName: string
  instanceUrl: string | null
}

const numberFormat = new Intl.NumberFormat()

function BarCell({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.max(2, (value / max) * 100) : 0
  return (
    <div className="h-1.5 w-full overflow-hidden rounded bg-(--portal-standard-border)/50">
      <div className="h-full bg-(--portal-standard-action)" style={{ width: `${pct}%` }} />
    </div>
  )
}

export default function EnvironmentTablesModal({
  isOpen,
  onClose,
  environmentId,
  environmentName,
  instanceUrl,
}: EnvironmentTablesModalProps) {
  const [data, setData] = useState<TableStorageResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<DrillTab>('causes')
  const tabsId = useId()
  const tabRefs = useRef<Record<DrillTab, HTMLButtonElement | null>>({ causes: null, tables: null })
  // The record-count path fans out over every table in the org and can take
  // tens of seconds, so a response from a previously opened environment must
  // not land in the modal after the user has switched to another one.
  const requestSeq = useRef(0)

  const load = useCallback(
    async (refresh = false) => {
      if (!environmentId && !instanceUrl) return
      const seq = requestSeq.current + 1
      requestSeq.current = seq
      setLoading(true)
      setError(null)
      try {
        const params = new URLSearchParams()
        if (environmentId) params.set('environmentId', environmentId)
        if (instanceUrl) params.set('instanceUrl', instanceUrl)
        if (refresh) params.set('refresh', 'true')

        const response = await fetch(
          `/api/power-platform/dataverse/table-storage?${params.toString()}`
        )
        const json = await response.json()
        if (requestSeq.current !== seq) return
        if (!response.ok) {
          throw new Error(json?.error || `Request failed with status ${response.status}`)
        }
        setData(json as TableStorageResponse)
      } catch (err) {
        if (requestSeq.current !== seq) return
        setError(err instanceof Error ? err.message : 'Failed to load Dataverse tables')
        setData(null)
      } finally {
        if (requestSeq.current === seq) setLoading(false)
      }
    },
    [environmentId, instanceUrl]
  )

  useEffect(() => {
    if (!isOpen) {
      requestSeq.current += 1
      setData(null)
      setError(null)
      setLoading(false)
      setTab('causes')
      return
    }
    void load()
  }, [isOpen, load])

  const byRecordCount = data?.source === 'recordCount'
  const tables = useMemo(() => data?.tables ?? [], [data])
  const causes = useMemo(() => (data ? buildCauseSummaries(tables, data.unit) : []), [data, tables])

  const moveTab = (current: DrillTab, key: string) => {
    const index = TABS.findIndex((candidate) => candidate.id === current)
    const target =
      key === 'ArrowRight' ? TABS[(index + 1) % TABS.length]
      : key === 'ArrowLeft' ? TABS[(index - 1 + TABS.length) % TABS.length]
      : key === 'Home' ? TABS[0]
      : key === 'End' ? TABS[TABS.length - 1]
      : null
    if (!target) return false
    setTab(target.id)
    tabRefs.current[target.id]?.focus()
    return true
  }

  const max = useMemo(() => {
    if (tables.length === 0) return 0
    return byRecordCount
      ? Math.max(...tables.map((r) => r.recordCount ?? 0))
      : Math.max(...tables.map((r) => r.total))
  }, [tables, byRecordCount])

  const totals = useMemo(
    () =>
      tables.reduce(
        (acc, t) => ({
          database: acc.database + t.database,
          file: acc.file + t.file,
          log: acc.log + t.log,
          records: acc.records + (t.recordCount ?? 0),
        }),
        { database: 0, file: 0, log: 0, records: 0 }
      ),
    [tables]
  )

  const tableColumns = useMemo<DataTableColumn<TableStorageRow>[]>(() => {
    const bytesColumn = (
      key: 'total' | 'database' | 'file' | 'log',
      header: string,
      className?: string,
    ): DataTableColumn<TableStorageRow> => ({
      key,
      header,
      numeric: true,
      sortable: true,
      sortValue: (table) => table[key],
      cell: (table) => <span className={className}>{formatBytes(table[key])}</span>,
    })
    return [
      {
        key: 'displayName',
        header: 'Table',
        rowHeader: true,
        disableHiding: true,
        sortable: true,
        sortValue: (table) => table.displayName,
        exportValue: (table) => table.displayName,
        cell: (table, index) => (
          <div className="flex items-center gap-3">
            <span aria-hidden="true" className="w-6 shrink-0 text-right text-[11px] text-(--portal-standard-muted) tabular-nums">
              {index + 1}
            </span>
            <div className="min-w-0">
              <div className="truncate font-medium text-(--portal-standard-text)">{table.displayName}</div>
              <div className="truncate text-[11px] text-(--portal-standard-muted)">
                {table.name}
                {table.isCustom ? ' · custom' : ''}
              </div>
            </div>
          </div>
        ),
      },
      ...(byRecordCount
        ? [
            {
              key: 'recordCount',
              header: 'Rows',
              numeric: true,
              sortable: true,
              sortValue: (table: TableStorageRow) => table.recordCount ?? 0,
              cell: (table: TableStorageRow) => (
                <span className="font-semibold text-(--portal-standard-info-text)">
                  {numberFormat.format(table.recordCount ?? 0)}
                </span>
              ),
            } satisfies DataTableColumn<TableStorageRow>,
          ]
        : [
            bytesColumn('total', 'Total', 'font-semibold text-(--portal-standard-text)'),
            bytesColumn('database', 'Database', 'text-(--portal-standard-info-text)'),
            bytesColumn('file', 'File', 'text-(--portal-standard-success-text)'),
            bytesColumn('log', 'Log', 'text-(--portal-standard-text)'),
          ]),
      {
        key: 'share',
        header: 'Share',
        exportable: false,
        width: '160px',
        cell: (table) => (
          <BarCell value={byRecordCount ? (table.recordCount ?? 0) : table.total} max={max} />
        ),
      },
    ]
  }, [byRecordCount, max])

  if (!isOpen) return null

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        placement="right"
        showClose={false}
        className="max-w-5xl"
      >
        <header className="flex items-start justify-between gap-4 border-b border-(--portal-standard-border) px-5 py-4">
          <div className="min-w-0">
            <DialogTitle className="truncate text-lg font-semibold text-(--portal-standard-text)">
              Dataverse consumption — {environmentName}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs text-(--portal-standard-muted)">
              {tab === 'causes'
                ? byRecordCount
                  ? 'Causes ranked by row count (size proxy)'
                  : 'Causes ranked by Dataverse storage consumption'
                : byRecordCount
                  ? 'Tables ranked by row count (size proxy)'
                  : 'Tables ranked by Dataverse storage consumption'}
            </DialogDescription>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => void load(true)}
              disabled={loading}
              className="portal-btn portal-btn-secondary"
            >
              <ArrowPathIcon aria-hidden="true" className={`h-4 w-4 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded-lg border border-(--portal-standard-border) p-2 text-(--portal-standard-muted) transition-colors hover:bg-(--portal-standard-border)/30 hover:text-(--portal-standard-text)"
            >
              <XMarkIcon aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className="border-b border-(--portal-standard-border) px-5 py-3">
          <div role="status" className="text-xs text-(--portal-standard-muted) tabular-nums">
            {tables.length} tables
            {!byRecordCount && data && (
              <>
                {' · '}
                <span className="text-(--portal-standard-info-text)">DB {formatBytes(totals.database)}</span>
                {' · '}
                <span className="text-(--portal-standard-success-text)">File {formatBytes(totals.file)}</span>
                {' · '}
                <span>Log {formatBytes(totals.log)}</span>
              </>
            )}
            {byRecordCount && data && (
              <>
                {' · '}
                <span className="text-(--portal-standard-info-text)">
                  {numberFormat.format(totals.records)} rows
                </span>
              </>
            )}
          </div>
        </div>

        {data?.degradedReason && (
          <div role="status" className="border-b border-(--portal-standard-warning-text)/20 bg-(--portal-standard-warning-text)/5 px-5 py-2 text-xs text-(--portal-standard-warning-text)">
            {data.degradedReason}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-auto p-5">
          <div role="tablist" aria-label="Dataverse storage views" className="mb-4 inline-flex flex-wrap items-center gap-1 rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-surface) p-1">
            {TABS.map((candidate) => (
              <button
                key={candidate.id}
                ref={(node) => {
                  tabRefs.current[candidate.id] = node
                }}
                type="button"
                role="tab"
                id={`${tabsId}-tab-${candidate.id}`}
                aria-selected={tab === candidate.id}
                aria-controls={`${tabsId}-panel-${candidate.id}`}
                tabIndex={tab === candidate.id ? 0 : -1}
                onClick={() => setTab(candidate.id)}
                onKeyDown={(event) => {
                  if (moveTab(candidate.id, event.key)) event.preventDefault()
                }}
                className={`min-h-9 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                  tab === candidate.id
                    ? 'bg-(--portal-standard-panel) text-(--portal-standard-text) shadow-sm'
                    : 'text-(--portal-standard-muted) hover:text-(--portal-standard-text)'
                }`}
              >
                {candidate.label}
              </button>
            ))}
          </div>

          {tab === 'causes' && (
            <div role="tabpanel" id={`${tabsId}-panel-causes`} aria-labelledby={`${tabsId}-tab-causes`} tabIndex={0}>
              {error && !data ? (
                <div className="space-y-2">
                  <Callout severity="critical" role="alert" prefix="Causes unavailable.">
                    The table list could not be loaded, so causes cannot be ranked. {error}
                  </Callout>
                  <button type="button" className="portal-btn portal-btn-secondary" onClick={() => void load(true)}>
                    Try again
                  </button>
                </div>
              ) : loading && !data ? (
                <Pending>Loading the environment&rsquo;s tables to rank the causes…</Pending>
              ) : data ? (
                <TopCausesPanel causes={causes} unit={data.unit} environmentName={environmentName} />
              ) : null}
            </div>
          )}

          {tab === 'tables' && (
            <div role="tabpanel" id={`${tabsId}-panel-tables`} aria-labelledby={`${tabsId}-tab-tables`} tabIndex={0}>
              {/* Remount when the data source arrives or changes so the default sort follows it. */}
              <DataTable<TableStorageRow>
                key={data?.source ?? 'pending'}
                caption="Environment tables"
                columns={tableColumns}
                rows={tables}
                getRowKey={(table) => table.name}
                defaultSort={{ key: byRecordCount ? 'recordCount' : 'total', direction: 'desc' }}
                state={error ? 'error' : loading && !data ? 'loading' : undefined}
                skeletonRows={8}
                errorMessage={error ?? undefined}
                onRetry={() => void load(true)}
                emptyMessage="No tables were returned for this environment."
                filteredEmptyMessage="No tables match this filter."
                search={{
                  label: 'Filter tables',
                  labelVisuallyHidden: true,
                  placeholder: 'Filter tables…',
                  searchValue: (table) => `${table.displayName} ${table.name}`,
                }}
              />
            </div>
          )}
        </div>

        {data?.note && (
          <footer className="border-t border-(--portal-standard-border) px-5 py-3 text-[11px] text-(--portal-standard-muted)">
            {data.note}
          </footer>
        )}
      </DialogContent>
    </Dialog>
  )
}
