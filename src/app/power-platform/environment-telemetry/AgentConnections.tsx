'use client'

import { useMemo, useRef, useState } from 'react'
import { InformationCircleIcon } from '@heroicons/react/24/outline'

import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { describeCaughtClientError } from '@/lib/clientApiError'
import { shortId } from '@/lib/power-platform/environment-telemetry/flows'
import {
  MAX_AGENT_SETTING_READS,
  type AgentConnectionRow,
  type AgentConnectionStatus,
  type AgentConnectionsPayload,
  type AgentSourceState,
} from '@/lib/power-platform/environment-telemetry/types'

import { FailureNotice, toFailure, type ClientFailure } from './failure'
import { ConfidenceTag, dash } from './format'

const ENDPOINT = '/api/power-platform/environment-telemetry/agent-connections'

const STATUS_LABEL: Record<AgentConnectionStatus, string> = {
  connected: 'Reports to a resource you can read',
  unresolved: 'Resource not identified',
  not_set: 'No agent-level setting',
  no_access: 'Setting not shown to you',
  not_found: 'Agent not found',
  unavailable: 'Could not be read',
  not_read: 'Not read',
}

const SOURCE_LABEL: Record<keyof AgentConnectionsPayload['sources'], string> = {
  agents: 'Agent list',
  settings: 'Agent setting',
  components: 'Resource match',
}

const SOURCE_STATE_LABEL: Record<AgentSourceState['status'], string> = {
  ok: 'Read',
  consent_required: 'Needs administrator consent',
  no_access: 'No access',
  unavailable: 'Unavailable',
}

/** Per-source status, confidence, and note, so a degraded source is visible rather than implied. */
export function AgentSourceNotes({ sources }: { sources: AgentConnectionsPayload['sources'] }) {
  return (
    <ul aria-label="Where this comes from" className="space-y-1 text-xs text-(--portal-standard-muted)">
      {(Object.keys(SOURCE_LABEL) as Array<keyof typeof SOURCE_LABEL>).map((key) => {
        const state = sources[key]
        return (
          <li key={key} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-medium text-(--portal-standard-text)">{SOURCE_LABEL[key]}</span>
            <ConfidenceTag confidence={state.confidence} />
            <span>{SOURCE_STATE_LABEL[state.status]}: {state.note}</span>
          </li>
        )
      })}
    </ul>
  )
}

interface TableProps {
  payload: AgentConnectionsPayload
  /** The resource currently queried through "Chosen by you", if any. */
  chosenId: string | null
  onChoose: (resourceId: string, name: string) => void
}

/** One row per agent: which component it reports to, and a way to query that component. */
export function AgentConnectionsTable({ payload, chosenId, onChoose }: TableProps) {
  const columns = useMemo<DataTableColumn<AgentConnectionRow>[]>(() => [
    {
      key: 'agent', header: 'Agent', rowHeader: true, sortable: true, sortValue: (row) => row.agentName,
      exportValue: (row) => row.agentName, className: 'max-w-[260px]',
      cell: (row) => <span className="block truncate" title={row.agentName}>{row.agentName}</span>,
    },
    {
      key: 'agentId', header: 'Agent ID', sortable: true, sortValue: (row) => row.agentId, exportValue: (row) => row.agentId,
      className: 'whitespace-nowrap font-mono text-xs', cell: (row) => <span title={row.agentId}>{shortId(row.agentId)}</span>,
    },
    {
      key: 'resource', header: 'Application Insights resource', sortable: true, sortValue: (row) => row.component?.name ?? '',
      exportValue: (row) => row.component?.name ?? '', className: 'max-w-[260px]',
      cell: (row) => row.component ? (
        <>
          <span className="block truncate" title={row.component.resourceId}>{row.component.name}</span>
          <ConfidenceTag confidence="undocumented" />
        </>
      ) : dash,
    },
    {
      key: 'status', header: 'Status', sortable: true, sortValue: (row) => STATUS_LABEL[row.status],
      exportValue: (row) => `${STATUS_LABEL[row.status]}${row.note ? ` - ${row.note}` : ''}`, className: 'max-w-[320px]',
      cell: (row) => (
        <>
          <span className="block">{STATUS_LABEL[row.status]}</span>
          {row.note && <span className="block text-xs text-(--portal-standard-muted) [overflow-wrap:anywhere]">{row.note}</span>}
        </>
      ),
    },
    {
      key: 'query', header: 'Query', exportable: false, headerVisuallyHidden: true,
      cell: (row) => {
        if (!row.component) return null
        const active = row.component.resourceId === chosenId
        return (
          <button
            type="button"
            className="portal-btn text-xs"
            aria-pressed={active}
            disabled={active}
            onClick={() => onChoose(row.component!.resourceId, row.component!.name)}
          >
            {active ? 'Querying this resource' : `Query ${row.component.name}`}
          </button>
        )
      },
    },
  ], [chosenId, onChoose])

  const { sources, agents, truncated } = payload
  const emptyMessage = sources.agents.status === 'ok'
    ? "No Copilot Studio agents were found in this environment's inventory."
    : 'Agents could not be listed, so there is nothing to show.'

  return (
    <DataTable
      caption="Agents and their Application Insights connection"
      columns={columns}
      rows={agents}
      getRowKey={(row) => row.agentId}
      defaultSort={{ key: 'status', direction: 'asc' }}
      exportFileName="environment-telemetry-agent-connections"
      emptyMessage={emptyMessage}
      truncation={{
        complete: !truncated,
        shownCount: agents.length,
        noun: 'agents',
        action: `The environment has more agents than the ${MAX_AGENT_SETTING_READS} read per request.`,
      }}
    />
  )
}

