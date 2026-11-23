'use client'

import { useState } from 'react'
import { DataTable, type DataTableColumn } from '@/components/ui/data-table'
import { flattenSteps } from '@/lib/copilot-studio/debugger/timeline'
import type { DebugStep, DebugTimelineSummary, DebugTurn } from '@/lib/copilot-studio/debugger/types'
import { formatDuration, STEP_KIND_LABELS, STEP_STATUS_LABELS } from './format'

function depthOf(step: DebugStep, byId: Map<string, DebugStep>): number {
  let depth = 0
  let parentId = step.parentId
  while (parentId && depth < 10) {
    depth += 1
    parentId = byId.get(parentId)?.parentId
  }
  return depth
}

function turnLabel(turn: DebugTurn): string {
  const text = turn.userMessage?.text.trim()
  if (!text) return `Turn ${turn.index + 1} (no user message)`
  return `Turn ${turn.index + 1}: ${text.length > 80 ? `${text.slice(0, 80)}…` : text}`
}

function buildStepColumns({
  byId,
  scale,
  slowThresholdMs,
  onSelect,
}: {
  byId: Map<string, DebugStep>
  scale: number
  slowThresholdMs: number
  onSelect: (stepId: string) => void
}): DataTableColumn<DebugStep>[] {
  return [
    {
      key: 'name',
      header: 'Step',
      rowHeader: true,
      className: 'font-normal',
      cell: (step) => (
        <button
          type="button"
          onClick={() => onSelect(step.id)}
          className="text-left break-words underline underline-offset-2"
          style={{ paddingLeft: `${depthOf(step, byId)}rem` }}
        >
          {step.name}
        </button>
      ),
      exportValue: (step) => step.name,
    },
    { key: 'kind', header: 'Type', cell: (step) => STEP_KIND_LABELS[step.kind] },
    {
      key: 'status',
      header: 'Status',
      cell: (step) => {
        const slow = step.durationMs !== undefined && step.durationMs > slowThresholdMs
        return `${STEP_STATUS_LABELS[step.status]}${slow ? ' · Slow' : ''}`
      },
    },
    {
      key: 'duration',
      header: 'Duration',
      numeric: true,
      cell: (step) => formatDuration(step.durationMs, step.durationPrecisionMs),
      exportValue: (step) => step.durationMs,
    },
    {
      key: 'relativeDuration',
      header: 'Relative duration',
      headerVisuallyHidden: true,
      exportable: false,
      width: '33%',
      cell: (step) => {
        const width = step.durationMs !== undefined ? Math.max(1, (step.durationMs / scale) * 100) : 0
        return (
          <div aria-hidden="true" className="h-2 w-full rounded bg-[var(--portal-standard-border)] forced-colors:border forced-colors:border-[CanvasText]">
            <div
              className={`h-2 rounded forced-colors:bg-[CanvasText] ${
                step.status === 'failed'
                  ? 'bg-[var(--portal-standard-danger-text)]'
                  : 'bg-[var(--portal-standard-accent)]'
              }`}
              style={{ width: `${width}%` }}
            />
          </div>
        )
      },
    },
  ]
}

export default function PerformanceTimeline({
  turns,
  summary,
  onSelectStep,
}: {
  turns: DebugTurn[]
  summary: DebugTimelineSummary
  onSelectStep: (turnIndex: number, stepId: string) => void
}) {
  const turnsWithSteps = turns.filter((turn) => turn.stats.stepCount > 0)
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set(turnsWithSteps.slice(0, 3).map((turn) => turn.index)))

  const toggle = (index: number) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })

  if (turnsWithSteps.length === 0) {
    return <p className="text-sm">No orchestration steps were recorded in this conversation.</p>
  }

  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div className="portal-tile p-3">
          <dt className="portal-standard-muted text-xs">Total steps</dt>
          <dd className="text-lg font-semibold">{summary.totalSteps}</dd>
        </div>
        <div className="portal-tile p-3">
          <dt className="portal-standard-muted text-xs">Failed steps</dt>
          <dd className="text-lg font-semibold">{summary.failedCount}</dd>
        </div>
        <div className="portal-tile p-3">
          <dt className="portal-standard-muted text-xs">Slower than {formatDuration(summary.slowStepThresholdMs)}</dt>
          <dd className="text-lg font-semibold">{summary.slowStepCount}</dd>
        </div>
        <div className="portal-tile p-3">
          <dt className="portal-standard-muted text-xs">Slowest step</dt>
          <dd className="font-semibold break-words">
            {summary.slowest ? `${summary.slowest.name} · ${formatDuration(summary.slowest.durationMs)}` : 'Not recorded'}
          </dd>
        </div>
      </dl>

      <div className="flex flex-wrap gap-2">
        <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm"
          onClick={() => setExpanded(new Set(turnsWithSteps.map((turn) => turn.index)))}>
          Expand all
        </button>
        <button type="button" className="portal-btn portal-btn-secondary portal-btn-sm" onClick={() => setExpanded(new Set())}>
          Collapse all
        </button>
      </div>

      {turnsWithSteps.map((turn) => {
        const steps = flattenSteps(turn.steps)
        const byId = new Map(steps.map((step) => [step.id, step]))
        const scale = Math.max(turn.durationMs ?? 0, ...steps.map((step) => step.durationMs ?? 0), 1)
        const isOpen = expanded.has(turn.index)
        const regionId = `timeline-turn-${turn.index}`
        return (
          <section key={turn.index} className="portal-card rounded-lg border p-3" aria-label={`Timeline for turn ${turn.index + 1}`}>
            <h3 className="text-sm font-semibold">
              <button type="button" aria-expanded={isOpen} aria-controls={regionId} onClick={() => toggle(turn.index)}
                className="w-full text-left break-words underline-offset-2 hover:underline">
                {turnLabel(turn)}
              </button>
            </h3>
            <p className="portal-standard-muted text-xs">
              {turn.stats.stepCount} {turn.stats.stepCount === 1 ? 'step' : 'steps'} · turn duration {formatDuration(turn.durationMs, 1000)}
              {turn.stats.slowest ? ` · slowest: ${turn.stats.slowest.name} (${formatDuration(turn.stats.slowest.durationMs)})` : ''}
              {turn.stats.failedCount ? ` · ${turn.stats.failedCount} failed` : ''}
            </p>
            <div id={regionId} hidden={!isOpen} className="mt-2">
              {isOpen && (
                <DataTable
                  caption={`Step durations for turn ${turn.index + 1}`}
                  columns={buildStepColumns({
                    byId,
                    scale,
                    slowThresholdMs: summary.slowStepThresholdMs,
                    onSelect: (stepId) => onSelectStep(turn.index, stepId),
                  })}
                  rows={steps}
                  getRowKey={(step) => step.id}
                />
              )}
            </div>
          </section>
        )
      })}
    </div>
  )
}
