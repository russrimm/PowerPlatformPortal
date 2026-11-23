'use client'

import type { DebugStep, DebugTurn } from '@/lib/copilot-studio/debugger/types'
import { formatDuration, STEP_KIND_LABELS, STEP_STATUS_LABELS, statusClass } from './format'

function StepList({
  steps,
  turnIndex,
  selectedStepId,
  onSelectStep,
}: {
  steps: DebugStep[]
  turnIndex: number
  selectedStepId: string | null
  onSelectStep: (turnIndex: number, stepId: string) => void
}) {
  return (
    <ol className="space-y-1.5">
      {steps.map((step, index) => (
        <li key={step.id} className={step.kind === 'connectedAgent' ? 'portal-card rounded-md border p-2' : ''}>
          <button
            type="button"
            aria-pressed={selectedStepId === step.id}
            onClick={() => onSelectStep(turnIndex, step.id)}
            className={`flex w-full flex-wrap items-center gap-2 rounded-md border px-2 py-1.5 text-left text-sm ${
              selectedStepId === step.id ? 'portal-tile-selected' : 'portal-tile'
            }`}
          >
            <span className="portal-standard-muted text-xs">{index + 1}.</span>
            <span className="min-w-0 flex-1 font-medium break-words">{step.name}</span>
            <span className="portal-badge portal-badge-neutral text-xs">{STEP_KIND_LABELS[step.kind]}</span>
            <span className={`portal-standard-status text-xs ${statusClass(step.status)}`}>{STEP_STATUS_LABELS[step.status]}</span>
            <span className="text-xs tabular-nums">{formatDuration(step.durationMs, step.durationPrecisionMs)}</span>
          </button>
          {step.children.length > 0 && (
            <div className="mt-1.5 border-l-2 border-[var(--portal-standard-border)] pl-3">
              <p className="portal-standard-muted mb-1 text-xs">Steps run by {step.name}</p>
              <StepList steps={step.children} turnIndex={turnIndex} selectedStepId={selectedStepId} onSelectStep={onSelectStep} />
            </div>
          )}
        </li>
      ))}
    </ol>
  )
}

export default function ExecutionPath({
  turns,
  selectedStepId,
  onSelectTurn,
  onSelectStep,
}: {
  turns: DebugTurn[]
  selectedStepId: string | null
  onSelectTurn: (turnIndex: number) => void
  onSelectStep: (turnIndex: number, stepId: string) => void
}) {
  const withSteps = turns.filter((turn) => turn.steps.length > 0 || turn.topics.length > 0)
  if (withSteps.length === 0) {
    return <p className="text-sm">No execution steps or topics were recorded in this conversation.</p>
  }

  return (
    <ol className="space-y-4">
      {withSteps.map((turn) => (
        <li key={turn.index} className="space-y-2">
          <h3 className="text-sm font-semibold">
            <button type="button" className="text-left break-words underline underline-offset-2" onClick={() => onSelectTurn(turn.index)}>
              Turn {turn.index + 1}
              {turn.userMessage?.text ? `: ${turn.userMessage.text.slice(0, 120)}${turn.userMessage.text.length > 120 ? '…' : ''}` : ' (no user message)'}
            </button>
          </h3>
          {turn.planSummary && <p className="portal-standard-muted text-xs break-words">Plan: {turn.planSummary}</p>}
          <div className="flex flex-wrap gap-2 text-xs">
            {turn.fallbackTriggered && <span className="portal-standard-status portal-standard-status-danger">Fallback triggered</span>}
            {turn.escalated && <span className="portal-standard-status portal-standard-status-danger">Escalated</span>}
            {turn.planCancelled && <span className="portal-standard-status portal-standard-status-warning">Plan cancelled</span>}
            {turn.systemErrors.length > 0 && (
              <span className="portal-standard-status portal-standard-status-danger">
                {turn.systemErrors.length} system {turn.systemErrors.length === 1 ? 'error' : 'errors'}
              </span>
            )}
          </div>
          {turn.steps.length > 0 ? (
            <StepList steps={turn.steps} turnIndex={turn.index} selectedStepId={selectedStepId} onSelectStep={onSelectStep} />
          ) : (
            <p className="text-sm">Topics: {turn.topics.join(', ')}</p>
          )}
        </li>
      ))}
    </ol>
  )
}
