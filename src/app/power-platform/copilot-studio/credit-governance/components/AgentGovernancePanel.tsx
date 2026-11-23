'use client'

import { useEffect, useState } from 'react'

import { agentGenerationFrom } from '@/components/AgentGenerationBadge'
import { useConfirm } from '@/components/ui/use-confirm'
import { describeAgentListIssues } from '@/lib/copilot-studio/agentListIssues'
import type { CopilotStudioAgentsMeta } from '@/types/agentAnalytics'

import { environmentIdFor, readError, type Agent, type Environment } from '../governance'
import AgentConsumptionPanel from './AgentConsumptionPanel'
import AgentLimitPanel from './AgentLimitPanel'

export default function AgentGovernancePanel({ environment, onDirtyChange, onSavingChange }: {
  environment: Environment
  onDirtyChange: (dirty: boolean) => void
  onSavingChange: (saving: boolean) => void
}) {
  const id = environmentIdFor(environment)
  const confirm = useConfirm()
  const [agents, setAgents] = useState<Agent[]>([])
  const [agentId, setAgentId] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [warning, setWarning] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [consumptionRevision, setConsumptionRevision] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const agent = agents.find((item) => item.botid === agentId) ?? null

  useEffect(() => { onDirtyChange(dirty) }, [dirty, onDirtyChange])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    async function load() {
      try {
        const response = await fetch('/api/power-platform/copilot-studio/agents', { signal: controller.signal })
        if (!response.ok) throw new Error(await readError(response))
        const body = await response.json() as { agents: Agent[]; meta?: CopilotStudioAgentsMeta }
        if (controller.signal.aborted) return
        const scoped = body.agents.filter((item) => item.environmentId === id)
        setAgents(scoped)
        setAgentId((current) => scoped.some((item) => item.botid === current) ? current : '')
        // Issues tied to another environment do not affect this picker.
        const relevant = body.meta?.issues.filter((issue) => !issue.environmentId || issue.environmentId === id) ?? []
        const lines = describeAgentListIssues(relevant.length > 0 ? { complete: false, issues: relevant } : null)
        setWarning(lines.length > 0 ? `Agent inventory is incomplete. ${lines.join(' ')}` : null)
      } catch (cause) {
        if (controller.signal.aborted) return
        setAgents([])
        setError(cause instanceof Error ? cause.message : 'Unable to load agents. Retry the inventory request.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [id, revision])

  return (
    <div className="space-y-5">
      <section className="portal-card rounded-xl border p-4 sm:p-5" aria-labelledby="agent-selection">
        <div className="grid items-end gap-4 lg:grid-cols-2">
          <div className="min-w-0">
            <h2 id="agent-selection" className="text-xl font-semibold">Agent usage & limits</h2>
            <p className="mt-1 text-sm leading-6">Classic and Modern Copilot Studio agents in <strong className="break-words">{environment.properties?.displayName ?? id}</strong>.</p>
          </div>
        <label className="block min-w-0 text-sm font-medium">
          Harness agent
          <select className="portal-input mt-2 min-h-11 w-full px-3 py-2" value={agentId} disabled={loading || saving}
            onChange={async (event) => {
              const nextId = event.target.value
              if (dirty && !await confirm({ title: 'Discard agent limit draft?', description: 'Switching agents discards the unsaved limit settings.', confirmText: 'Discard draft' })) return
              setDirty(false)
              setAgentId(nextId)
            }}>
            <option value="">{loading ? 'Loading agents…' : 'Choose a harness agent'}</option>
            {agents.map((item) => (
              <option key={item.botid} value={item.botid}>
                {item.name} ({agentGenerationFrom(item.isCLIAgent) ?? 'Type unknown'})
              </option>
            ))}
          </select>
        </label>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 text-sm">{agent ? `Owner: ${agent.ownerDisplayName ?? 'Not reported'}` : 'Agent limits do not cap aggregate environment consumption.'}</p>
          <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" disabled={loading || dirty || saving}
            onClick={() => setRevision((value) => value + 1)}>Reload agents</button>
        </div>
        {error && <p className="mt-4 text-sm" role="alert">{error}</p>}
        {warning && <p className="mt-4 text-sm" role="status">{warning}</p>}
        {!loading && !error && agents.length === 0 && <p className="mt-3 text-sm" role="status">No Copilot Studio agents were returned for this environment. Try another environment.</p>}
        {agent && <p className="mt-2 break-words text-xs">Agent ID: {agent.botid}</p>}
      </section>
      {agent ? (
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <AgentConsumptionPanel key={`consumption:${id}:${agent.botid}`} agent={agent} revision={consumptionRevision} />
          <AgentLimitPanel key={`limits:${id}:${agent.botid}`} agent={agent} onDirtyChange={setDirty}
            onSavingChange={(value) => { setSaving(value); onSavingChange(value) }}
            onSaved={() => setConsumptionRevision((value) => value + 1)} />
        </div>
      ) : !loading && !error && agents.length > 0 && (
        <p className="px-2 py-6 text-sm">Choose an agent to view reported consumption alongside its monthly limit controls.</p>
      )}
    </div>
  )
}
