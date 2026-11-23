'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { ArrowPathIcon, UserGroupIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { formatCalendarDate } from '@/lib/time'

interface Environment {
  id: string
  name: string
  properties?: {
    displayName?: string
    linkedEnvironmentMetadata?: {
      instanceUrl?: string
    }
  }
}

interface TeamTemplate {
  id: string
  name: string
  description: string | null
  objectTypeCode: number | null
  templateType: number
  templateTypeLabel: string
  defaultAccessRightsMask: number
  accessRights: string[]
  isSystem: boolean
  createdOn: string | null
  modifiedOn: string | null
}

interface ApiResponse {
  value: TeamTemplate[]
  count: number
  accessTeamCount: number
}

const ACCESS_RIGHT_COLORS: Record<string, string> = {
  Read: 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)',
  Write: 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)',
  Create: 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)',
  Delete: 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)',
  Append: 'bg-(--portal-standard-surface) text-(--portal-standard-text)',
  AppendTo: 'bg-(--portal-standard-surface) text-(--portal-standard-text)',
  Share: 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
  Assign: 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
}

function AccessRightBadge({ right }: { right: string }) {
  const cls = ACCESS_RIGHT_COLORS[right] || 'bg-(--portal-standard-surface) text-(--portal-standard-text)'
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${cls}`}>
      {right}
    </span>
  )
}

function formatDate(iso: string | null) {
  return formatCalendarDate(iso)
}

const templateColumns: DataTableColumn<TeamTemplate>[] = [
  {
    key: 'name',
    header: 'Template name',
    sortable: true,
    sortValue: (t) => t.name,
    disableHiding: true,
    cell: (t) => (
      <>
        <div className="font-medium text-(--portal-standard-text) dark:text-white text-sm">{t.name}</div>
        {t.description && (
          <div className="text-xs text-(--portal-standard-muted) mt-0.5 max-w-xs truncate">{t.description}</div>
        )}
      </>
    ),
  },
  {
    key: 'type',
    header: 'Type',
    sortable: true,
    sortValue: (t) => t.templateTypeLabel,
    className: 'whitespace-nowrap',
    cell: (t) => (
      <span
        className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${
          t.templateType === 1
            ? 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)'
            : 'bg-(--portal-standard-surface) text-(--portal-standard-text)'
        }`}
      >
        {t.templateTypeLabel}
      </span>
    ),
  },
  {
    key: 'entityCode',
    header: 'Entity code',
    sortable: true,
    sortValue: (t) => t.objectTypeCode,
    className: 'font-mono whitespace-nowrap',
    cell: (t) => t.objectTypeCode ?? '—',
  },
  {
    key: 'accessRights',
    header: 'Access rights',
    cell: (t) =>
      t.accessRights.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {t.accessRights.map((r) => (
            <AccessRightBadge key={r} right={r} />
          ))}
        </div>
      ) : (
        <span className="text-(--portal-standard-muted) text-xs">None</span>
      ),
  },
  {
    key: 'system',
    header: 'System',
    sortable: true,
    sortValue: (t) => (t.isSystem ? 'System' : 'Custom'),
    className: 'whitespace-nowrap',
    cell: (t) =>
      t.isSystem ? (
        <span className="text-xs text-(--portal-standard-muted)">System</span>
      ) : (
        <span className="text-xs text-(--portal-standard-warning-text)">Custom</span>
      ),
  },
  {
    key: 'modified',
    header: 'Modified',
    sortable: true,
    sortValue: (t) => (t.modifiedOn ? new Date(t.modifiedOn) : null),
    className: 'whitespace-nowrap',
    cell: (t) => formatDate(t.modifiedOn),
  },
]

