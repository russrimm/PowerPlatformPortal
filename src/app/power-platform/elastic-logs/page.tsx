'use client'

import { useApiData } from '@/lib/apiClient'
import { ArrowLeftIcon, CircleStackIcon } from '@heroicons/react/24/outline'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Suspense, useMemo, useState } from 'react'
import { TableSkeleton } from '@/app/components/Skeleton'
import PageHeader from '@/app/components/PageHeader'
import ElasticTableBrowser, { type ElasticTable } from './components/ElasticTableBrowser'

interface Environment {
  name: string
  properties?: {
    displayName?: string
    linkedEnvironmentMetadata?: {
      instanceUrl?: string
    }
  }
}

interface ElasticTablesResponse {
  value: ElasticTable[]
  count: number
}

type FetchError = Error & { details?: string; status?: number }

function readableError(error: FetchError | undefined, fallback: string): string {
  if (!error) return fallback
  return error.details || error.message || fallback
}

function truncate(value: string, max = 120): string {
  return value.length > max ? `${value.slice(0, max)}…` : value
}

function ElasticLogsContent() {
  const searchParams = useSearchParams()
  const environmentIdFromUrl = searchParams.get('environmentId')
  const instanceUrlFromUrl = searchParams.get('instanceUrl')
  const tableFromUrl = searchParams.get('table')

  const [selectedEnvironment, setSelectedEnvironment] = useState(environmentIdFromUrl || '')
  const [selectedTable, setSelectedTable] = useState('')

  const {
    data: environmentsData,
    error: environmentsError,
    isLoading: environmentsLoading,
  } = useApiData<{ value: Environment[] }>('/api/power-platform/environments', {
    revalidateOnFocus: false,
    dedupingInterval: 10000,
  })

  const environments = useMemo(() => environmentsData?.value || [], [environmentsData])

  const instanceUrl = useMemo(() => {
    if (selectedEnvironment) {
      const env = environments.find((e) => e.name.split('/').pop() === selectedEnvironment)
      return env?.properties?.linkedEnvironmentMetadata?.instanceUrl || ''
    }
    return instanceUrlFromUrl || ''
  }, [selectedEnvironment, environments, instanceUrlFromUrl])

  const {
    data: tablesData,
    error: tablesError,
    isLoading: tablesLoading,
  } = useApiData<ElasticTablesResponse>(
    instanceUrl
      ? `/api/power-platform/dataverse/elastic-tables?instanceUrl=${encodeURIComponent(instanceUrl)}`
      : null,
    { revalidateOnFocus: false, dedupingInterval: 60000 }
  )

  const elasticTables = useMemo(() => tablesData?.value || [], [tablesData])

  // Derived rather than stored: a deep link may name a table this environment does
  // not have, and switching environments invalidates the previous choice.
  const activeTable = useMemo(() => {
    if (elasticTables.length === 0) return null
    return (
      elasticTables.find((t) => t.logicalName === selectedTable) ||
      elasticTables.find((t) => t.logicalName === tableFromUrl) ||
      elasticTables.find((t) => t.logicalName === 'flowlog') ||
      elasticTables[0]
    )
  }, [elasticTables, selectedTable, tableFromUrl])

  const hasSelection = !!selectedEnvironment || !!instanceUrlFromUrl
  const environmentLacksDataverse =
    !!selectedEnvironment && !instanceUrl && !environmentsLoading && !environmentsError

  return (
    <div className="container mx-auto px-4 py-6">
      <Link
        href="/?area=Power+Platform"
        className="mb-2 inline-flex items-center gap-1 text-sm text-(--portal-standard-info-text) hover:underline"
      >
        <ArrowLeftIcon className="h-4 w-4" aria-hidden="true" />
        Back to Power Platform
      </Link>
      <PageHeader
        eyebrow="Power Platform"
        title="Elastic log viewer"
        description="Browse rows in any Dataverse elastic (Cosmos DB backed) table in an environment: flow logs, telemetry, audit trails, and custom log tables."
        icon={CircleStackIcon}
        accent="purple"
      />

      {/* Source selection */}
      <div className="mb-6 grid grid-cols-1 gap-4 rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) p-4 lg:grid-cols-2">
        <div>
          <label
            htmlFor="environment"
            className="mb-2 block text-sm font-medium text-(--portal-standard-text)"
          >
            Environment
          </label>
          {environmentsLoading ? (
            <div className="h-10 animate-pulse rounded bg-(--portal-standard-border)/50" />
          ) : environmentsError ? (
            <p role="alert" className="text-sm text-(--portal-standard-danger-text)">
              {readableError(environmentsError as FetchError, 'Failed to load environments')}
            </p>
          ) : (
            <select
              id="environment"
              value={selectedEnvironment}
              onChange={(e) => {
                setSelectedEnvironment(e.target.value)
                setSelectedTable('')
              }}
              className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            >
              <option value="">
                {instanceUrlFromUrl
                  ? '-- Using instance URL from link --'
                  : '-- Select an environment --'}
              </option>
              {environments.map((env) => {
                const envId = env.name.split('/').pop()
                return (
                  <option key={env.name} value={envId}>
                    {env.properties?.displayName || envId}
                  </option>
                )
              })}
            </select>
          )}
        </div>

        <div>
          <label
            htmlFor="elastic-table"
            className="mb-2 block text-sm font-medium text-(--portal-standard-text)"
          >
            Elastic table
          </label>
          {!instanceUrl ? (
            <select
              id="elastic-table"
              disabled
              className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-surface) px-3 py-2 text-(--portal-standard-muted)"
            >
              <option>
                {environmentLacksDataverse ? 'No Dataverse database' : 'Select an environment first'}
              </option>
            </select>
          ) : tablesLoading ? (
            <div className="h-10 animate-pulse rounded bg-(--portal-standard-border)/50" />
          ) : tablesError ? (
            <p role="alert" className="text-sm text-(--portal-standard-danger-text)">
              {readableError(tablesError as FetchError, 'Failed to load elastic tables')}
            </p>
          ) : elasticTables.length === 0 ? (
            <p className="text-sm text-(--portal-standard-muted)">
              No elastic tables found in this environment.
            </p>
          ) : (
            <>
              <select
                id="elastic-table"
                value={activeTable?.logicalName ?? ''}
                onChange={(e) => setSelectedTable(e.target.value)}
                className="w-full rounded-md border border-(--portal-standard-border) bg-(--portal-standard-panel) px-3 py-2 text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
              >
                {elasticTables.map((table) => (
                  <option key={table.logicalName} value={table.logicalName}>
                    {table.displayName} ({table.logicalName})
                  </option>
                ))}
              </select>
              <p className="mt-2 text-xs text-(--portal-standard-muted)">
                {elasticTables.length} elastic {elasticTables.length === 1 ? 'table' : 'tables'} in
                this environment
                {activeTable?.description ? ` · ${truncate(activeTable.description)}` : ''}
              </p>
            </>
          )}
        </div>
      </div>

      {!hasSelection ? (
        <div className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) py-12 text-center">
          <CircleStackIcon className="mx-auto h-12 w-12 text-(--portal-standard-muted)" aria-hidden="true" />
          <h2 className="mt-2 text-sm font-medium text-(--portal-standard-text)">
            No environment selected
          </h2>
          <p className="mt-1 text-sm text-(--portal-standard-muted)">
            Select an environment above to browse its elastic tables.
          </p>
        </div>
      ) : environmentLacksDataverse ? (
        <div role="status" className="rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) py-12 text-center">
          <CircleStackIcon className="mx-auto h-12 w-12 text-(--portal-standard-muted)" aria-hidden="true" />
          <h2 className="mt-2 text-sm font-medium text-(--portal-standard-text)">
            No Dataverse database
          </h2>
          <p className="mt-1 text-sm text-(--portal-standard-muted)">
            This environment has no Dataverse database, so it has no elastic tables. Select a different environment.
          </p>
        </div>
      ) : !activeTable ? (
        tablesError || (!tablesLoading && elasticTables.length === 0) ? null : (
          <TableSkeleton rows={10} cols={6} />
        )
      ) : (
        // Remount on table change so every query option inside resets cleanly.
        <ElasticTableBrowser
          key={`${instanceUrl}::${activeTable.logicalName}`}
          instanceUrl={instanceUrl}
          table={activeTable}
          environmentId={selectedEnvironment}
        />
      )}
    </div>
  )
}

export default function ElasticLogsPage() {
  return (
    <Suspense
      fallback={
        <div className="container mx-auto px-4 py-6">
          <TableSkeleton rows={10} cols={6} />
        </div>
      }
    >
      <ElasticLogsContent />
    </Suspense>
  )
}
