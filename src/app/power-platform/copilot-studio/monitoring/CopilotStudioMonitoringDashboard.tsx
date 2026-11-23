'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowPathIcon, ChartBarIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline'
import PageHeader from '@/app/components/PageHeader'
import {
  BarChart,
  Bar,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  CartesianGrid,
  type PieLabelRenderProps,
} from 'recharts'
import { describeAgentListIssues } from '@/lib/copilot-studio/agentListIssues'
import { authenticationModeLabel, isAgentPublished } from '@/lib/copilot-studio/agentInventoryMetrics'
import type { CopilotStudioAgent, CopilotStudioAgentsMeta } from '@/types/agentAnalytics'

// ── palette (matches telemetry dashboard) ────────────────────────────────────
const CHART_COLORS = ['#0078d4', '#107c10', '#8764b8', '#0ea5e9', '#f97316', '#e11d48', '#84cc16', '#f59e0b']

function colorAt(i: number) { return CHART_COLORS[i % CHART_COLORS.length] }

const TOOLTIP_STYLE = {
  contentStyle: {
    backgroundColor: '#0f172a',
    border: '1px solid #334155',
    borderRadius: '8px',
    color: '#f1f5f9',
    fontSize: 12,
  },
  labelStyle: { color: '#94a3b8', marginBottom: 4 },
  itemStyle: { color: '#e2e8f0' },
  cursor: { fill: 'rgba(255,255,255,0.04)' },
}

const LEGEND_STYLE = { fontSize: 12, color: '#94a3b8', lineHeight: '20px' }

// ── connector row shape (from /api/power-platform/dataverse/agent-connector-report) ──
interface ConnectorRow {
  agentId: string
  connectorName: string | null
  connectorId: string | null
}

// ── custom donut label ────────────────────────────────────────────────────────
interface LabelProps {
  cx: number; cy: number; midAngle: number; innerRadius: number
  outerRadius: number; percent: number; name: string; value: number
}
function DonutLabel({ cx, cy, midAngle, innerRadius, outerRadius, percent }: PieLabelRenderProps) {
  if (percent == null || midAngle == null || percent < 0.04) return null
  const RADIAN = Math.PI / 180
  const r = innerRadius + (outerRadius - innerRadius) * 0.55
  const x = cx + r * Math.cos(-midAngle * RADIAN)
  const y = cy + r * Math.sin(-midAngle * RADIAN)
  return (
    <text
      x={x}
      y={y}
      fill="var(--portal-chart-tooltip-text)"
      stroke="var(--portal-chart-tooltip-bg)"
      strokeWidth={3}
      strokeLinejoin="round"
      paintOrder="stroke"
      textAnchor="middle"
      dominantBaseline="central"
      fontSize={11}
      fontWeight={600}
    >
      {`${(percent * 100).toFixed(0)}%`}
    </text>
  )
}

function DonutCountLabel({ cx, cy, midAngle, innerRadius, outerRadius, percent, value }: LabelProps) {
  if (percent < 0.04) return null
  const RADIAN = Math.PI / 180
  const r = innerRadius + (outerRadius - innerRadius) * 0.55
  const x = cx + r * Math.cos(-midAngle * RADIAN)
  const y = cy + r * Math.sin(-midAngle * RADIAN)
  return (
    <text x={x} y={y} fill="white" textAnchor="middle" dominantBaseline="central" fontSize={11} fontWeight={600}>
      {value.toLocaleString()}
    </text>
  )
}

// ── chart card wrapper (matches telemetry dashboard) ─────────────────────────
function ChartCard({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <div className="portal-card min-w-0 rounded-xl p-3">
      <div className="mb-2">
        <h3 className="text-sm font-semibold text-[var(--portal-standard-text)]">{title}</h3>
        {subtitle && <p className="text-xs text-[var(--portal-chart-tooltip-label)] mt-0.5">{subtitle}</p>}
      </div>
      {children}
    </div>
  )
}

