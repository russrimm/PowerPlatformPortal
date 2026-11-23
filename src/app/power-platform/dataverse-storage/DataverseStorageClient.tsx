'use client'

import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { useApiData } from '@/lib/apiClient'
import { ArrowPathIcon, CircleStackIcon, TableCellsIcon } from '@heroicons/react/24/outline'
import dynamicImport from 'next/dynamic'
import { useCallback, useMemo, useState } from 'react'
import { formatBytes } from '../environments/utils/formatters'
import EnvironmentTablesModal from './components/EnvironmentTablesModal'

const StorageHorizontalBars = dynamicImport(() => import('./components/StorageHorizontalBars'), {
  ssr: false,
  loading: () => (
    <div role="status" className="h-[260px] animate-pulse motion-reduce:animate-none rounded-lg bg-(--portal-standard-surface) border border-(--portal-standard-border)">
      <span className="sr-only">Loading chart…</span>
    </div>
  ),
})

type CapacityEntry = {
  capacityType?: string
  capacityUnit?: string
  actualConsumption?: number
  ratedConsumption?: number
  updatedOn?: string
}

type Environment = {
  id?: string
  name?: string
  properties?: {
    displayName?: string
    environmentSku?: string
    databaseType?: string
    states?: { runtime?: { id?: string }; management?: { id?: string } }
    capacity?: CapacityEntry[]
    linkedEnvironmentMetadata?: {
      instanceUrl?: string
      domainName?: string
      friendlyName?: string
    }
  }
}

type EnvironmentsResponse = {
  value?: Environment[]
}

type StorageType = 'database' | 'file' | 'log'

type EnvRow = {
  id: string
  environmentId: string
  instanceUrl: string | null
  displayName: string
  sku: string
  runtimeState: string
  hasDataverse: boolean
  database: number
  file: number
  log: number
  databaseRated: number
  fileRated: number
  logRated: number
  total: number
  totalRated: number
  hasCapacity: boolean
}

const TYPE_META: Record<StorageType, { label: string; color: string; overageColor: string; icon: string }> = {
  database: {
    label: 'Database',
    color: '#3b82f6', // blue-500
    overageColor: '#f97316', // orange-500
    icon: '🗄️',
  },
  file: {
    label: 'File',
    color: '#10b981', // emerald-500
    overageColor: '#f59e0b', // amber-500
    icon: '📁',
  },
  log: {
    label: 'Log',
    color: '#a855f7', // purple-500
    overageColor: '#ef4444', // red-500
    icon: '📜',
  },
}

function getCapacityValue(env: Environment, key: string): { actual: number; rated: number } {
  const arr = env.properties?.capacity
  if (!Array.isArray(arr)) return { actual: 0, rated: 0 }
  const entry = arr.find((c) => String(c.capacityType ?? '').toLowerCase() === key.toLowerCase())
  return {
    actual: Number(entry?.actualConsumption ?? 0) || 0,
    rated: Number(entry?.ratedConsumption ?? 0) || 0,
  }
}

function buildRow(env: Environment): EnvRow {
  const id = String(env.id ?? env.name ?? '')
  // BAP exposes the environment GUID as `name`; `id` is the full ARM-style path.
  const environmentId = String(env.name ?? id.split('/').filter(Boolean).pop() ?? '')
  const instanceUrl = env.properties?.linkedEnvironmentMetadata?.instanceUrl?.replace(/\/$/, '') || null
  const displayName =
    env.properties?.displayName ||
    env.properties?.linkedEnvironmentMetadata?.friendlyName ||
    env.name ||
    'Unnamed'
  const sku = env.properties?.environmentSku || 'Production'
  const runtimeState = env.properties?.states?.runtime?.id || 'Unknown'
  const hasDataverse =
    String(env.properties?.databaseType ?? '').toLowerCase() === 'commondataservice' ||
    Boolean(env.properties?.linkedEnvironmentMetadata?.instanceUrl)

  const db = getCapacityValue(env, 'Database')
  const file = getCapacityValue(env, 'File')
  const log = getCapacityValue(env, 'Log')

  const total = db.actual + file.actual + log.actual
  const totalRated = db.rated + file.rated + log.rated

  return {
    id,
    environmentId,
    instanceUrl,
    displayName,
    sku,
    runtimeState,
    hasDataverse,
    database: db.actual,
    file: file.actual,
    log: log.actual,
    databaseRated: db.rated,
    fileRated: file.rated,
    logRated: log.rated,
    total,
    totalRated,
    // Environments without capacity entries have no measurement, which is different from 0 bytes.
    hasCapacity: (env.properties?.capacity?.length ?? 0) > 0,
  }
}