export default function TeamTemplatesPage() {
  const [environments, setEnvironments] = useState<Environment[]>([])
  const [selectedEnv, setSelectedEnv] = useState<Environment | null>(null)
  const [data, setData] = useState<ApiResponse | null>(null)
  const [loadingEnvs, setLoadingEnvs] = useState(true)
  const [loadingData, setLoadingData] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [searchTerm, setSearchTerm] = useState('')
  const requestRef = useRef(0)

  const fetchTemplates = useCallback(async (env: Environment, forceRefresh = false) => {
    const instanceUrl = env.properties?.linkedEnvironmentMetadata?.instanceUrl
    if (!instanceUrl) return
    const requestId = ++requestRef.current
    try {
      setLoadingData(true)
      setError(null)
      const params = new URLSearchParams({ instanceUrl })
      if (forceRefresh) params.set('refresh', 'true')
      const res = await fetch(`/api/power-platform/dataverse/team-templates?${params}`)
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.error || `HTTP ${res.status}`)
      }
      const json: ApiResponse = await res.json()
      if (requestId !== requestRef.current) return
      setData(json)
    } catch (err) {
      if (requestId !== requestRef.current) return
      setError(err instanceof Error ? err.message : 'Failed to load team templates')
    } finally {
      if (requestId === requestRef.current) setLoadingData(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const loadEnvironments = async () => {
      try {
        const res = await fetch('/api/power-platform/environments')
        if (!res.ok) throw new Error('Failed to fetch environments')
        const json = await res.json()
        const dataverseEnvs = (json.value || []).filter(
          (e: Environment) => e.properties?.linkedEnvironmentMetadata?.instanceUrl
        )
        if (cancelled) return
        setEnvironments(dataverseEnvs)
        if (dataverseEnvs.length > 0) {
          setSelectedEnv(dataverseEnvs[0])
          void fetchTemplates(dataverseEnvs[0])
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load environments')
      } finally {
        if (!cancelled) setLoadingEnvs(false)
      }
    }
    void loadEnvironments()
    return () => {
      cancelled = true
    }
  }, [fetchTemplates])

  const handleEnvChange = (envId: string) => {
    const env = environments.find((e) => (e.id || e.name) === envId)
    if (!env) return
    setSelectedEnv(env)
    setData(null)
    setSearchTerm('')
    void fetchTemplates(env)
  }

  return (
    <div className="min-h-screen p-4 sm:p-6 lg:p-8">
      <div className="max-w-6xl mx-auto">
        {/* Header */}
        <PageHeader
          title="Access Team Templates"
          description="Team templates define which tables support record-level sharing via Access Teams, and what permissions members receive. Owner teams do not use these templates."
          icon={UserGroupIcon}
          accent="blue"
          className="!mb-6"
        />

        {/* Environment selector */}
        <div className="portal-card p-4 mb-4 flex flex-wrap items-end gap-4">
          <div className="flex-1 min-w-48">
            <label htmlFor="team-template-environment" className="block text-xs font-medium text-(--portal-standard-text) mb-1">
              Environment
            </label>
            {loadingEnvs ? (
              <div className="h-9 bg-(--portal-standard-surface) rounded animate-pulse" />
            ) : (
              <select
                id="team-template-environment"
                value={(selectedEnv?.id || selectedEnv?.name) ?? ''}
                onChange={(e) => handleEnvChange(e.target.value)}
                className="block w-full rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
              >
                {environments.map((env) => (
                  <option key={env.id || env.name} value={env.id || env.name}>
                    {env.properties?.displayName || env.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <button
            type="button"
            onClick={() => selectedEnv && void fetchTemplates(selectedEnv, true)}
            disabled={loadingData || !selectedEnv}
            className="flex items-center gap-1.5 px-3 py-2 text-sm rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            <ArrowPathIcon aria-hidden="true" className={`h-4 w-4 ${loadingData ? 'animate-spin motion-reduce:animate-none' : ''}`} />
            Refresh
          </button>
          {data && (
            <div className="flex gap-3 text-xs text-(--portal-standard-muted)">
              <span>{data.count} total templates</span>
              <span className="text-(--portal-standard-info-text)">
                {data.accessTeamCount} Access Team
              </span>
            </div>
          )}
        </div>

        {!loadingEnvs && environments.length === 0 && !error && (
          <div role="status" className="text-center py-12 text-(--portal-standard-muted)">
            <p className="text-lg font-medium mb-1">No Dataverse environments found</p>
            <p className="text-sm">Team templates are read from environments that have a Dataverse database.</p>
          </div>
        )}

        {/* Error */}
        {error && (
          <div role="alert" className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-lg p-4 mb-4">
            <p className="text-(--portal-standard-danger-text) text-sm">{error}</p>
          </div>
        )}

        {/* Table */}
        {(data || loadingData) && (
          <DataTable<TeamTemplate>
            caption="Team templates"
            columns={templateColumns}
            rows={data?.value ?? []}
            getRowKey={(t) => t.id}
            defaultSort={{ key: 'name', direction: 'asc' }}
            loading={loadingData}
            search={{
              label: 'Search team templates',
              labelVisuallyHidden: true,
              placeholder: 'Search by name, description, or access right…',
              value: searchTerm,
              onChange: setSearchTerm,
              searchValue: (t) => [t.name, t.description ?? '', ...t.accessRights].join(' '),
            }}
            emptyMessage={
              <>
                <span className="block text-lg font-medium">No team templates found</span>
                <span className="block text-sm">This environment has no team templates configured.</span>
              </>
            }
            filteredEmptyMessage={
              <>
                <span className="block text-lg font-medium">No team templates found</span>
                <span className="block text-sm">Try adjusting your search or filters.</span>
              </>
            }
          />
        )}
      </div>
    </div>
  )
}
