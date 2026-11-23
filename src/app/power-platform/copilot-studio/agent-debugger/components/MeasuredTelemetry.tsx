'use client'

import { useMemo, useRef, useState } from 'react'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { fetcher } from '@/lib/apiClient'
import {
  conversationSpanWindow,
  correlateTelemetry,
  type ConversationSpan,
} from '@/lib/copilot-studio/debugger/telemetry'
import type { DebugReport } from '@/lib/copilot-studio/debugger/types'
import { formatDateTime, formatDuration } from './format'

export interface TelemetryScope {
  botId: string
  environmentId: string
}

interface SpansResponse {
  spans: ConversationSpan[]
  capped: boolean
  sampled: boolean
  partialAccess?: { deniedTables: string[] }
}

type State =
  | { status: 'idle' }
  | { status: 'loading'; message: string }
  | { status: 'unavailable'; message: string }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: SpansResponse; resourceName: string }

function outcome(span: ConversationSpan): string {
  if (span.succeeded === false) return `Failed${span.errorType ? ` (${span.errorType})` : ''}`
  if (span.succeeded === true) return 'Succeeded'
  return 'Not reported'
}

type TraceTool = ReturnType<typeof correlateTelemetry>[number]['tools'][number]

function buildToolColumns(
  turnIndex: number | undefined,
  onSelectStep: (turnIndex: number, stepId: string) => void,
): DataTableColumn<TraceTool>[] {
  return [
    { key: 'toolName', header: 'Tool', rowHeader: true, className: 'font-normal break-all', cell: (tool) => tool.toolName ?? '(unnamed tool)' },
    { key: 'toolType', header: 'Type', cell: (tool) => tool.toolType ?? 'Not reported' },
    { key: 'outcome', header: 'Outcome', cell: (tool) => outcome(tool) },
    { key: 'resultCode', header: 'Result code', cell: (tool) => tool.resultCode ?? 'Not reported' },
    {
      key: 'durationMs',
      header: 'Measured duration',
      numeric: true,
      cell: (tool) => formatDuration(tool.durationMs),
      exportValue: (tool) => tool.durationMs,
    },
    {
      key: 'matchedStep',
      header: 'Likely transcript step',
      cell: (tool) =>
        tool.matchedStepId && turnIndex !== undefined ? (
          <button
            type="button"
            className="text-left underline underline-offset-2"
            onClick={() => onSelectStep(turnIndex, tool.matchedStepId as string)}
          >
            {tool.matchedStepName}
          </button>
        ) : (
          'No name match'
        ),
      exportValue: (tool) => tool.matchedStepName,
    },
  ]
}