interface Props {
  environmentId: string
  chosenId: string | null
  onChoose: (resourceId: string, name: string) => void
}

/**
 * Read-only discovery of which agents report to which Application Insights
 * component through their own connection string. It runs only when asked, because
 * it reads each agent's setting from an undocumented endpoint.
 */
export default function AgentConnections({ environmentId, chosenId, onChoose }: Props) {
  const [data, setData] = useState<AgentConnectionsPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [failure, setFailure] = useState<ClientFailure | null>(null)
  const controller = useRef<AbortController | null>(null)

  async function load(refresh: boolean) {
    controller.current?.abort()
    const current = new AbortController()
    controller.current = current
    setLoading(true)
    setFailure(null)
    try {
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ environmentId, ...(refresh ? { refresh: true } : {}) }),
        signal: current.signal,
      })
      const body: unknown = await response.json().catch(() => null)
      if (current.signal.aborted) return
      if (!response.ok) {
        setFailure(toFailure(response.status, body, 'agent connections'))
        return
      }
      setData(body as AgentConnectionsPayload)
    } catch (error) {
      if (current.signal.aborted) return
      setFailure({ kind: 'failed', message: describeCaughtClientError(error, 'agent connections').message })
    } finally {
      if (controller.current === current) setLoading(false)
    }
  }

  const connected = data?.agents.filter((agent) => agent.status === 'connected').length ?? 0

  return (
    <section aria-labelledby="et-agent-connections" className="portal-card p-4 sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h3 id="et-agent-connections" className="text-base font-semibold text-(--portal-standard-text)">Agents with their own Application Insights connection</h3>
          <p className="mt-0.5 max-w-3xl text-xs text-(--portal-standard-muted)">
            A Copilot Studio agent can report to an Application Insights resource through its own connection string, separate from this
            environment&apos;s Data export. This reads each agent&apos;s setting from an undocumented Copilot Studio endpoint{' '}
            <ConfidenceTag confidence="undocumented" /> and matches it to a resource you can read. It shows what an agent is set to report
            to, not proof that telemetry arrives. The connection string and key stay on the server and are never shown or stored.
          </p>
        </div>
        <button
          type="button"
          className="portal-btn shrink-0 text-sm"
          disabled={loading}
          onClick={() => void load(data !== null)}
        >
          {loading ? 'Reading agent settings…' : data ? 'Read again' : 'Find agent connections'}
        </button>
      </div>

      {loading && !data && <p role="status" className="mt-3 text-sm text-(--portal-standard-muted)">Reading agent settings…</p>}
      {failure && <div className="mt-3"><FailureNotice failure={failure} onRetry={() => void load(true)} busy={loading} /></div>}

      {data && (
        <div className="mt-4 space-y-3">
          <p role="status" className="text-sm text-(--portal-standard-text)">
            {data.agents.length === 0
              ? 'No agents were read.'
              : `${connected} of ${data.agents.length} agents report to a resource you can read.`}
          </p>
          <AgentSourceNotes sources={data.sources} />
          {data.sources.agents.status === 'ok' && (
            <AgentConnectionsTable payload={data} chosenId={chosenId} onChoose={onChoose} />
          )}
          {connected > 0 && (
            <p className="flex gap-2 text-xs text-(--portal-standard-muted)">
              <InformationCircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-(--portal-standard-info-text)" aria-hidden="true" />
              <span>
                Querying a resource uses this environment&apos;s queries, which read the Data export tables (requests, dependencies, and
                exceptions). Telemetry an agent writes through its own connection string lands in other tables, so sections can be empty or
                partial. The choice applies to this view only; nothing is saved.
              </span>
            </p>
          )}
        </div>
      )}
    </section>
  )
}