function ReportSection({ title, description, className, children }: {
  title: string
  description: string
  className: string
  children: React.ReactNode
}) {
  return (
    <section aria-label={title} className="space-y-2">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h2 className="text-base font-semibold text-[var(--portal-standard-text)]">{title}</h2>
        <p className="text-xs text-[var(--portal-chart-tooltip-label)]">{description}</p>
      </div>
      <div className={className}>{children}</div>
    </section>
  )
}

// ── KPI tile (matches telemetry dashboard) ───────────────────────────────────
function KpiTile({ label, value, accent, note }: { label: string; value: number | string; accent: string; note?: string }) {
  return (
    <div className="portal-card min-w-0 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-left">
      <div className="text-xs font-medium text-[var(--portal-chart-tooltip-label)]">
        {label}
        {note && <span className="block text-[11px] font-normal text-[color:var(--portal-severity-warning-text)]">{note}</span>}
      </div>
      <div className="text-2xl font-bold tabular-nums" style={{ color: accent }}>
        {typeof value === 'number' ? value.toLocaleString() : value}
      </div>
    </div>
  )
}

interface CopilotStudioMonitoringDashboardProps {
  embedded?: boolean
}

export default function CopilotStudioMonitoringDashboard({ embedded = false }: CopilotStudioMonitoringDashboardProps) {
  const [agents, setAgents] = useState<CopilotStudioAgent[]>([])
  const [meta, setMeta] = useState<CopilotStudioAgentsMeta | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // connector rows keyed by instanceUrl
  const [connectorRows, setConnectorRows] = useState<ConnectorRow[]>([])
  const [connectorsLoading, setConnectorsLoading] = useState(false)
  // Environments whose connector report failed or was partial, out of those queried.
  const [connectorFailures, setConnectorFailures] = useState({ failed: 0, total: 0 })
  const [loadedAt, setLoadedAt] = useState<Date | null>(null)

  // ── fetch agents ────────────────────────────────────────────────────────────
  // `refresh` bypasses the server's per-caller cache so Refresh returns current data.
  const fetchAgents = useCallback(async (refresh = false) => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/power-platform/copilot-studio/agents${refresh ? '?refresh=1' : ''}`)
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null
        throw new Error(typeof body?.error === 'string' ? body.error : `HTTP ${res.status}`)
      }
      const data = await res.json() as { agents: CopilotStudioAgent[]; meta?: CopilotStudioAgentsMeta }
      setAgents(data.agents ?? [])
      setMeta(data.meta ?? null)
      setLoadedAt(new Date())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load agents')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void fetchAgents() }, [fetchAgents])

  // ── fetch connector report rows after agents load ────────────────────────
  useEffect(() => {
    if (agents.length === 0) return
    const uniqueInstances = [...new Set(agents.map((a) => a.instanceUrl).filter(Boolean))]
    if (uniqueInstances.length === 0) return
    let cancelled = false
    setConnectorsLoading(true)
    Promise.allSettled(
      uniqueInstances.map((url) =>
        fetch(`/api/power-platform/dataverse/agent-connector-report?instanceUrl=${encodeURIComponent(url)}`)
          .then((r) => {
            if (!r.ok) throw new Error(`HTTP ${r.status}`)
            return r.json() as Promise<{ rows?: ConnectorRow[]; partial?: boolean }>
          })
      )
    ).then((results) => {
      if (cancelled) return
      const rows: ConnectorRow[] = []
      let failed = 0
      for (const r of results) {
        if (r.status === 'fulfilled' && r.value?.rows) {
          rows.push(...r.value.rows)
          // A partial report still has usable rows, but its counts are a lower bound.
          if (r.value.partial === true) failed += 1
        } else {
          failed += 1
        }
      }
      setConnectorRows(rows)
      setConnectorFailures({ failed, total: results.length })
    }).finally(() => {
      if (!cancelled) setConnectorsLoading(false)
    })
    return () => { cancelled = true }
  }, [agents])

  // ── chart data computations ─────────────────────────────────────────────────
  const { agentsPerEnv, publishStatus, authTypes, connectorCounts, totalAgents, generationSplit, solutionManagement } = useMemo(() => {
    const totalAgents = agents.length

    // 1. Agents per environment
    const envMap = new Map<string, number>()
    for (const a of agents) {
      const env = a.environmentDisplayName || a.environmentId || 'Unknown'
      envMap.set(env, (envMap.get(env) ?? 0) + 1)
    }
    const sorted = [...envMap.entries()].sort((a, b) => b[1] - a[1])
    const TOP = 8
    const top = sorted.slice(0, TOP)
    const rest = sorted.slice(TOP).reduce((s, [, v]) => s + v, 0)
    const agentsPerEnv = [
      ...top.map(([name, value]) => ({ name, value })),
      ...(rest > 0 ? [{ name: 'Other', value: rest }] : []),
    ]

    // 2. Published vs Unpublished (rule and field choice: see isAgentPublished).
    let published = 0
    let unpublished = 0
    for (const a of agents) {
      if (isAgentPublished(a)) published++
      else unpublished++
    }
    const publishStatus = [
      { name: 'Published', value: published, color: '#107c10' },
      { name: 'Unpublished', value: unpublished, color: '#475569' },
    ].filter((d) => d.value > 0)

    // 3. Authentication types. A null mode is reported as Unknown, not Unspecified.
    const authMap = new Map<string, number>()
    for (const a of agents) {
      const label = authenticationModeLabel(a.authenticationmode)
      authMap.set(label, (authMap.get(label) ?? 0) + 1)
    }
    const authTypes = [...authMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, value]) => ({ name, value }))

    // 4. Connector usage — top 10 by agent count (de-duped per agent)
    // count distinct agents per connector
    const connAgentMap = new Map<string, Set<string>>()
    for (const row of connectorRows) {
      const label = (row.connectorName ?? '').replace(/^shared_/i, '') || row.connectorId || 'Unknown'
      if (!connAgentMap.has(label)) connAgentMap.set(label, new Set())
      if (row.agentId) connAgentMap.get(label)!.add(row.agentId)
    }
    const connectorCounts = [...connAgentMap.entries()]
      .map(([name, agents]) => ({ name, value: agents.size }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 12)

    // 5. Agent generation — inventory `isCLIAgent`: true = Modern, false = Classic.
    // null means inventory enrichment was unavailable, so it is reported separately
    // rather than silently folded into Classic.
    const generationSplit = [
      { name: 'Modern', value: agents.filter((a) => a.isCLIAgent === true).length },
      { name: 'Classic', value: agents.filter((a) => a.isCLIAgent === false).length },
      { name: 'Unknown', value: agents.filter((a) => a.isCLIAgent == null).length },
    ].filter((d) => d.value > 0)

    const solutionManagement = [
      { name: 'Managed', value: agents.filter((a) => a.ismanaged === true).length, color: 'var(--portal-chart-blue)' },
      { name: 'Unmanaged', value: agents.filter((a) => a.ismanaged === false).length, color: 'var(--portal-chart-purple)' },
      { name: 'Unknown', value: agents.filter((a) => a.ismanaged == null).length, color: 'var(--portal-chart-axis)' },
    ].filter((d) => d.value > 0)

    return { agentsPerEnv, publishStatus, authTypes, connectorCounts, totalAgents, generationSplit, solutionManagement }
  }, [agents, connectorRows])

  const agentIssues = useMemo(() => describeAgentListIssues(meta), [meta])
  const unknownStateCount = agents.filter((a) => a.statecode == null).length

  // ── render ──────────────────────────────────────────────────────────────────
  const header = embedded ? (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold text-(--portal-standard-text)">Inventory &amp; governance reports</h2>
        <p className="text-sm text-(--portal-standard-muted) mt-0.5">
          Agent distribution, publishing state, solution management, authentication modes, and connector usage.
        </p>
      </div>
      <button
        type="button"
        onClick={() => void fetchAgents(true)}
        disabled={loading}
        className="portal-btn portal-btn-secondary shrink-0 inline-flex items-center gap-2"
      >
        <ArrowPathIcon aria-hidden="true" className={`w-4 h-4 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`} />
        {loading ? 'Refreshing…' : 'Refresh'}
      </button>
    </div>
  ) : (
    <PageHeader
      title="Copilot Studio Monitoring"
      description="Agent health and distribution across all environments."
      icon={ChartBarIcon}
      accent="teal"
      className="mb-0!"
      freshnessPlacement="actions"
      updatedAt={loadedAt}
      onRefresh={() => void fetchAgents(true)}
      refreshing={loading}
    />
  )

  if (loading) {
    return (
      <div className="space-y-4">
        {header}
        <div role="status" className="portal-card rounded-xl p-12 flex items-center justify-center gap-3 text-(--portal-standard-muted) text-sm">
          <span aria-hidden="true" className="inline-block w-5 h-5 border-2 border-(--portal-standard-info-text) border-t-transparent rounded-full animate-spin motion-reduce:animate-none" />
          <span>Loading agent data…</span>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="space-y-4">
        {header}
        <div role="alert" className="portal-card rounded-xl p-6 flex flex-col gap-3">
          <div className="flex items-start gap-2 text-(--portal-standard-danger-text)">
            <ExclamationTriangleIcon aria-hidden="true" className="w-5 h-5 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-sm">Failed to load agents</p>
              <p className="text-xs text-(--portal-standard-danger-text)/80 mt-1 break-all">{error}</p>
            </div>
          </div>
          <button type="button" onClick={() => void fetchAgents(true)} className="portal-btn portal-btn-secondary self-start">
            Retry
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {header}

      {connectorFailures.failed > 0 && !connectorsLoading && (
        <p role="status" className="rounded-lg border border-(--portal-standard-warning-text)/30 bg-(--portal-standard-warning-bg) px-3 py-2 text-xs text-(--portal-standard-warning-text)">
          Connector data could not be fully read for {connectorFailures.failed} of {connectorFailures.total} environment{connectorFailures.total === 1 ? '' : 's'}. The connector chart is incomplete.
        </p>
      )}

      {/* Incomplete-data banners: partial counts are never presented as complete. */}
      {agentIssues.length > 0 && (
        <div role="status" className="portal-severity-surface portal-severity-warning p-3 text-sm">
          <p className="font-medium">Some agent data could not be loaded</p>
          <ul className="mt-1 list-disc pl-5 space-y-0.5 text-xs">
            {agentIssues.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </div>
      )}

      {/* KPI tiles */}
      <ReportSection
        title="Overview"
        description="Agent counts across all selected environments"
        className="grid grid-cols-2 sm:grid-cols-4 gap-2"
      >
        <KpiTile label="Total Agents" value={totalAgents} accent="#0078d4" />
        <KpiTile
          label="Active"
          value={agents.filter((a) => a.statecode === 0).length}
          note={unknownStateCount > 0 ? `${unknownStateCount} unknown` : undefined}
          accent="#107c10"
        />
        <KpiTile
          label="Published"
          value={publishStatus.find((d) => d.name === 'Published')?.value ?? 0}
          accent="#0ea5e9"
        />
        <KpiTile
          label="Environments"
          value={new Set(agents.map((a) => a.environmentId)).size}
          accent="#f59e0b"
        />
      </ReportSection>

      {/* Distribution donuts */}
      <ReportSection
        title="Distribution"
        description="Where agents live, publishing state, generation, and solution management"
        className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3"
      >
        {/* Donut: agents per environment */}
        <ChartCard
          title="Agents per Environment"
          subtitle={`${agentsPerEnv.length} environment${agentsPerEnv.length !== 1 ? 's' : ''}`}
        >
          {agentsPerEnv.length === 0 ? (
            <div className="h-[220px] flex items-center justify-center text-(--portal-standard-muted) text-sm">No data</div>
          ) : (
            <>
              <ResponsiveContainer width="100%" height={160}>
                <PieChart margin={{ top: 4, right: 8, bottom: 4, left: 8 }}>
                  <Pie
                    data={agentsPerEnv}
                    cx="50%"
                    cy="50%"
                    innerRadius={45}
                    outerRadius={75}
                    paddingAngle={2}
                    dataKey="value"
                    labelLine={false}
                    label={DonutCountLabel as any}
                  >
                    {agentsPerEnv.map((_, i) => (
                      <Cell key={i} fill={colorAt(i)} />
                    ))}
                  </Pie>
                  <Tooltip {...TOOLTIP_STYLE} formatter={(v) => [v ?? 0, '']} />
                </PieChart>
              </ResponsiveContainer>
              {/* Keep long legends in document flow instead of over the fixed-height plot. */}
              <ul aria-label="Agents per environment" className="mt-2 flex flex-wrap justify-center gap-x-3 gap-y-1 text-xs text-[var(--portal-chart-tooltip-label)]">
                {agentsPerEnv.map((environment, index) => (
                  <li key={environment.name} className="flex min-w-0 max-w-full items-start gap-1">
                    <span aria-hidden="true" className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: colorAt(index) }} />
                    <span className="min-w-0 break-words">{environment.name} ({environment.value.toLocaleString()})</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </ChartCard>

        {/* Donut: published vs unpublished */}
        <ChartCard
          title="Published vs Unpublished"
          subtitle="Published = published at least once (last published date); Unpublished = never published"
        >
          {publishStatus.length === 0 ? (
            <div className="h-[220px] flex items-center justify-center text-(--portal-standard-muted) text-sm">No data</div>
          ) : (
            <ResponsiveContainer width="100%" height={200}>
              <PieChart margin={{ top: 4, right: 8, bottom: 12, left: 8 }}>
                <Pie
                  data={publishStatus}
                  cx="50%"
                  cy="45%"
                  innerRadius={45}
                  outerRadius={75}
                  paddingAngle={2}
                  dataKey="value"
                  labelLine={false}
                  label={DonutLabel as any}
                >
                  {publishStatus.map((d) => (
                    <Cell key={d.name} fill={d.color} />
                  ))}
                </Pie>
                <Tooltip {...TOOLTIP_STYLE} formatter={(v) => [v ?? 0, '']} />
                <Legend iconType="circle" iconSize={8} verticalAlign="bottom" wrapperStyle={LEGEND_STYLE} />
              </PieChart>
            </ResponsiveContainer>
          )}
        </ChartCard>

        {/* Donut: agent generation (Modern vs Classic) */}
        <ChartCard
          title="Agent Generation"
          subtitle="Modern vs Classic, from inventory isCLIAgent"
        >
          {generationSplit.length === 0 ? (
            <div className="h-[220px] flex items-center justify-center text-(--portal-standard-muted) text-sm">No data</div>
          ) : (
            <ResponsiveContainer width="100%" height={200}>
              <PieChart margin={{ top: 4, right: 8, bottom: 12, left: 8 }}>
                <Pie
                  data={generationSplit}
                  cx="50%"
                  cy="45%"
                  innerRadius={45}
                  outerRadius={75}
                  paddingAngle={2}
                  dataKey="value"
                  labelLine={false}
                  label={DonutLabel as any}
                >
                  {generationSplit.map((d) => (
                    <Cell
                      key={d.name}
                      fill={d.name === 'Modern' ? '#8b5cf6' : d.name === 'Classic' ? '#475569' : '#94a3b8'}
                    />
                  ))}
                </Pie>
                <Tooltip {...TOOLTIP_STYLE} formatter={(v) => [v ?? 0, '']} />
                <Legend iconType="circle" iconSize={8} verticalAlign="bottom" wrapperStyle={LEGEND_STYLE} />
              </PieChart>
            </ResponsiveContainer>
          )}
        </ChartCard>

        <ChartCard
          title="Solution Management"
          subtitle="Managed vs unmanaged solution components"
        >
          {solutionManagement.length === 0 ? (
            <div className="h-[220px] flex items-center justify-center text-[var(--portal-chart-axis)] text-sm">No data</div>
          ) : (
            <>
              <ResponsiveContainer width="100%" height={160}>
                <PieChart margin={{ top: 4, right: 8, bottom: 4, left: 8 }}>
                  <Pie
                    data={solutionManagement}
                    cx="50%"
                    cy="50%"
                    innerRadius={45}
                    outerRadius={75}
                    paddingAngle={2}
                    dataKey="value"
                    labelLine={false}
                    label={DonutLabel}
                    isAnimationActive={false}
                  >
                    {solutionManagement.map((d) => (
                      <Cell key={d.name} fill={d.color} />
                    ))}
                  </Pie>
                  <Tooltip {...TOOLTIP_STYLE} formatter={(v) => [v ?? 0, 'Agents']} />
                </PieChart>
              </ResponsiveContainer>
              <ul aria-label="Solution management counts" className="mt-2 flex flex-wrap justify-center gap-x-3 gap-y-1 text-xs text-[var(--portal-chart-tooltip-label)]">
                {solutionManagement.map((d) => (
                  <li key={d.name} className="flex items-center gap-1">
                    <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: d.color }} />
                    <span>{d.name} ({d.value.toLocaleString()})</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </ChartCard>
      </ReportSection>

      {/* Authentication + Connector bars */}
      <ReportSection
        title="Authentication & Connectors"
        description="Auth mode distribution and top connectors in use"
        className="grid grid-cols-1 lg:grid-cols-2 gap-3"
      >
        {/* Bar: authentication types */}
        <ChartCard
          title="Authentication types"
          subtitle="Count of agents per authentication mode"
        >
          {authTypes.length === 0 ? (
            <div className="h-[240px] flex items-center justify-center text-(--portal-standard-muted) text-sm">No data</div>
          ) : (
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={authTypes} margin={{ top: 4, right: 12, bottom: 40, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
                <XAxis
                  dataKey="name"
                  tick={{ fontSize: 11, fill: '#94a3b8' }}
                  angle={-30}
                  textAnchor="end"
                  interval={0}
                />
                <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} allowDecimals={false} width={40} />
                <Tooltip {...TOOLTIP_STYLE} />
                <Bar dataKey="value" name="Agents" radius={[4, 4, 0, 0]}>
                  {authTypes.map((_, i) => (
                    <Cell key={i} fill={colorAt(i + 2)} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
        </ChartCard>

        {/* Bar: agents by connector */}
        <ChartCard
          title="Agents by connector"
          subtitle={connectorsLoading
            ? 'Loading connector data…'
            : connectorFailures.failed > 0
              ? `Top ${connectorCounts.length} connectors by agent count. Incomplete: ${connectorFailures.failed} of ${connectorFailures.total} environments could not be fully read.`
              : `Top ${connectorCounts.length} connectors by agent count`}
        >
          {connectorsLoading ? (
            <div className="h-[240px] flex items-center justify-center gap-2 text-(--portal-standard-muted)">
              <span className="inline-block w-5 h-5 border-2 border-(--portal-standard-info-text) border-t-transparent rounded-full animate-spin" />
              <span className="text-sm">Fetching connector data…</span>
            </div>
          ) : connectorCounts.length === 0 ? (
            <div className="h-[240px] flex items-center justify-center text-(--portal-standard-muted) text-sm">No connector data available</div>
          ) : (
            <ResponsiveContainer width="100%" height={240}>
              <BarChart
                data={connectorCounts}
                layout="vertical"
                margin={{ top: 4, right: 20, bottom: 4, left: 120 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" horizontal={false} />
                <XAxis type="number" tick={{ fontSize: 11, fill: '#94a3b8' }} allowDecimals={false} />
                <YAxis
                  type="category"
                  dataKey="name"
                  tick={{ fontSize: 10, fill: '#94a3b8' }}
                  width={120}
                  tickFormatter={(v: string) => v.length > 18 ? v.slice(0, 17) + '…' : v}
                />
                <Tooltip {...TOOLTIP_STYLE} />
                <Bar dataKey="value" name="Agents" radius={[0, 4, 4, 0]}>
                  {connectorCounts.map((_, i) => (
                    <Cell key={i} fill={colorAt(i)} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
        </ChartCard>
      </ReportSection>
    </div>
  )
}
