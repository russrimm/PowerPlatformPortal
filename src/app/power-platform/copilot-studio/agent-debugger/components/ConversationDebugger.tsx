'use client'

import { useId } from 'react'
import { flattenSteps } from '@/lib/copilot-studio/debugger/timeline'
import type { DebugTurn } from '@/lib/copilot-studio/debugger/types'
import StepDetail from './StepDetail'
import { formatDateTime, formatDuration, STEP_KIND_LABELS, STEP_STATUS_LABELS } from './format'

export default function ConversationDebugger({
  turns,
  selectedTurn,
  selectedStepId,
  onSelectTurn,
  onSelectStep,
  debugHeadingRef,
}: {
  turns: DebugTurn[]
  selectedTurn: number | null
  selectedStepId: string | null
  onSelectTurn: (turnIndex: number) => void
  onSelectStep: (turnIndex: number, stepId: string) => void
  debugHeadingRef: React.RefObject<HTMLHeadingElement | null>
}) {
  const stepHeadingId = useId()
  const turn = selectedTurn !== null ? turns.find((item) => item.index === selectedTurn) : undefined
  const steps = turn ? flattenSteps(turn.steps) : []
  const step = steps.find((candidate) => candidate.id === selectedStepId) ?? steps[0]
  const citations = turn?.botMessages.flatMap((message) => message.citations) ?? []

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section aria-labelledby="debugger-conversation-heading" className="portal-card rounded-lg border p-3">
        <h3 id="debugger-conversation-heading" className="mb-2 text-sm font-semibold">Conversation preview</h3>
        <p className="portal-standard-muted mb-2 text-xs">Select a user message to see the steps the agent ran for it.</p>
        <ol className="max-h-[36rem] space-y-3 overflow-y-auto pr-1">
          {turns.map((item) => (
            <li key={item.index} className="space-y-1.5">
              {item.userMessage ? (
                <button
                  type="button"
                  aria-pressed={selectedTurn === item.index}
                  onClick={() => onSelectTurn(item.index)}
                  className={`ml-auto block w-full max-w-[90%] rounded-lg border px-3 py-2 text-left text-sm ${
                    selectedTurn === item.index ? 'portal-tile-selected' : 'portal-chat-bubble-user'
                  }`}
                >
                  <span className="block text-xs font-semibold">
                    User · turn {item.index + 1}
                    {item.userMessage.timestamp !== undefined ? ` · ${formatDateTime(item.userMessage.timestamp)}` : ''}
                  </span>
                  <span className="whitespace-pre-wrap break-words">{item.userMessage.text || '(no text)'}</span>
                </button>
              ) : (
                <button type="button" aria-pressed={selectedTurn === item.index} onClick={() => onSelectTurn(item.index)}
                  className="portal-standard-muted text-xs underline underline-offset-2">
                  Activity before the first user message (turn {item.index + 1})
                </button>
              )}
              {item.botMessages.map((message, index) => (
                <div key={`${message.id ?? 'bot'}-${index}`} className="portal-pill max-w-[90%] rounded-lg border px-3 py-2 text-sm">
                  <span className="portal-standard-muted block text-xs font-semibold">Agent</span>
                  {message.text ? (
                    <span className="whitespace-pre-wrap break-words">{message.text}</span>
                  ) : (
                    <span className="portal-standard-muted italic">
                      {message.attachmentTypes.length ? `Attachment: ${message.attachmentTypes.join(', ')}` : '(no text)'}
                    </span>
                  )}
                </div>
              ))}
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="debugger-debug-heading" className="portal-card rounded-lg border p-3">
        <h3 id="debugger-debug-heading" ref={debugHeadingRef} tabIndex={-1} className="mb-2 text-sm font-semibold">
          Debug information{turn ? ` · turn ${turn.index + 1}` : ''}
        </h3>
        {!turn ? (
          <p className="text-sm">Select a user message to see its steps.</p>
        ) : steps.length === 0 ? (
          <div className="space-y-2 text-sm">
            <p>No orchestration steps were recorded for this turn.</p>
            {turn.topics.length > 0 && <p>Topics: {turn.topics.join(', ')}</p>}
            {turn.systemErrors.map((error, index) => (
              <p key={index} className="portal-standard-status-danger block rounded-md p-2">
                {[error.code, error.message].filter(Boolean).join(': ') || 'System error with no details.'}
              </p>
            ))}
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <h4 className="portal-standard-muted mb-1 text-xs">Steps ({steps.length}), turn duration {formatDuration(turn.durationMs, 1000)}</h4>
              <ul className="space-y-1">
                {steps.map((candidate) => (
                  <li key={candidate.id}>
                    <button
                      type="button"
                      aria-pressed={step?.id === candidate.id}
                      onClick={() => onSelectStep(turn.index, candidate.id)}
                      className={`flex w-full flex-wrap items-center gap-2 rounded-md border px-2 py-1 text-left text-sm ${
                        step?.id === candidate.id ? 'portal-tile-selected' : 'portal-tile'
                      }`}
                    >
                      <span className="min-w-0 flex-1 break-words">{candidate.parentId ? '↳ ' : ''}{candidate.name}</span>
                      <span className="text-xs">{STEP_KIND_LABELS[candidate.kind]}</span>
                      <span className="text-xs">{STEP_STATUS_LABELS[candidate.status]}</span>
                      <span className="text-xs tabular-nums">{formatDuration(candidate.durationMs, candidate.durationPrecisionMs)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            {turn.systemErrors.length > 0 && (
              <div className="space-y-1">
                <h4 className="text-sm font-semibold">System errors</h4>
                {turn.systemErrors.map((error, index) => (
                  <p key={index} className="portal-standard-status-danger block rounded-md p-2 text-sm">
                    {[error.code, error.message].filter(Boolean).join(': ') || 'System error with no details.'}
                  </p>
                ))}
              </div>
            )}
            {step && <StepDetail key={step.id} step={step} citations={citations} headingId={stepHeadingId} />}
          </div>
        )}
      </section>
    </div>
  )
}