export default function MeasuredTelemetry({
  report,
  scope,
  onSelectStep,
}: {
  report: DebugReport
  scope: TelemetryScope | null
  onSelectStep: (turnIndex: number, stepId: string) => void
}) {
  const [state, setState] = useState<State>({ status: 'idle' })
  const request = useRef(0)
  const conversationId = report.conversation.conversationId
  const spanWindow = conversationSpanWindow(report.conversation.startedAt, report.conversation.endedAt)

  const traces = useMemo(
    () => (state.status === 'ready' ? correlateTelemetry(state.data.spans, report.turns) : []),
    [state, report.turns],
  )

  const blocked = !scope
    ? 'Telemetry correlation needs a Dataverse transcript from a known environment. It is not available for uploaded files.'
    : !conversationId
      ? 'This transcript does not record a conversation ID, so its spans cannot be found.'
      : !spanWindow
        ? 'This transcript does not record timestamps, so there is no time window to search.'
        : null

  const load = async () => {
    if (!scope || !conversationId || !spanWindow) return
    const id = ++request.current
    setState({ status: 'loading', message: 'Finding the Application Insights resource for this agent…' })
    try {
      const config = await fetcher<{
        config?: { appInsightsConnectionString?: string }
        resource?: { name: string; appId: string } | null
      }>(
        `/api/power-platform/copilot-studio/agents/${encodeURIComponent(scope.botId)}/appinsights?environmentId=${encodeURIComponent(scope.environmentId)}`,
      )
      if (id !== request.current) return
      if (!config.config?.appInsightsConnectionString?.trim()) {
        setState({ status: 'unavailable', message: 'This agent has no Application Insights connection configured, so no spans are available.' })
        return
      }
      if (!config.resource?.appId) {
        setState({ status: 'unavailable', message: 'The Application Insights resource for this agent could not be resolved. Check that you can read it in Azure.' })
        return
      }
      setState({ status: 'loading', message: 'Querying spans for this conversation…' })
      const data = await fetcher<SpansResponse>('/api/power-platform/copilot-studio/debugger/spans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId: config.resource.appId, conversationId, from: spanWindow.from, to: spanWindow.to }),
      })
      if (id !== request.current) return
      setState({ status: 'ready', data, resourceName: config.resource.name })
    } catch (error) {
      if (id !== request.current) return
      const status = (error as { status?: number })?.status
      setState({
        status: 'error',
        message: status === 403
          ? 'You do not have permission to query this Application Insights resource or its Log Analytics workspace.'
          : 'Application Insights spans could not be loaded. Try again.',
      })
    }
  }

  return (
    <div className="space-y-3">
      <p className="portal-standard-muted text-sm">
        Environment-level agent telemetry records measured durations and result codes for each agent turn and tool
        call. Spans are matched to this conversation by its conversation ID.
      </p>
      {blocked ? (
        <p className="text-sm">{blocked}</p>
      ) : (
        <button
          type="button"
          className="portal-btn portal-btn-secondary portal-btn-sm"
          disabled={state.status === 'loading'}
          onClick={() => void load()}
        >
          {state.status === 'ready' ? 'Reload spans' : 'Load Application Insights spans'}
        </button>
      )}
      {state.status === 'loading' && <p role="status" className="text-sm">{state.message}</p>}
      {state.status === 'unavailable' && <p role="status" className="text-sm">{state.message}</p>}
      {state.status === 'error' && (
        <p role="alert" className="portal-standard-status-danger block rounded-md px-3 py-2 text-sm">{state.message}</p>
      )}
      {state.status === 'ready' && (
        <div className="space-y-3">
          <p role="status" className="text-sm">
            {state.data.spans.length === 0
              ? `No spans were found for this conversation in ${state.resourceName}. Environment-level export may be off, or telemetry may still be arriving.`
              : `${state.data.spans.length} spans from ${state.resourceName} in ${traces.length} ${traces.length === 1 ? 'trace' : 'traces'}.`}
          </p>
          {(state.data.capped || state.data.sampled || state.data.partialAccess) && (
            <ul className="space-y-1" aria-label="Telemetry limitations">
              {state.data.capped && (
                <li className="portal-standard-status-warning block rounded-md px-3 py-2 text-sm">Only the first 500 spans are shown.</li>
              )}
              {state.data.sampled && (
                <li className="portal-standard-status-warning block rounded-md px-3 py-2 text-sm">
                  Sampling is active, so some spans for this conversation may be missing.
                </li>
              )}
              {state.data.partialAccess && (
                <li className="portal-standard-status-warning block rounded-md px-3 py-2 text-sm">
                  Access was denied to some tables ({state.data.partialAccess.deniedTables.join(', ')}), so results may be incomplete.
                </li>
              )}
            </ul>
          )}
          {traces.map((trace) => (
            <section key={trace.operationId} className="portal-card rounded-lg border p-3" aria-label={`Trace at ${formatDateTime(trace.startedAt)}`}>
              <h3 className="text-sm font-semibold">
                {trace.turnIndex !== undefined ? `Turn ${trace.turnIndex + 1}` : 'Unmatched turn'} · {formatDateTime(trace.startedAt)}
              </h3>
              <p className="portal-standard-muted text-xs">
                Agent turn {trace.invokeAgent ? `${formatDuration(trace.invokeAgent.durationMs)} · ${outcome(trace.invokeAgent)}` : 'span not recorded'}
                {trace.invokeAgent?.requestModel ? ` · model ${trace.invokeAgent.requestModel}` : ''}
              </p>
              {trace.tools.length > 0 ? (
                <div className="mt-2">
                  <DataTable
                    caption="Tool calls in this trace"
                    columns={buildToolColumns(trace.turnIndex, onSelectStep)}
                    rows={trace.tools}
                    getRowKey={(tool, index) => tool.spanId ?? `${trace.operationId}-${index}`}
                  />
                </div>
              ) : (
                <p className="mt-1 text-sm">No tool calls were recorded in this trace.</p>
              )}
            </section>
          ))}
          {traces.some((trace) => trace.tools.length > 0) && (
            <p className="portal-standard-muted text-xs">
              Likely steps are matched by comparing tool names with step names and identifiers. Confirm a match in the
              step details before relying on it.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