function StatusBadge({ state }: { state: string }) {
  const lower = state.toLowerCase()
  const cls =
    lower === 'enabled' || lower === 'ready'
      ? 'bg-(--portal-standard-success-text)/15 text-(--portal-standard-success-text) border-(--portal-standard-success-text)/30'
      : lower === 'admin' || lower === 'adminmode'
        ? 'bg-(--portal-standard-warning-text)/15 text-(--portal-standard-warning-text) border-(--portal-standard-warning-text)/30'
        : lower === 'disabled' || lower === 'failed'
          ? 'bg-(--portal-standard-danger-text)/15 text-(--portal-standard-danger-text) border-(--portal-standard-danger-text)/30'
          : 'bg-(--portal-standard-surface) text-(--portal-standard-muted) border-(--portal-standard-border)'
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${cls}`}>
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current opacity-80" />
      {state}
    </span>
  )
}

function SkuBadge({ sku }: { sku: string }) {
  const lower = sku.toLowerCase()
  const cls =
    lower === 'production'
      ? 'bg-(--portal-standard-success-text)/15 text-(--portal-standard-success-text) border-(--portal-standard-success-text)/30'
      : lower === 'sandbox'
        ? 'bg-(--portal-standard-warning-text)/15 text-(--portal-standard-warning-text) border-(--portal-standard-warning-text)/30'
        : lower === 'developer'
          ? 'bg-(--portal-standard-info-text)/15 text-(--portal-standard-info-text) border-(--portal-standard-info-text)/30'
          : lower === 'trial'
            ? 'bg-(--portal-standard-danger-text)/15 text-(--portal-standard-danger-text) border-(--portal-standard-danger-text)/30'
            : 'bg-(--portal-standard-surface) text-(--portal-standard-muted) border-(--portal-standard-border)'
  return (
    <span className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${cls}`}>{sku}</span>
  )
}

function MiniStackedBar({ database, file, log }: { database: number; file: number; log: number }) {
  const total = database + file + log
  if (total <= 0) {
    return <div className="h-1.5 w-full rounded bg-(--portal-standard-border)/50" />
  }
  const dbPct = (database / total) * 100
  const filePct = (file / total) * 100
  const logPct = (log / total) * 100
  return (
    <div
      role="img"
      aria-label={`Storage mix: database ${formatBytes(database)}, file ${formatBytes(file)}, log ${formatBytes(log)}`}
      className="flex h-1.5 w-full overflow-hidden rounded bg-(--portal-standard-border)/50"
      title={`DB ${formatBytes(database)} • File ${formatBytes(file)} • Log ${formatBytes(log)}`}
    >
      <div style={{ width: `${dbPct}%`, background: TYPE_META.database.color }} />
      <div style={{ width: `${filePct}%`, background: TYPE_META.file.color }} />
      <div style={{ width: `${logPct}%`, background: TYPE_META.log.color }} />
    </div>
  )
}

