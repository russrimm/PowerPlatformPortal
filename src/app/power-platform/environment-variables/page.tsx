'use client'

import { useState, useEffect, useRef } from 'react'
import { ArrowPathIcon, CheckCircleIcon, XCircleIcon, CodeBracketIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'

interface Environment {
  id: string
  name: string
  properties?: {
    displayName?: string
    linkedEnvironmentMetadata?: {
      instanceUrl?: string
      instanceApiUrl?: string
    }
  }
}

interface EnvironmentVariable {
  id: string
  schemaName: string
  displayName: string
  type: string
  typeCode: number
  /** True for a secret variable: its values are never read, so none are shown. */
  isSecret?: boolean
  defaultValue: string | null
  currentValue: string | null
  description: string | null
  statecode: number
  stateFormatted: string
  createdOn: string
  modifiedOn: string
  valueModifiedOn: string | null
  hasCurrentValue: boolean
}

function valueStatusRank(variable: EnvironmentVariable): number {
  if (variable.isSecret) return 3
  if (variable.hasCurrentValue) return 2
  return variable.defaultValue ? 1 : 0
}

const SECRET_NOTE = 'Stored in Azure Key Vault. The portal does not read secret values.'

const variableColumns: DataTableColumn<EnvironmentVariable>[] = [
  {
    key: 'displayName',
    header: 'Display name',
    sortable: true,
    sortValue: (v) => v.displayName || 'Unnamed',
    disableHiding: true,
    rowHeader: true,
    cell: (v) => (
      <>
        <div className="text-sm font-medium text-(--portal-standard-text)">{v.displayName || 'Unnamed'}</div>
        {v.description && (
          <div className="text-xs text-(--portal-standard-muted) mt-1 line-clamp-2">{v.description}</div>
        )}
      </>
    ),
  },
  {
    key: 'schemaName',
    header: 'Schema name',
    sortable: true,
    sortValue: (v) => v.schemaName,
    cell: (v) => (
      <code className="text-xs text-(--portal-standard-info-text) bg-(--portal-standard-info-text)/10 px-2 py-1 rounded">
        {v.schemaName}
      </code>
    ),
  },
  {
    key: 'type',
    header: 'Type',
    sortable: true,
    sortValue: (v) => v.type,
    cell: (v) => <span className="portal-standard-status portal-standard-status-info">{v.type}</span>,
  },
  {
    key: 'currentValue',
    header: 'Current value',
    cell: (v) =>
      v.isSecret ? (
        <span className="text-xs text-(--portal-standard-muted) italic">{SECRET_NOTE}</span>
      ) : v.currentValue ? (
        <div className="text-sm text-(--portal-standard-text) font-mono max-w-xs truncate" title={v.currentValue}>
          {v.currentValue}
        </div>
      ) : (
        <span className="text-xs text-(--portal-standard-muted) italic">Not set</span>
      ),
  },
  {
    key: 'defaultValue',
    header: 'Default value',
    cell: (v) =>
      v.isSecret ? (
        <span className="text-xs text-(--portal-standard-muted) italic">Not read</span>
      ) : v.defaultValue ? (
        <div className="text-sm text-(--portal-standard-muted) font-mono max-w-xs truncate">
          {v.defaultValue}
        </div>
      ) : (
        <span className="text-xs text-(--portal-standard-muted) italic">None</span>
      ),
  },
  {
    key: 'status',
    header: 'Status',
    sortable: true,
    sortValue: valueStatusRank,
    cell: (v) =>
      v.isSecret ? (
        <div className="flex items-center gap-1.5 text-(--portal-standard-muted)">
          <span className="text-xs">Secret (not read)</span>
        </div>
      ) : v.hasCurrentValue ? (
        <div className="flex items-center gap-1.5 text-(--portal-standard-success-text)">
          <CheckCircleIcon aria-hidden="true" className="w-4 h-4" />
          <span className="text-xs">Active</span>
        </div>
      ) : v.defaultValue ? (
        <div className="flex items-center gap-1.5 text-(--portal-standard-warning-text)">
          <CheckCircleIcon aria-hidden="true" className="w-4 h-4" />
          <span className="text-xs">Default</span>
        </div>
      ) : (
        <div className="flex items-center gap-1.5 text-(--portal-standard-muted)">
          <XCircleIcon aria-hidden="true" className="w-4 h-4" />
          <span className="text-xs">No value</span>
        </div>
      ),
  },
]

export default function EnvironmentVariablesPage() {
  const [environments, setEnvironments] = useState<Environment[]>([])
  const [selectedEnv, setSelectedEnv] = useState<Environment | null>(null)
  const [variables, setVariables] = useState<EnvironmentVariable[]>([])
  const [loading, setLoading] = useState(true)
  const [loadingVars, setLoadingVars] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [searchTerm, setSearchTerm] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  const [valuesUnavailable, setValuesUnavailable] = useState(false)
  const [incomplete, setIncomplete] = useState(false)
  const requestRef = useRef(0)

  const getInstanceUrl = (env: Environment): string | null => {
    const url = env.properties?.linkedEnvironmentMetadata?.instanceUrl ||
                env.properties?.linkedEnvironmentMetadata?.instanceApiUrl
    
    if (!url) return null
    
    // Normalize to .api.crm.dynamics.com format
    let cleanedUrl = url.replace(/\/$/, '')
    if (!cleanedUrl.includes('.api.crm.dynamics.com')) {
      cleanedUrl = cleanedUrl.replace('.crm.dynamics.com', '.api.crm.dynamics.com')
    }
    return cleanedUrl
  }

  const fetchVariables = async (env: Environment) => {
    if (!env) return
    const requestId = ++requestRef.current

    try {
      setLoadingVars(true)
      setError(null)
      setVariables([])

      const instanceUrl = getInstanceUrl(env)
      if (!instanceUrl) {
        throw new Error('Environment does not have a Dataverse instance URL')
      }

      const res = await fetch(`/api/power-platform/environment-variables?instanceUrl=${encodeURIComponent(instanceUrl)}`)
      if (!res.ok) {
        const errData = await res.json().catch(() => ({})) as { error?: string }
        throw new Error(errData.error || 'Failed to fetch environment variables')
      }

      const data = await res.json() as {
        value?: EnvironmentVariable[]
        definitions?: unknown[]
        valuesUnavailable?: boolean
        complete?: boolean
      }
      if (requestId !== requestRef.current) return
      // The API returns only raw definitions when the value lookup fails; that is not an empty list.
      if (!Array.isArray(data.value) && Array.isArray(data.definitions)) {
        throw new Error('Environment variable values could not be loaded for this environment. Refresh to try again.')
      }
      setVariables(data.value || [])
      setValuesUnavailable(data.valuesUnavailable === true)
      setIncomplete(data.complete === false && data.valuesUnavailable !== true)
    } catch (err) {
      if (requestId !== requestRef.current) return
      setError(err instanceof Error ? err.message : 'Unknown error')
      setVariables([])
      setValuesUnavailable(false)
      setIncomplete(false)
    } finally {
      if (requestId === requestRef.current) setLoadingVars(false)
    }
  }

  // Fetch environments on mount
  useEffect(() => {
    let cancelled = false
    const loadEnvironments = async () => {
      try {
        setError(null)
        const res = await fetch('/api/power-platform/environments')
        if (!res.ok) throw new Error('Failed to fetch environments')
        const data = await res.json()

        // Filter environments that have Dataverse (required for environment variables)
        const dataverseEnvs = (data.value || []).filter((env: Environment) =>
          env.properties?.linkedEnvironmentMetadata?.instanceUrl ||
          env.properties?.linkedEnvironmentMetadata?.instanceApiUrl
        )
        if (cancelled) return

        setEnvironments(dataverseEnvs)

        // Auto-select first environment if available
        if (dataverseEnvs.length > 0) {
          const firstEnv = dataverseEnvs[0]
          setSelectedEnv(firstEnv)
          void fetchVariablesRef.current(firstEnv)
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unknown error')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void loadEnvironments()
    return () => {
      cancelled = true
    }
  }, [])

  // Latest fetch handler for the mount effect, so it never runs with a stale closure.
  const fetchVariablesRef = useRef(fetchVariables)
  useEffect(() => {
    fetchVariablesRef.current = fetchVariables
  })

  const handleEnvChange = (envId: string) => {
    const env = environments.find(e => e.id === envId)
    setSelectedEnv(env || null)
    if (env) {
      void fetchVariables(env)
    }
  }

  // Search runs inside the table; the type filter narrows the rows it receives.
  const typeFilteredVariables = typeFilter === 'all' ? variables : variables.filter(v => v.type === typeFilter)

  const uniqueTypes = ['all', ...new Set(variables.map(v => v.type).filter(Boolean))]

  const header = (
    <PageHeader
      title="Environment Variables"
      description="View environment variable definitions and their current values stored in Dataverse"
      icon={CodeBracketIcon}
      accent="blue"
      className="!mb-6"
      onRefresh={selectedEnv ? () => fetchVariables(selectedEnv) : undefined}
      refreshing={loadingVars}
    />
  )

  if (loading) {
    return (
      <div className="p-4 sm:p-6">
        {header}
        <div role="status" className="flex items-center justify-center min-h-[300px]">
          <div className="text-center">
            <ArrowPathIcon aria-hidden="true" className="w-8 h-8 animate-spin motion-reduce:animate-none text-(--portal-standard-info-text) mx-auto mb-2" />
            <p className="text-sm text-(--portal-standard-muted)">Loading environments…</p>
          </div>
        </div>
      </div>
    )
  }

  if (error && environments.length === 0) {
    return (
      <div className="p-4 sm:p-6">
        {header}
        <div role="alert" className="bg-(--portal-standard-danger-text)/10 border border-(--portal-standard-danger-text)/30 rounded-lg p-4">
          <div className="flex items-start gap-3">
            <XCircleIcon aria-hidden="true" className="w-5 h-5 text-(--portal-standard-danger-text) flex-shrink-0 mt-0.5" />
            <div>
              <h3 className="font-medium text-(--portal-standard-danger-text) mb-1">Could not load environments</h3>
              <p className="text-sm text-(--portal-standard-text)">{error}</p>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (environments.length === 0) {
    return (
      <div className="p-4 sm:p-6">
        {header}
        <div role="status" className="bg-(--portal-standard-warning-text)/10 border border-(--portal-standard-warning-text)/30 rounded-lg p-4">
          <p className="text-sm text-(--portal-standard-text)">No Dataverse environments found. Environment variables require Dataverse.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="p-4 sm:p-6">
      {/* Header */}
      {header}

      {/* Environment Selector */}
      <div className="mb-6">
        <label htmlFor="env-variables-environment" className="block text-sm font-medium text-(--portal-standard-text) mb-2">
          Environment
        </label>
        <select
          id="env-variables-environment"
          value={selectedEnv?.id || ''}
          onChange={(e) => handleEnvChange(e.target.value)}
          className="w-full md:w-96 px-4 py-2 bg-(--portal-standard-panel) border border-(--portal-standard-border) rounded-lg text-(--portal-standard-text) focus:ring-2 focus:ring-(--portal-standard-focus) focus:border-transparent"
        >
          {environments.map(env => (
            <option key={env.id} value={env.id}>
              {env.properties?.displayName || env.name}
            </option>
          ))}
        </select>
      </div>

      {/* Error State */}
      {error && !loadingVars && (
        <div role="alert" className="bg-(--portal-standard-danger-text)/10 border border-(--portal-standard-danger-text)/30 rounded-lg p-4 mb-6">
          <div className="flex items-start gap-3">
            <XCircleIcon aria-hidden="true" className="w-5 h-5 text-(--portal-standard-danger-text) flex-shrink-0 mt-0.5" />
            <div>
              <h3 className="font-medium text-(--portal-standard-danger-text) mb-1">Could not load variables</h3>
              <p className="text-sm text-(--portal-standard-text)">{error}</p>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-6">
        {!loadingVars && !error && valuesUnavailable && (
          <div role="status" className="bg-(--portal-standard-warning-text)/10 border border-(--portal-standard-warning-text)/30 rounded-lg p-4">
            <p className="text-sm text-(--portal-standard-text)">
              The current values could not be read, so the definitions are listed without them. A blank value here does not mean the variable has no value. Refresh to try again.
            </p>
          </div>
        )}
        {!loadingVars && !error && incomplete && (
          <div role="status" className="bg-(--portal-standard-warning-text)/10 border border-(--portal-standard-warning-text)/30 rounded-lg p-4">
            <p className="text-sm text-(--portal-standard-text)">
              This environment has more variables than the portal reads in one request, so the list is not complete.
            </p>
          </div>
        )}
        {/* Summary Cards */}
        {!loadingVars && !error && variables.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-(--portal-standard-info-text)/10 border border-(--portal-standard-info-text)/30 rounded-lg p-4">
              <div className="text-2xl font-bold text-(--portal-standard-info-text) mb-1">{variables.length}</div>
              <div className="text-sm text-(--portal-standard-muted)">Total variables</div>
            </div>
            <div className="bg-(--portal-standard-success-text)/10 border border-(--portal-standard-success-text)/30 rounded-lg p-4">
              <div className="text-2xl font-bold text-(--portal-standard-success-text) mb-1">
                {valuesUnavailable ? '—' : variables.filter(v => v.hasCurrentValue).length}
              </div>
              <div className="text-sm text-(--portal-standard-muted)">With values</div>
            </div>
            <div className="bg-(--portal-standard-warning-text)/10 border border-(--portal-standard-warning-text)/30 rounded-lg p-4">
              <div className="text-2xl font-bold text-(--portal-standard-warning-text) mb-1">
                {valuesUnavailable ? '—' : variables.filter(v => !v.isSecret && !v.hasCurrentValue && v.defaultValue).length}
              </div>
              <div className="text-sm text-(--portal-standard-muted)">Using default</div>
            </div>
            <div className="bg-(--portal-standard-danger-text)/10 border border-(--portal-standard-danger-text)/30 rounded-lg p-4">
              <div className="text-2xl font-bold text-(--portal-standard-danger-text) mb-1">
                {valuesUnavailable ? '—' : variables.filter(v => !v.isSecret && !v.hasCurrentValue && !v.defaultValue).length}
              </div>
              <div className="text-sm text-(--portal-standard-muted)">No value</div>
              {variables.some(v => v.isSecret) && (
                <div className="mt-1 text-xs text-(--portal-standard-muted)">
                  {variables.filter(v => v.isSecret).length} secret variables are not counted; their values are never read.
                </div>
              )}
            </div>
          </div>
        )}

        {/* Variables table; a failed load shows the alert above instead of an empty list */}
        {(loadingVars || !error) && (
          <DataTable<EnvironmentVariable>
            caption="Environment variables"
            columns={variableColumns}
            rows={typeFilteredVariables}
            loadedCount={variables.length}
            getRowKey={(v) => v.id}
            loading={loadingVars}
            emptyMessage={
              variables.length === 0
                ? 'No environment variables found in this environment'
                : 'No environment variables match your filters'
            }
            filteredEmptyMessage="No environment variables match your filters"
            search={{
              label: 'Search environment variables',
              labelVisuallyHidden: true,
              placeholder: 'Search variables…',
              value: searchTerm,
              onChange: setSearchTerm,
              searchValue: (v) => `${v.displayName ?? ''} ${v.schemaName ?? ''} ${v.description ?? ''}`,
            }}
            toolbar={
              <div className="flex min-w-[10rem] flex-col gap-1">
                <label htmlFor="env-variables-type-filter" className="text-sm font-medium">Type</label>
                <select
                  id="env-variables-type-filter"
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value)}
                  className="portal-input min-h-10"
                >
                  {uniqueTypes.map(type => (
                    <option key={type} value={type}>
                      {type === 'all' ? 'All types' : type}
                    </option>
                  ))}
                </select>
              </div>
            }
            columnPicker={{ storageKey: 'portal360.power-platform.environment-variables.columns' }}
            defaultSort={{ key: 'displayName', direction: 'asc' }}
          />
        )}
      </div>
    </div>
  )
}
