'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { CpuChipIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import EmptyState from '@/app/components/ui/EmptyState'
import { AccessStateNotice } from '@/components/ui/access-state'
import AgentCard from './components/AgentCard'
import AppInsightsModal from './components/AppInsightsModal'
import AgentQuarantineControl from './[agentId]/components/AgentQuarantineControl'
import { resolveAccessState, type AccessState } from '@/lib/accessState'
import { describeAgentListIssues } from '@/lib/copilot-studio/agentListIssues'
import { describeCaughtClientError, parseApiErrorResponse } from '@/lib/clientApiError'
import { readFailureBody } from '@/lib/readFailureBody'
import type { CopilotStudioAgent, CopilotStudioAgentsMeta } from '@/types/agentAnalytics'

export interface ConnectorIconInfo {
  connectorId: string
  connectorName: string
  iconUri: string | undefined
}

type FilterMode = 'all' | 'active'
type AgentTypeFilter = 'all' | 'classic' | 'modern'

// 7-day SVG sparkline from session counts
function Sparkline({ data }: { data: number[] }) {
  if (data.length < 2) return null
  const max = Math.max(...data, 1)
  const w = 80
  const h = 32
  const pts = data
    .map((v, i) => `${(i / (data.length - 1)) * w},${h - (v / max) * (h - 4)}`)
    .join(' ')
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="overflow-visible" role="img" aria-label="Conversations per day, last 7 days">
      <title>Conversations per day, last 7 days</title>
      <polyline
        points={`0,${h} ${pts} ${w},${h}`}
        fill="rgba(16,185,129,0.15)"
        stroke="none"
      />
      <polyline
        points={pts}
        fill="none"
        stroke="rgba(16,185,129,0.9)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export default function CopilotStudioDashboard() {
  const [agents, setAgents] = useState<CopilotStudioAgent[]>([])
  const [meta, setMeta] = useState<CopilotStudioAgentsMeta | null>(null)
  const [fetchedAt, setFetchedAt] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // Why the agent list failed to load, from the server's own flags and codes (never guessed from the status).
  const [access, setAccess] = useState<AccessState | null>(null)
  const [loadedAt, setLoadedAt] = useState<Date | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<FilterMode>('all')
  const [agentTypeFilter, setAgentTypeFilter] = useState<AgentTypeFilter>('all')
  const [selectedEnv, setSelectedEnv] = useState<string>('all')
  const [appInsightsAgent, setAppInsightsAgent] = useState<CopilotStudioAgent | null>(null)
  // Agents inventory listed as quarantined keep their control mounted after a change so state stays visible and reversible.
  const [quarantineManaged, setQuarantineManaged] = useState<Set<string>>(new Set())
  const [quarantineLive, setQuarantineLive] = useState<Map<string, boolean>>(new Map())
  // agentId → list of connector icons (deduped per agent)
  const [agentConnectors, setAgentConnectors] = useState<Map<string, ConnectorIconInfo[]>>(new Map())
  const [connectorFailures, setConnectorFailures] = useState(0)

  // `refresh` bypasses the server's per-caller cache so Reload returns current data.
  const fetchAgents = useCallback(async (refresh = false) => {
    setLoading(true)
    setError(null)
    setAccess(null)
    try {
      const res = await fetch(`/api/power-platform/copilot-studio/agents${refresh ? '?refresh=1' : ''}`)
      if (!res.ok) {
        const body = await readFailureBody(res.clone())
        setAccess(resolveAccessState({ status: res.status, body }, { subject: 'the Copilot Studio agent list', canRetry: true }))
        throw await parseApiErrorResponse(res, 'Copilot Studio agents')
      }
      const data = await res.json() as {
        agents: CopilotStudioAgent[]
        meta?: CopilotStudioAgentsMeta
        fetchedAt?: string
      }
      setAgents(data.agents ?? [])
      setMeta(data.meta ?? null)
      setFetchedAt(data.fetchedAt ?? null)
      setQuarantineManaged(new Set(
        (data.agents ?? []).filter((a) => a.isQuarantined === true).map((a) => `${a.environmentId}:${a.botid}`),
      ))
      setQuarantineLive(new Map())
      setLoadedAt(new Date())
    } catch (e) {
      setError(describeCaughtClientError(e, 'Copilot Studio agents').message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void fetchAgents() }, [fetchAgents])

  // After agents load, fetch connector report + icons per unique instanceUrl
  useEffect(() => {
    if (agents.length === 0) return
    let cancelled = false

    // Group agents by instanceUrl
    const byInstance = new Map<string, { instanceUrl: string; environmentId: string; agentIds: Set<string> }>()
    for (const a of agents) {
      if (!a.instanceUrl) continue
      const key = a.instanceUrl.replace(/\/$/, '')
      if (!byInstance.has(key)) byInstance.set(key, { instanceUrl: key, environmentId: a.environmentId, agentIds: new Set() })
      byInstance.get(key)!.agentIds.add(a.botid)
    }

    const newMap = new Map<string, ConnectorIconInfo[]>()
    let failures = 0

    Promise.allSettled(
      Array.from(byInstance.values()).map(async ({ instanceUrl, environmentId }) => {
        // Fetch connector report rows
        const [reportRes, iconsRes] = await Promise.allSettled([
          fetch(`/api/power-platform/dataverse/agent-connector-report?instanceUrl=${encodeURIComponent(instanceUrl)}`).then((r) => r.ok ? r.json() : null),
          fetch(`/api/power-platform/connectors?environmentId=${encodeURIComponent(environmentId)}`).then((r) => r.ok ? r.json() : null),
        ])

        // A failed or partial report must not read as "this agent uses no connectors".
        const reportPayload = reportRes.status === 'fulfilled' ? reportRes.value : null
        if (!reportPayload || reportPayload.partial === true) failures += 1

        const rows: Array<{ agentId: string; connectorName: string | null; connectorId: string | null }> =
          reportPayload?.rows ? reportPayload.rows : []

        // Build icon lookup
        const iconMap = new Map<string, string>()
        if (iconsRes.status === 'fulfilled' && iconsRes.value?.value) {
          for (const c of iconsRes.value.value as Array<{ id?: string; name?: string; properties?: { iconUri?: string; iconUrl?: string } }>) {
            const uri = c.properties?.iconUri ?? c.properties?.iconUrl
            if (!uri) continue
            if (c.id) { iconMap.set(c.id.toLowerCase(), uri); const slug = c.id.split('/').pop(); if (slug) iconMap.set(slug.toLowerCase(), uri) }
            if (c.name) iconMap.set(c.name.toLowerCase(), uri)
          }
        }

        // Group rows by agentId
        for (const row of rows) {
          if (!row.agentId) continue
          if (!newMap.has(row.agentId)) newMap.set(row.agentId, [])
          const list = newMap.get(row.agentId)!
          const connId = row.connectorId?.toLowerCase()
          const connSlug = row.connectorId?.split('/').pop()?.toLowerCase()
          const connName = row.connectorName?.toLowerCase()
          const iconUri = (connId && iconMap.get(connId)) ?? (connSlug && iconMap.get(connSlug)) ?? (connName && iconMap.get(connName)) ?? undefined
          const displayName = (row.connectorName ?? '').replace(/^shared_/i, '') || '?'
          // Dedupe by connectorId
          if (!list.some((x) => x.connectorId === (row.connectorId ?? displayName))) {
            list.push({ connectorId: row.connectorId ?? displayName, connectorName: displayName, iconUri })
          }
        }
      })
    ).then(() => {
      if (cancelled) return
      setAgentConnectors(new Map(newMap))
      setConnectorFailures(failures)
    })
    return () => { cancelled = true }
  }, [agents])

  // Derived stats. Agents whose Dataverse record could not be read are counted
  // as unknown rather than folded into Active/Inactive, Classic/Modern, or zero conversations.
  const totalAgents = agents.length
  const activeCount = agents.filter((a) => a.statecode === 0).length
  const unknownStateCount = agents.filter((a) => a.statecode == null).length
  const classicCount = agents.filter((a) => a.isCLIAgent === false).length
  const modernCount = agents.filter((a) => a.isCLIAgent === true).length
  const unknownGenerationCount = agents.filter((a) => a.isCLIAgent == null).length
  const conversations30d = agents.reduce((s, a) => s + (a.transcriptCount30d ?? 0), 0)
  const conversationsUnavailableCount = agents.filter((a) => a.transcriptCount30d == null).length
  const conversationsLowerBound = agents.some((a) => a.transcriptCountTruncated === true)
  // Zeros would read as real counts before data exists or after a failed first load.
  const statsUnavailable = agents.length === 0 && (loading || Boolean(error))

  // Daily conversation counts for the last 7 days, summed from each agent's transcripts.
  const sparkData = useMemo(() => {
    const bins = new Array<number>(7).fill(0)
    let hasData = false
    for (const a of agents) {
      if (!Array.isArray(a.transcriptsByDay)) continue
      hasData = true
      a.transcriptsByDay.slice(-7).forEach((v, i) => { bins[i] += v ?? 0 })
    }
    return hasData ? bins : []
  }, [agents])
  const agentIssues = useMemo(() => describeAgentListIssues(meta), [meta])

  // Unique environments
  const environments = useMemo(() => {
    const map = new Map<string, string>()
    for (const a of agents) {
      if (a.environmentId && !map.has(a.environmentId)) {
        map.set(a.environmentId, a.environmentDisplayName || a.environmentId)
      }
    }
    return Array.from(map.entries())
  }, [agents])

  // Filter + search
  const filtered = useMemo(() => {
    let list = [...agents]
    if (selectedEnv !== 'all') list = list.filter((a) => a.environmentId === selectedEnv)
    if (filter === 'active') list = list.filter((a) => a.statecode === 0)
    if (agentTypeFilter === 'classic') list = list.filter((a) => a.isCLIAgent === false)
    if (agentTypeFilter === 'modern') list = list.filter((a) => a.isCLIAgent === true)
    if (search.trim()) {
      const q = search.toLowerCase()
      list = list.filter(
        (a) =>
          a.name.toLowerCase().includes(q) ||
          (a.schemaname ?? '').toLowerCase().includes(q) ||
          (a.description ?? '').toLowerCase().includes(q)
      )
    }
    return list.sort((a, b) => Date.parse(b.modifiedon) - Date.parse(a.modifiedon))
  }, [agents, selectedEnv, filter, agentTypeFilter, search])

  const hasActiveFilters = search.trim() !== '' || filter !== 'all' || agentTypeFilter !== 'all' || selectedEnv !== 'all'
  function clearFilters() {
    setSearch('')
    setFilter('all')
    setAgentTypeFilter('all')
    setSelectedEnv('all')
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Copilot Studio"
        title="Copilot Studio Agents"
        description="Monitor all accessible agents across Power Platform environments."
        icon={CpuChipIcon}
        accent="teal"
        updatedAt={fetchedAt ? new Date(fetchedAt) : loadedAt}
        stale={Boolean(error) && agents.length > 0}
        onRefresh={() => void fetchAgents(true)}
        refreshing={loading}
        actions={
          <Link href="/power-platform/copilot-studio/agent-request" className="portal-btn portal-btn-primary">
            Request a modern agent
          </Link>
        }
      />

      {/* Incomplete-data banner: names every source that failed instead of showing partial counts as complete. */}
      {!loading && !error && agentIssues.length > 0 && (
        <div role="status" className="portal-severity-surface portal-severity-warning p-4 text-sm">
          <p className="font-medium">Some agent data could not be loaded</p>
          <ul className="mt-1 list-disc pl-5 space-y-0.5">
            {agentIssues.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </div>
      )}
      {!loading && !error && connectorFailures > 0 && (
        <div role="status" className="portal-severity-surface portal-severity-warning p-3 text-xs">
          Connector details could not be fully loaded for {connectorFailures} environment{connectorFailures === 1 ? '' : 's'}, so some agents may show fewer connectors than they use.
        </div>
      )}

      {/* Summary stat pills */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[
          { label: 'Total agents', value: totalAgents },
          { label: 'Active', value: activeCount, note: unknownStateCount > 0 ? `${unknownStateCount} unknown` : undefined },
          { label: 'Classic', value: classicCount },
          { label: 'Modern', value: modernCount, note: unknownGenerationCount > 0 ? `${unknownGenerationCount} unknown` : undefined },
          {
            label: 'Conversations · 30d',
            value: conversationsLowerBound ? `${conversations30d.toLocaleString()}+` : conversations30d,
            note: conversationsUnavailableCount > 0 ? `${conversationsUnavailableCount} agent${conversationsUnavailableCount === 1 ? '' : 's'} unavailable` : undefined,
            extra: sparkData.length > 0 ? <Sparkline data={sparkData} /> : undefined,
          },
        ].map(({ label, value, note, extra }) => (
          <div key={label} className="portal-card border rounded-xl px-4 py-3 flex flex-col gap-1">
            <div className="flex items-end gap-2">
              <span className="text-2xl font-bold text-(--portal-standard-text)">{statsUnavailable ? '—' : value.toLocaleString()}</span>
              {extra}
            </div>
            <span className="text-xs text-(--portal-standard-muted)">{label}</span>
            {note && <span className="text-[11px] text-[color:var(--portal-severity-warning-text)]">{note}</span>}
          </div>
        ))}
      </div>

      {/* Filter / search bar */}
      <div role="search" className="portal-card border rounded-xl px-4 py-3 flex flex-col sm:flex-row gap-3 items-start sm:items-center">
        <div className="relative flex-1 min-w-0 max-w-xs">
          <MagnifyingGlassIcon aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-(--portal-standard-muted)" />
          <input
            aria-label="Search agents"
            type="search"
            placeholder="Search agents…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 rounded-lg text-sm bg-(--portal-standard-panel) border border-(--portal-standard-border) text-(--portal-standard-text) placeholder:text-(--portal-standard-muted) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
          />
        </div>
        <div role="group" aria-label="Agent status" className="flex rounded-lg border border-(--portal-standard-border) overflow-hidden text-sm">
          {(['all', 'active'] as FilterMode[]).map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={`px-4 py-1.5 capitalize border-r last:border-r-0 border-(--portal-standard-border) transition ${
                filter === f
                  ? 'bg-(--portal-standard-action) text-white'
                  : 'bg-(--portal-standard-panel) text-(--portal-standard-muted) hover:bg-(--portal-standard-border)/30'
              }`}
            >
              {f}
            </button>
          ))}
        </div>
        <select
          aria-label="Agent type"
          value={agentTypeFilter}
          onChange={(e) => setAgentTypeFilter(e.target.value as AgentTypeFilter)}
          className="text-sm px-3 py-1.5 rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
        >
          <option value="all">All agent types</option>
          <option value="classic">Classic agents</option>
          <option value="modern">Modern agents</option>
        </select>
        {environments.length > 1 && (
          <select
            aria-label="Filter agents by environment"
            value={selectedEnv}
            onChange={(e) => setSelectedEnv(e.target.value)}
            className="text-sm px-3 py-1.5 rounded-lg border border-(--portal-standard-border) bg-(--portal-standard-panel) text-(--portal-standard-text) focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus)"
          >
            <option value="all">All environments</option>
            {environments.map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </select>
        )}
        <span className="text-sm text-(--portal-standard-muted) sm:ml-auto" role="status">
          {statsUnavailable ? '' : `${filtered.length} agent${filtered.length !== 1 ? 's' : ''}`}
        </span>
      </div>

      {/* State: error */}
      {error && access && (
        <AccessStateNotice state={access} onRetry={() => void fetchAgents()} />
      )}
      {error && !access && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-(--portal-standard-danger-text)/30 bg-(--portal-standard-danger-bg) p-4 text-sm text-(--portal-standard-danger-text)">
          <span>
            Could not load agents: {error}{agents.length > 0 ? ' Showing the last loaded results.' : ''}
          </span>
          <button type="button" onClick={() => void fetchAgents()} disabled={loading} className="portal-btn portal-btn-secondary portal-btn-sm">
            Try again
          </button>
        </div>
      )}

      {/* State: loading skeleton */}
      {loading && !error && (
        <div role="status" aria-label="Loading agents" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="h-36 rounded-xl animate-pulse motion-reduce:animate-none bg-(--portal-standard-surface)"
            />
          ))}
        </div>
      )}

      {/* State: empty */}
      {!loading && !error && filtered.length === 0 && (
        <EmptyState
          title="No agents found"
          description={
            agents.length === 0
              ? 'No Copilot Studio agents are accessible with your account.'
              : 'No agents match the current search and filters. Clear them to see all agents.'
          }
          action={agents.length > 0 && hasActiveFilters ? { label: 'Clear filters', onClick: clearFilters } : undefined}
        />
      )}

      {/* Agent grid */}
      {!loading && filtered.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((agent) => {
            const key = `${agent.environmentId}:${agent.botid}`
            const liveQuarantine = quarantineLive.get(key)
            const displayAgent = liveQuarantine === undefined ? agent : { ...agent, isQuarantined: liveQuarantine }
            return (
              <div key={key} className="flex flex-col gap-2">
                <Link
                  href={`/power-platform/copilot-studio/${encodeURIComponent(agent.botid)}?instanceUrl=${encodeURIComponent(agent.instanceUrl)}&envName=${encodeURIComponent(agent.environmentDisplayName)}&agentName=${encodeURIComponent(agent.name)}&environmentId=${encodeURIComponent(agent.environmentId)}`}
                  className="flex flex-1 flex-col focus:outline-none focus:ring-2 focus:ring-(--portal-standard-focus) rounded-xl"
                >
                  <AgentCard
                    agent={displayAgent}
                    connectorIcons={agentConnectors.get(agent.botid) ?? []}
                    onAppInsights={(e) => { e.preventDefault(); setAppInsightsAgent(agent) }}
                  />
                </Link>
                {quarantineManaged.has(key) && (
                  <AgentQuarantineControl
                    botId={agent.botid}
                    environmentId={agent.environmentId}
                    agentName={agent.name}
                    environmentName={agent.environmentDisplayName}
                    labelWithAgentName
                    onStatusChange={(isQuarantined) =>
                      setQuarantineLive((prev) => new Map(prev).set(key, isQuarantined))}
                  />
                )}
              </div>
            )
          })}
        </div>
      )}
      {appInsightsAgent && (
        <AppInsightsModal
          botId={appInsightsAgent.botid}
          environmentId={appInsightsAgent.environmentId}
          agentName={appInsightsAgent.name}
          isOpen={!!appInsightsAgent}
          onClose={() => setAppInsightsAgent(null)}
        />
      )}
    </div>
  )
}