function KpiCard({
  label,
  value,
  sub,
  accentClass,
  icon,
}: {
  label: string
  value: string
  sub?: string
  accentClass: string
  icon: string
}) {
  return (
    <div className="portal-card rounded-2xl border border-(--portal-standard-border) p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-medium uppercase tracking-wide text-(--portal-standard-muted)">{label}</div>
          <div className="mt-1 text-2xl font-bold text-(--portal-standard-text) tabular-nums">{value}</div>
          {sub && <div className="mt-0.5 text-xs text-(--portal-standard-muted)">{sub}</div>}
        </div>
        <div
          aria-hidden="true"
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border text-lg ${accentClass}`}
        >
          {icon}
        </div>
      </div>
    </div>
  )
}

export default function DataverseStorageClient({
  initialEnvironments,
}: {
  initialEnvironments: unknown[] | null
}) {
  const initial: EnvironmentsResponse | undefined = useMemo(
    () => (initialEnvironments ? { value: initialEnvironments as Environment[] } : undefined),
    [initialEnvironments]
  )

  const {
    data,
    error: fetchError,
    isLoading,
    isValidating,
    mutate: refetch,
  } = useApiData<EnvironmentsResponse>('/api/power-platform/environments', {
    fallbackData: initial,
    revalidateOnFocus: false,
    dedupingInterval: 60_000,
  })

  const [topN, setTopN] = useState<3 | 5 | 10 | 'all'>(3)
  const [activeType, setActiveType] = useState<StorageType>('database')
  const [drillEnv, setDrillEnv] = useState<EnvRow | null>(null)

  const openDrill = useCallback((row: EnvRow) => setDrillEnv(row), [])
  const closeDrill = useCallback(() => setDrillEnv(null), [])

  const rows: EnvRow[] = useMemo(() => {
    const list = Array.isArray(data?.value) ? data!.value! : []
    return list.map(buildRow).filter((r) => r.hasDataverse)
  }, [data])

  const totals = useMemo(() => {
    const acc = { database: 0, file: 0, log: 0, databaseRated: 0, fileRated: 0, logRated: 0 }
    for (const r of rows) {
      acc.database += r.database
      acc.file += r.file
      acc.log += r.log
      acc.databaseRated += r.databaseRated
      acc.fileRated += r.fileRated
      acc.logRated += r.logRated
    }
    return {
      ...acc,
      total: acc.database + acc.file + acc.log,
      totalRated: acc.databaseRated + acc.fileRated + acc.logRated,
    }
  }, [rows])

  const sortedByTotal = useMemo(() => [...rows].sort((a, b) => b.total - a.total), [rows])
  const topRows = topN === 'all' ? sortedByTotal : sortedByTotal.slice(0, topN)
  const rankByRow = useMemo(
    () => new Map<EnvRow, number>(sortedByTotal.map((row, index) => [row, index + 1] as const)),
    [sortedByTotal],
  )

  const storageColumns: DataTableColumn<EnvRow>[] = [
    {
      key: 'environment',
      header: 'Environment',
      rowHeader: true,
      disableHiding: true,
      sortable: true,
      sortValue: (r) => r.displayName,
      exportValue: (r) => r.displayName,
      cell: (r) => (
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-(--portal-standard-info-text)/15 text-[11px] font-bold text-(--portal-standard-info-text)">
            {rankByRow.get(r)}
          </span>
          <span className="font-medium text-(--portal-standard-text)">{r.displayName}</span>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Type',
      sortable: true,
      sortValue: (r) => r.sku,
      exportValue: (r) => r.sku,
      cell: (r) => <SkuBadge sku={r.sku} />,
    },
    {
      key: 'status',
      header: 'Status',
      sortable: true,
      sortValue: (r) => r.runtimeState,
      exportValue: (r) => r.runtimeState,
      cell: (r) => <StatusBadge state={r.runtimeState} />,
    },
    ...(['total', 'database', 'file', 'log'] as const).map(
      (field): DataTableColumn<EnvRow> => ({
        key: field,
        header: field === 'total' ? 'Total' : TYPE_META[field].label,
        numeric: true,
        sortable: true,
        // Environments with no measurements sort below measured ones and export blank, not 0 bytes.
        sortValue: (r) => (r.hasCapacity ? r[field] : -1),
        exportValue: (r) => (r.hasCapacity ? r[field] : ''),
        cell: (r) => (
          <span className={field === 'total' ? 'font-semibold' : undefined}>
            {r.hasCapacity ? formatBytes(r[field]) : '—'}
          </span>
        ),
      }),
    ),
    {
      key: 'mix',
      header: 'Mix',
      exportable: false,
      width: '160px',
      cell: (r) => <MiniStackedBar database={r.database} file={r.file} log={r.log} />,
    },
    {
      key: 'tables',
      header: 'Tables',
      exportable: false,
      disableHiding: true,
      className: 'text-right',
      cell: (r) => (
        <button
          type="button"
          onClick={() => openDrill(r)}
          className="portal-btn portal-btn-secondary"
          aria-label={`View Dataverse tables by size in ${r.displayName}`}
        >
          <TableCellsIcon aria-hidden="true" className="h-4 w-4" />
          View tables
        </button>
      ),
    },
  ]

  const typeBreakdownRows = useMemo(() => {
    const actualKey: keyof EnvRow =
      activeType === 'database' ? 'database' : activeType === 'file' ? 'file' : 'log'
    const ratedKey: keyof EnvRow =
      activeType === 'database'
        ? 'databaseRated'
        : activeType === 'file'
          ? 'fileRated'
          : 'logRated'
    return rows
      .map((r) => {
        const actual = Number(r[actualKey]) || 0
        const rated = Number(r[ratedKey]) || 0
        const overage = Math.max(0, rated - actual)
        return {
          id: r.id,
          name: r.displayName,
          actual,
          rated,
          overage,
        }
      })
      .filter((r) => r.actual > 0 || r.rated > 0)
      .sort((a, b) => Math.max(b.actual, b.rated) - Math.max(a.actual, a.rated))
      .slice(0, 8)
  }, [rows, activeType])

  const error = fetchError ? fetchError.message || 'Failed to load environments' : null
  const loaded = Array.isArray(data?.value)
  const missingCapacityCount = rows.filter((r) => !r.hasCapacity).length
  const kpi = (bytes: number) => (loaded ? formatBytes(bytes) : '—')

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <PageHeader
        eyebrow="Power Platform"
        title="Dataverse Storage"
        description="Top environments by Dataverse Database, File, and Log consumption with rated overage."
        icon={CircleStackIcon}
        accent="blue"
        actions={
          <button
            type="button"
            onClick={() => refetch()}
            disabled={isValidating}
            className="portal-btn portal-btn-secondary"
          >
            <ArrowPathIcon aria-hidden="true" className={`h-4 w-4 ${isValidating ? 'animate-spin motion-reduce:animate-none' : ''}`} />
            Refresh
          </button>
        }
      />

      {error && (
        <div role="alert" className="rounded-2xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-text)/5 p-4">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="text-xl text-(--portal-standard-danger-text)">⚠️</span>
            <div className="min-w-0">
              <h3 className="font-semibold text-(--portal-standard-danger-text)">Could not load environments</h3>
              <p className="mt-1 whitespace-pre-wrap text-sm text-(--portal-standard-text)">{error}</p>
              {loaded && <p className="mt-1 text-sm text-(--portal-standard-muted)">Showing the last loaded data.</p>}
            </div>
          </div>
        </div>
      )}

      {missingCapacityCount > 0 && (
        <p role="status" className="text-xs text-(--portal-standard-muted)">
          {missingCapacityCount} Dataverse environment{missingCapacityCount === 1 ? '' : 's'} returned no capacity measurements and show &ldquo;—&rdquo; instead of 0 bytes. Totals include only environments with measurements.
        </p>
      )}

      {/* KPI cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label="Dataverse environments"
          value={loaded ? String(rows.length) : '—'}
          sub={loaded ? `${data?.value?.length ?? 0} environments total` : 'Not loaded'}
          icon="🗂️"
          accentClass="border-(--portal-standard-info-text)/30 bg-(--portal-standard-info-text)/10 text-(--portal-standard-info-text)"
        />
        <KpiCard
          label="Database consumption"
          value={kpi(totals.database)}
          sub={loaded ? `Rated ${formatBytes(totals.databaseRated)}` : undefined}
          icon="🗄️"
          accentClass="border-(--portal-standard-info-text)/30 bg-(--portal-standard-info-text)/10 text-(--portal-standard-info-text)"
        />
        <KpiCard
          label="File consumption"
          value={kpi(totals.file)}
          sub={loaded ? `Rated ${formatBytes(totals.fileRated)}` : undefined}
          icon="📁"
          accentClass="border-(--portal-standard-success-text)/30 bg-(--portal-standard-success-text)/10 text-(--portal-standard-success-text)"
        />
        <KpiCard
          label="Log consumption"
          value={kpi(totals.log)}
          sub={loaded ? `Rated ${formatBytes(totals.logRated)}` : undefined}
          icon="📜"
          accentClass="border-(--portal-standard-border) bg-(--portal-standard-surface) text-(--portal-standard-text)"
        />
      </div>

      {/* Top N table */}
      <section className="portal-card rounded-2xl border border-(--portal-standard-border)">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-(--portal-standard-border) px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-(--portal-standard-text)">
              {topN === 'all'
                ? 'All environments by storage consumption'
                : `Top ${topN} environments by storage consumption`}
            </h2>
            <p className="text-xs text-(--portal-standard-muted)">
              Sorted by total Dataverse storage (Database + File + Log). Select an environment to
              list its tables by size.
            </p>
          </div>
          <div
            className="inline-flex items-center rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-surface) p-0.5 text-xs"
            role="group"
            aria-label="Number of environments to show"
          >
            {([3, 5, 10, 'all'] as const).map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={topN === n}
                onClick={() => setTopN(n)}
                className={`rounded-md px-3 py-1 font-medium transition-colors ${
                  topN === n
                    ? 'bg-(--portal-standard-info-text)/20 text-(--portal-standard-info-text)'
                    : 'text-(--portal-standard-muted) hover:text-(--portal-standard-text)'
                }`}
              >
                {n === 'all' ? 'All' : `Top ${n}`}
              </button>
            ))}
          </div>
        </header>

        <div className="p-4">
          <DataTable<EnvRow>
            caption="Dataverse storage by environment"
            columns={storageColumns}
            rows={topRows}
            getRowKey={(r, idx) => r.id || `env-${idx}`}
            defaultSort={{ key: 'total', direction: 'desc' }}
            state={isLoading && topRows.length === 0 ? 'loading' : error && !loaded ? 'error' : undefined}
            skeletonRows={topN === 'all' ? 5 : topN}
            errorMessage="Environments could not be loaded, so no storage data is shown. Use Refresh to try again."
            onRetry={() => void refetch()}
            emptyMessage="No Dataverse-enabled environments found."
            columnPicker={{ storageKey: 'portal360.power-platform.dataverse-storage.columns' }}
            exportFileName="dataverse-storage-by-environment.csv"
          />
        </div>
      </section>

      {/* Per-type horizontal bar chart */}
      <section className="portal-card rounded-2xl border border-(--portal-standard-border)">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-(--portal-standard-border) px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-(--portal-standard-text)">
              Top environments consuming Dataverse — {TYPE_META[activeType].label} storage
            </h2>
            <p className="text-xs text-(--portal-standard-muted)">
              Bar shows actual consumption; the second segment is rated overage (rated − actual).
            </p>
          </div>
          <div
            className="inline-flex items-center rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-surface) p-0.5 text-xs"
            role="group"
            aria-label="Capacity type"
          >
            {(Object.keys(TYPE_META) as StorageType[]).map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={activeType === t}
                onClick={() => setActiveType(t)}
                className={`rounded-md px-3 py-1 font-medium transition-colors ${
                  activeType === t
                    ? 'bg-(--portal-standard-info-text)/20 text-(--portal-standard-info-text)'
                    : 'text-(--portal-standard-muted) hover:text-(--portal-standard-text)'
                }`}
              >
                <span aria-hidden="true" className="mr-1">{TYPE_META[t].icon}</span>
                {TYPE_META[t].label}
              </button>
            ))}
          </div>
        </header>

        <div className="p-5">
          {typeBreakdownRows.length === 0 ? (
            <div className="flex h-[200px] items-center justify-center text-sm text-(--portal-standard-muted)">
              No {TYPE_META[activeType].label.toLowerCase()} consumption data available.
            </div>
          ) : (
            <StorageHorizontalBars
              data={typeBreakdownRows}
              barColor={TYPE_META[activeType].color}
              overageColor={TYPE_META[activeType].overageColor}
            />
          )}

          {/* Legend */}
          <div className="mt-4 flex flex-wrap items-center gap-4 text-xs text-(--portal-standard-muted)">
            <div className="flex items-center gap-2">
              <span
                className="h-3 w-3 rounded-sm"
                style={{ background: TYPE_META[activeType].color }}
              />
              Actual consumption
            </div>
            <div className="flex items-center gap-2">
              <span
                className="h-3 w-3 rounded-sm"
                style={{ background: TYPE_META[activeType].overageColor }}
              />
              Rated overage
            </div>
          </div>
        </div>
      </section>

      <EnvironmentTablesModal
        isOpen={Boolean(drillEnv)}
        onClose={closeDrill}
        environmentId={drillEnv?.environmentId ?? null}
        environmentName={drillEnv?.displayName ?? ''}
        instanceUrl={drillEnv?.instanceUrl ?? null}
      />
    </div>
  )
}
