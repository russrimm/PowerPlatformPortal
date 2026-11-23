'use client'

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import {
  MagnifyingGlassIcon,
  ArrowPathIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ListBulletIcon,
} from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'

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

interface OptionItem {
  value: number
  label: string | null
  color: string | null
  description: string | null
}

interface OptionSet {
  metadataId: string
  name: string
  displayName: string | null
  description: string | null
  optionSetType: string
  isManaged: boolean
  isCustomizable: boolean | null
  options: OptionItem[]
  optionCount: number
}

interface ApiResponse {
  value: OptionSet[]
  count: number
  customCount: number
  managedCount: number
}

function TypeBadge({ type }: { type: string }) {
  const colors: Record<string, string> = {
    Picklist: 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)',
    State: 'bg-(--portal-standard-success-bg) text-(--portal-standard-success-text)',
    Status: 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
  }
  const cls = colors[type] || 'bg-(--portal-standard-surface) text-(--portal-standard-text)'
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${cls}`}>
      {type || 'Unknown'}
    </span>
  )
}

function OptionSetRow({ optSet }: { optSet: OptionSet }) {
  const [expanded, setExpanded] = useState(false)

  return (
    <div className="border border-(--portal-standard-border) rounded-lg overflow-hidden">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center gap-3 px-4 py-3 bg-(--portal-standard-panel) hover:bg-(--portal-standard-border)/30 text-left transition-colors"
      >
        <span className="flex-shrink-0 text-(--portal-standard-muted)">
          {expanded ? (
            <ChevronDownIcon className="h-4 w-4" />
          ) : (
            <ChevronRightIcon className="h-4 w-4" />
          )}
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-medium text-(--portal-standard-text) dark:text-white text-sm">
              {optSet.displayName || optSet.name}
            </span>
            <TypeBadge type={optSet.optionSetType} />
            {!optSet.isManaged && (
              <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)">
                Custom
              </span>
            )}
          </div>
          <span className="text-xs text-(--portal-standard-muted) font-mono">{optSet.name}</span>
        </div>
        <div className="flex-shrink-0 text-xs text-(--portal-standard-muted)">
          {optSet.optionCount} option{optSet.optionCount !== 1 ? 's' : ''}
        </div>
      </button>

      {expanded && (
        <div className="border-t border-(--portal-standard-border) bg-(--portal-standard-surface) px-4 py-3">
          {optSet.description && (
            <p className="text-sm text-(--portal-standard-muted) mb-3">{optSet.description}</p>
          )}
          {optSet.options.length === 0 ? (
            <p className="text-sm text-(--portal-standard-muted) italic">No options defined.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm"
                aria-label={`${optSet.displayName || optSet.name} options`}
              >
                <thead>
                  <tr className="text-left text-xs font-medium text-(--portal-standard-muted) uppercase tracking-wide">
                    <th scope="col" className="pb-2 pr-4">Value</th>
                    <th scope="col" className="pb-2 pr-4">Label</th>
                    <th scope="col" className="pb-2 pr-4">Color</th>
                    <th scope="col" className="pb-2">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-(--portal-standard-border)">
                  {optSet.options.map((opt, idx) => (
                    <tr key={idx} className="align-top">
                      <td className="py-1.5 pr-4 font-mono text-(--portal-standard-text) whitespace-nowrap">
                        {opt.value}
                      </td>
                      <td className="py-1.5 pr-4 text-(--portal-standard-text) dark:text-white">
                        {opt.label || <span className="text-(--portal-standard-muted) italic">—</span>}
                      </td>
                      <td className="py-1.5 pr-4">
                        {opt.color ? (
                          <div className="flex items-center gap-1.5">
                            <span
                              className="inline-block w-3 h-3 rounded-full border border-(--portal-standard-border) flex-shrink-0"
                              style={{ backgroundColor: opt.color }}
                            />
                            <span className="font-mono text-xs text-(--portal-standard-muted)">{opt.color}</span>
                          </div>
                        ) : (
                          <span className="text-(--portal-standard-muted)">—</span>
                        )}
                      </td>
                      <td className="py-1.5 text-(--portal-standard-muted) text-xs">
                        {opt.description || <span className="text-(--portal-standard-muted)">—</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function GlobalOptionSetsPage() {
  const [environments, setEnvironments] = useState<Environment[]>([])
  const [selectedEnv, setSelectedEnv] = useState<Environment | null>(null)
  const [data, setData] = useState<ApiResponse | null>(null)
  const [loadingEnvs, setLoadingEnvs] = useState(true)
  const [loadingData, setLoadingData] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [searchTerm, setSearchTerm] = useState('')
  const [typeFilter, setTypeFilter] = useState('all')
  const [managedFilter, setManagedFilter] = useState('all')

  const requestRef = useRef(0)

  const fetchOptionSets = useCallback(async (env: Environment, forceRefresh = false) => {
    const instanceUrl = env.properties?.linkedEnvironmentMetadata?.instanceUrl
    if (!instanceUrl) return
    const requestId = ++requestRef.current
    try {
      setLoadingData(true)
      setError(null)
      const params = new URLSearchParams({ instanceUrl })
      if (forceRefresh) params.set('refresh', 'true')
      const res = await fetch(`/api/power-platform/dataverse/global-option-sets?${params}`)
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.error || `HTTP ${res.status}`)
      }
      const json: ApiResponse = await res.json()
      if (requestId !== requestRef.current) return
      setData(json)
    } catch (err) {
      if (requestId !== requestRef.current) return
      setError(err instanceof Error ? err.message : 'Failed to load option sets')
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
          void fetchOptionSets(dataverseEnvs[0])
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
  }, [fetchOptionSets])

  const handleEnvChange = (envId: string) => {
    const env = environments.find((e) => (e.id || e.name) === envId)
    if (!env) return
    setSelectedEnv(env)
    setData(null)
    setSearchTerm('')
    setTypeFilter('all')
    setManagedFilter('all')
    void fetchOptionSets(env)
  }

  const optionTypes = useMemo(() => {
    if (!data) return []
    const types = new Set(data.value.map((o) => o.optionSetType).filter(Boolean))
    return Array.from(types).sort()
  }, [data])

  const filtered = useMemo(() => {
    if (!data) return []
    return data.value.filter((o) => {
      const q = searchTerm.toLowerCase()
      const matchSearch =
        !q ||
        (o.displayName || '').toLowerCase().includes(q) ||
        o.name.toLowerCase().includes(q) ||
        (o.description || '').toLowerCase().includes(q) ||
        o.options.some((opt) => (opt.label || '').toLowerCase().includes(q))
      const matchType = typeFilter === 'all' || o.optionSetType === typeFilter
      const matchManaged =
        managedFilter === 'all' ||
        (managedFilter === 'custom' && !o.isManaged) ||
        (managedFilter === 'managed' && o.isManaged)
      return matchSearch && matchType && matchManaged
    }).sort((a, b) => (a.displayName || a.name).localeCompare(b.displayName || b.name))
  }, [data, searchTerm, typeFilter, managedFilter])

  return (
    <div className="min-h-screen p-4 sm:p-6 lg:p-8">
      <div className="max-w-6xl mx-auto">
        {/* Header */}
        <PageHeader
          title="Global Choice Sets"
          description="Global option sets (choices) reused across multiple Dataverse tables in this environment."
          icon={ListBulletIcon}
          accent="blue"
          className="!mb-6"
        />

        {/* Environment selector */}
        <div className="portal-card p-4 mb-4 flex flex-wrap items-end gap-4">
          <div className="flex-1 min-w-48">
            <label className="block text-xs font-medium text-(--portal-standard-text) mb-1">
              Environment
            </label>
            {loadingEnvs ? (
              <div className="h-9 bg-(--portal-standard-surface) rounded animate-pulse" />
            ) : (
              <select
                aria-label="Select environment"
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
            onClick={() => selectedEnv && void fetchOptionSets(selectedEnv, true)}
            disabled={loadingData || !selectedEnv}
            className="flex items-center gap-1.5 px-3 py-2 text-sm rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) hover:bg-(--portal-standard-border)/30 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            <ArrowPathIcon aria-hidden="true" className={`h-4 w-4 ${loadingData ? 'animate-spin motion-reduce:animate-none' : ''}`} />
            Refresh
          </button>
          {data && (
            <div className="flex gap-3 text-xs text-(--portal-standard-muted)">
              <span>{data.count} total</span>
              <span className="text-(--portal-standard-warning-text)">{data.customCount} custom</span>
              <span>{data.managedCount} managed</span>
            </div>
          )}
        </div>

        {/* Filters */}
        {data && (
          <div className="portal-card p-4 mb-4 flex flex-wrap gap-3 items-center">
            <div className="relative flex-1 min-w-48">
              <MagnifyingGlassIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-(--portal-standard-muted) pointer-events-none" />
              <input
                aria-label="Search global option sets"
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search by name, label, or description…"
                className="w-full pl-8 pr-3 py-2 text-sm rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white placeholder:text-(--portal-standard-muted) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
              />
            </div>
            <select
              aria-label="Filter option sets by type"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            >
              <option value="all">All types</option>
              {optionTypes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter option sets by managed status"
              value={managedFilter}
              onChange={(e) => setManagedFilter(e.target.value)}
              className="rounded border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) dark:text-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
            >
              <option value="all">All (custom + managed)</option>
              <option value="custom">Custom only</option>
              <option value="managed">Managed only</option>
            </select>
            <span className="text-xs text-(--portal-standard-muted)">
              {filtered.length} showing
            </span>
          </div>
        )}

        {/* Error */}
        {error && (
          <div role="alert" className="bg-(--portal-standard-danger-bg) border border-(--portal-standard-danger-text)/30 rounded-lg p-4 mb-4">
            <p className="text-(--portal-standard-danger-text) text-sm">{error}</p>
          </div>
        )}

        {/* Loading */}
        {loadingData && (
          <div className="space-y-2">
            {[...Array(6)].map((_, i) => (
              <div
                key={i}
                className="h-12 bg-(--portal-standard-surface) rounded-lg animate-pulse"
              />
            ))}
          </div>
        )}

        {/* Empty state */}
        {!loadingData && data && filtered.length === 0 && (
          <div className="text-center py-16 text-(--portal-standard-muted)">
            <p className="text-lg font-medium mb-1">No option sets found</p>
            <p className="text-sm">
              {data.value.length === 0
                ? 'This environment has no global choice sets.'
                : 'Try adjusting your search or filters.'}
            </p>
          </div>
        )}

        {/* Option set list */}
        {!loadingData && filtered.length > 0 && (
          <div className="space-y-2">
            {filtered.map((optSet) => (
              <OptionSetRow key={optSet.metadataId} optSet={optSet} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
