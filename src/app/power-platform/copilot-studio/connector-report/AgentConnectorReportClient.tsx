'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { buildNativePortalLink } from '@/lib/nativePortalLinks'
import { buildCsv } from '@/lib/dataverse/auditExport'
import PageHeader from '@/app/components/PageHeader'
import EmptyState from '@/app/components/ui/EmptyState'
import {
  ArrowDownTrayIcon,
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  LinkIcon,
  MagnifyingGlassIcon,
} from '@heroicons/react/24/outline'

interface Environment {
  name: string
  properties?: {
    displayName?: string
    linkedEnvironmentMetadata?: { instanceUrl?: string }
  }
}

interface AgentConnectorRow {
  agentName: string
  agentId: string
  connectionReferenceName: string | null
  connectionReferenceId: string | null
  connectorName: string | null
  connectorId: string | null
  solutionName: string | null
  solutionId: string | null
  environmentInstanceUrl: string
}

interface ReportResponse {
  rows: AgentConnectorRow[]
  counts: {
    agents: number
    mappings: number
    connectionReferences: number
    components?: number
  }
  /** True when some agents' components could not be read, so their connectors are unknown. */
  partial?: boolean
  failedAgents?: Array<{ agentId: string; agentName: string }>
  solutionLookupComplete?: boolean
}

interface ConnectorItem {
  id: string
  name: string
  properties?: {
    displayName?: string
    iconUri?: string
    iconUrl?: string
  }
}

interface AgentConnectorGroup {
  agentId: string
  agentName: string
  rows: AgentConnectorRow[]
}

function exportCsv(rows: AgentConnectorRow[]) {
  // buildCsv neutralizes leading formula characters in agent and connector names.
  const csv = buildCsv(
    ['AgentName', 'ConnectionReferenceName', 'ConnectorName', 'Solution'],
    rows.map((r) => [
      r.agentName,
      r.connectionReferenceName ?? '',
      (r.connectorName ?? '').replace(/^shared_/i, ''),
      r.solutionName ?? '',
    ]),
  )
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'agent-connector-report.csv'
  a.click()
  URL.revokeObjectURL(url)
}

function ConnectorIcon({ iconUri, name }: { iconUri: string | undefined; name: string | null }) {
  const [errored, setErrored] = useState(false)
  if (!iconUri || errored) {
    return (
      <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-(--portal-standard-border)/50 text-(--portal-standard-muted) text-[10px] font-bold shrink-0">
        {(name ?? '?').charAt(0).toUpperCase()}
      </span>
    )
  }
  return (
    <img
      src={iconUri}
      alt=""
      className="w-5 h-5 rounded shrink-0 object-contain"
      onError={() => setErrored(true)}
    />
  )
}

export default function AgentConnectorReport() {
  const [environments, setEnvironments] = useState<Environment[]>([])
  const [envsLoading, setEnvsLoading] = useState(true)
  const [envsError, setEnvsError] = useState(false)
  const [selectedEnv, setSelectedEnv] = useState('')
  const [rows, setRows] = useState<AgentConnectorRow[]>([])
  const [counts, setCounts] = useState<ReportResponse['counts'] | null>(null)
  const [failedAgents, setFailedAgents] = useState<Array<{ agentId: string; agentName: string }>>([])
  const [solutionLookupComplete, setSolutionLookupComplete] = useState(true)
  const [reportLoading, setReportLoading] = useState(false)
  const [reportError, setReportError] = useState<string | null>(null)
  const [loadedAt, setLoadedAt] = useState<Date | null>(null)
  const [search, setSearch] = useState('')
  // connectorId (lowercased) → iconUri
  const [iconMap, setIconMap] = useState<Map<string, string>>(new Map())
  const [iconsLoading, setIconsLoading] = useState(false)
  const reportGeneration = useRef(0)

  // Load environments on mount
  useEffect(() => {
    let cancelled = false
    setEnvsLoading(true)
    setEnvsError(false)
    fetch('/api/power-platform/environments')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data) => {
        if (cancelled) return
        const envList: Environment[] = data?.value ?? []
        const withDv = envList.filter(
          (e) => !!e.properties?.linkedEnvironmentMetadata?.instanceUrl,
        )
        setEnvironments(withDv)
        setEnvsError(false)
        if (withDv.length === 1) setSelectedEnv(withDv[0].name)
      })
      .catch(() => {
        if (cancelled) return
        // A failed list is not an empty tenant.
        setEnvironments([])
        setEnvsError(true)
      })
      .finally(() => { if (!cancelled) setEnvsLoading(false) })
    return () => { cancelled = true }
  }, [])

  const instanceUrl = useMemo(() => {
    const env = environments.find((e) => e.name === selectedEnv)
    return env?.properties?.linkedEnvironmentMetadata?.instanceUrl?.replace(/\/$/, '') ?? null
  }, [environments, selectedEnv])

  // Fetch connector icon list whenever the environment changes
  useEffect(() => {
    if (!selectedEnv) { setIconMap(new Map()); return }
    let cancelled = false
    setIconsLoading(true)
    fetch(`/api/power-platform/connectors?environmentId=${encodeURIComponent(selectedEnv)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((data) => {
        if (cancelled) return
        const items: ConnectorItem[] = data?.value ?? []
        const map = new Map<string, string>()
        for (const c of items) {
          const uri = c.properties?.iconUri ?? c.properties?.iconUrl
          if (c.id && uri) {
            map.set(c.id.toLowerCase(), uri)
            // Also index by just the api name (last path segment), e.g. "shared_sharepointonline"
            const slug = c.id.split('/').pop()
            if (slug) map.set(slug.toLowerCase(), uri)
          }
          // Index by name field too
          if (c.name && uri) map.set(c.name.toLowerCase(), uri)
        }
        setIconMap(map)
      })
      .catch(() => { if (!cancelled) setIconMap(new Map()) })
      .finally(() => { if (!cancelled) setIconsLoading(false) })
    return () => { cancelled = true }
  }, [selectedEnv])

  const fetchReport = useCallback(async () => {
    const generation = reportGeneration.current + 1
    reportGeneration.current = generation
    if (!instanceUrl) {
      setReportLoading(false)
      return
    }
    setReportLoading(true)
    setReportError(null)
    setRows([])
    setCounts(null)
    setFailedAgents([])
    setSolutionLookupComplete(true)
    try {
      const res = await fetch(
        `/api/power-platform/dataverse/agent-connector-report?instanceUrl=${encodeURIComponent(instanceUrl)}`,
      )
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body?.error ?? `HTTP ${res.status}`)
      }
      const data: ReportResponse = await res.json()
      if (reportGeneration.current !== generation) return
      setRows(data.rows ?? [])
      setCounts(data.counts ?? null)
      setFailedAgents(data.failedAgents ?? [])
      setSolutionLookupComplete(data.solutionLookupComplete !== false)
      setLoadedAt(new Date())
    } catch (e) {
      if (reportGeneration.current !== generation) return
      setReportError(e instanceof Error ? e.message : String(e))
    } finally {
      if (reportGeneration.current === generation) setReportLoading(false)
    }
  }, [instanceUrl])

  useEffect(() => {
    if (instanceUrl) {
      void fetchReport()
    } else {
      setRows([])
      setCounts(null)
      setReportError(null)
      setReportLoading(false)
    }
    return () => { reportGeneration.current += 1 }
  }, [instanceUrl, fetchReport])

  // Resolve icon URI for a row: try full connectorId, then slug, then connectorName slug
  const getIconUri = (row: AgentConnectorRow): string | undefined => {
    if (iconMap.size === 0) return undefined
    const candidates = [
      row.connectorId?.toLowerCase(),
      row.connectorId?.split('/').pop()?.toLowerCase(),
      row.connectorName?.toLowerCase(),
    ].filter(Boolean) as string[]
    for (const c of candidates) {
      const hit = iconMap.get(c)
      if (hit) return hit
    }
    return undefined
  }

  const filteredRows = useMemo(() => {
    const q = search.toLowerCase().trim()
    if (!q) return rows
    return rows.filter(
      (r) =>
        r.agentName.toLowerCase().includes(q) ||
        (r.connectionReferenceName ?? '').toLowerCase().includes(q) ||
        (r.connectorName ?? '').toLowerCase().includes(q) ||
        r.agentId.toLowerCase().includes(q),
    )
  }, [rows, search])

  const groupedRows = useMemo<AgentConnectorGroup[]>(() => {
    const groups = new Map<string, AgentConnectorGroup>()

    for (const row of filteredRows) {
      const key = row.agentId || row.agentName
      const group = groups.get(key)
      if (group) {
        group.rows.push(row)
      } else {
        groups.set(key, {
          agentId: row.agentId,
          agentName: row.agentName,
          rows: [row],
        })
      }
    }

    return [...groups.values()]
  }, [filteredRows])

  const envDisplayName = (e: Environment) =>
    e.properties?.displayName ?? e.name
  const selectedEnvironment = environments.find((e) => e.name === selectedEnv) ?? null

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Copilot Studio"
        title="Agent → Connector Report"
        icon={LinkIcon}
        accent="teal"
        description="Flattened relationships between Copilot Studio agents and their connection references / connectors."
        scope={selectedEnvironment ? envDisplayName(selectedEnvironment) : undefined}
        updatedAt={selectedEnv ? loadedAt : undefined}
        stale={Boolean(reportError) && rows.length > 0}
        onRefresh={instanceUrl ? fetchReport : undefined}
        refreshing={reportLoading}
        actions={
          rows.length > 0 ? (
            <button
              type="button"
              onClick={() => exportCsv(filteredRows)}
              className="portal-btn portal-btn-secondary inline-flex items-center gap-1.5"
            >
              <ArrowDownTrayIcon aria-hidden="true" className="h-4 w-4" />
              Export CSV
            </button>
          ) : undefined
        }
      />

      {/* Environment Selector */}
      <div className="portal-card p-4 flex flex-col sm:flex-row sm:items-center gap-3">
        <label htmlFor="connector-report-env" className="text-sm font-medium text-(--portal-standard-text) shrink-0">
          Dataverse environment
        </label>
        {envsLoading ? (
          <div role="status" aria-label="Loading environments" className="h-9 w-64 rounded bg-(--portal-standard-border)/50 animate-pulse motion-reduce:animate-none" />
        ) : (
          <select
            id="connector-report-env"
            value={selectedEnv}
            onChange={(e) => setSelectedEnv(e.target.value)}
            className="w-full sm:w-80 px-3 py-2 text-sm rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
          >
            <option value="">— Select an environment —</option>
            {environments.map((e) => (
              <option key={e.name} value={e.name}>
                {envDisplayName(e)}
              </option>
            ))}
          </select>
        )}
        {envsError && !envsLoading && (
          <p role="alert" className="text-sm text-(--portal-standard-danger-text)">
            The environment list could not be loaded. Reload the page to try again.
          </p>
        )}
        {environments.length === 0 && !envsLoading && !envsError && (
          <p className="text-sm text-(--portal-standard-warning-text)">
            No Dataverse-linked environments found.
          </p>
        )}
      </div>

      {/* Incomplete-report banner: agents whose components could not be read are named, not shown as connector-free. */}
      {!reportLoading && !reportError && failedAgents.length > 0 && (
        <div role="status" className="portal-severity-surface portal-severity-warning p-4 text-sm">
          <p className="font-medium">
            Connectors could not be read for {failedAgents.length} agent{failedAgents.length === 1 ? '' : 's'}, so the list below is incomplete.
          </p>
          <p className="mt-1 text-xs">
            {failedAgents.slice(0, 10).map((a) => a.agentName).join(', ')}
            {failedAgents.length > 10 ? `, and ${failedAgents.length - 10} more` : ''}
          </p>
        </div>
      )}
      {!reportLoading && !reportError && counts && !solutionLookupComplete && (
        <div role="status" className="portal-severity-surface portal-severity-warning p-3 text-xs">
          Solution names could not be fully resolved, so some rows show no solution.
        </div>
      )}

      {/* Stats strip */}
      {counts && (
        <div className="grid grid-cols-3 gap-4">
          {[
            { label: 'Agents', value: counts.agents },
            { label: 'Connection references', value: counts.connectionReferences },
            { label: 'Mapped relationships', value: counts.mappings },
          ].map((s) => (
            <div key={s.label} className="portal-card p-4 text-center">
              <p className="text-2xl font-bold text-(--portal-standard-text)">{s.value.toLocaleString()}</p>
              <p className="text-xs text-(--portal-standard-muted) mt-0.5">{s.label}</p>
            </div>
          ))}
        </div>
      )}

      {/* Search */}
      {rows.length > 0 && (
        <div className="relative">
          <MagnifyingGlassIcon aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-(--portal-standard-muted) pointer-events-none" />
          <input
            aria-label="Filter connector report"
            type="search"
            placeholder="Filter by agent, connector, or connection reference…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-4 py-2 text-sm rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
          />
        </div>
      )}

      {/* States */}
      {!selectedEnv && !envsLoading && environments.length > 0 && (
        <EmptyState
          title="Select an environment"
          description="Choose a Dataverse environment above to load its agent and connector relationships."
          compact
        />
      )}

      {reportLoading && (
        <div role="status" className="portal-card p-8 text-center">
          <ArrowPathIcon aria-hidden="true" className="h-8 w-8 animate-spin motion-reduce:animate-none text-(--portal-standard-info-text) mx-auto mb-3" />
          <p className="text-sm text-(--portal-standard-muted)">
            Querying bots, connection references, and mappings…
          </p>
        </div>
      )}

      {reportError && (
        <div role="alert" className="portal-card p-4 border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg)">
          <p className="text-sm font-medium text-(--portal-standard-danger-text)">Error loading report</p>
          <p className="text-xs text-(--portal-standard-danger-text) mt-1 font-mono">{reportError}</p>
        </div>
      )}

      {!reportLoading && !reportError && rows.length === 0 && selectedEnv && (
        <EmptyState
          title="No agent-connector relationships found"
          description="This environment has no agents with connection references or connectors."
          compact
        />
      )}

      {rows.length > 0 && filteredRows.length === 0 && (
        <EmptyState
          title="No matching relationships"
          description="No rows match the current filter."
          action={{ label: 'Clear filter', onClick: () => setSearch('') }}
          compact
        />
      )}

      {/* Table */}
      {filteredRows.length > 0 && (
        <div className="portal-card overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-(--portal-standard-border)">
            <p className="text-sm text-(--portal-standard-muted)">
              Showing{' '}
              <span className="font-semibold text-(--portal-standard-text)">
                {groupedRows.length}
              </span>{' '}
              agent{groupedRows.length !== 1 ? 's' : ''}
              {' '}across{' '}
              <span className="font-semibold text-(--portal-standard-text)">
                {filteredRows.length}
              </span>{' '}
              relationship{filteredRows.length !== 1 ? 's' : ''}
              {filteredRows.length !== rows.length && <> of {rows.length}</>}
            </p>
            {iconsLoading && (
              <span className="text-xs text-(--portal-standard-muted)">Loading connector icons…</span>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm"
              aria-label="Agent connector usage"
            >
              <thead className="bg-(--portal-standard-surface)">
                <tr>
                  {['Agent Name', 'Connection Reference', 'Connector', 'Solution'].map((h) => (
                    <th scope="col"
                      key={h}
                      className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted) whitespace-nowrap"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-(--portal-standard-border)">
                {groupedRows.map((group) =>
                  group.rows.map((row, rowIndex) => (
                    <tr
                      key={`${row.agentId}-${row.connectionReferenceId}-${row.connectorId}-${rowIndex}`}
                      className="hover:bg-(--portal-standard-border)/30 transition-colors"
                    >
                      {rowIndex === 0 && (
                        <td
                          rowSpan={group.rows.length}
                          className="px-4 py-3 align-top font-medium text-(--portal-standard-text) max-w-[220px] border-r border-(--portal-standard-border)"
                          title={group.agentName}
                        >
                          <div className="space-y-1">
                            <div className="truncate">{group.agentName}</div>
                            {group.rows.length > 1 && (
                              <div className="text-xs font-normal text-(--portal-standard-muted)">
                                {group.rows.length} connectors
                              </div>
                            )}
                          </div>
                        </td>
                      )}
                      <td className="px-4 py-3 text-(--portal-standard-text) max-w-[240px] truncate" title={row.connectionReferenceName ?? undefined}>
                        {row.connectionReferenceName ?? <span className="text-(--portal-standard-muted) italic">—</span>}
                      </td>
                      <td className="px-4 py-3 max-w-[260px]">
                        {row.connectorName ? (
                          <div className="flex items-center gap-2 min-w-0">
                            <ConnectorIcon iconUri={getIconUri(row)} name={row.connectorName} />
                            <span className="truncate text-(--portal-standard-text)" title={row.connectorName}>
                              {row.connectorName.replace(/^shared_/i, '')}
                            </span>
                          </div>
                        ) : (
                          <span className="text-(--portal-standard-muted) italic">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-(--portal-standard-text) max-w-[220px] truncate" title={row.solutionName ?? undefined}>
                        {row.solutionName ? (
                          selectedEnv && row.solutionId ? (
                            <a
                              href={buildNativePortalLink('powerApps.solution', { environmentId: selectedEnv, solutionId: row.solutionId }).href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-(--portal-standard-info-text) hover:underline"
                              title={`Open "${row.solutionName}" in Power Apps`}
                            >
                              <span className="truncate">{row.solutionName}</span>
                              <ArrowTopRightOnSquareIcon className="h-3.5 w-3.5 shrink-0 opacity-70" />
                            </a>
                          ) : (
                            <span>{row.solutionName}</span>
                          )
                        ) : (
                          <span className="text-(--portal-standard-muted) italic">—</span>
                        )}
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
