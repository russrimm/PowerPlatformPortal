'use client'

import type { DebugKnowledgeResult, DebugStep } from '@/lib/copilot-studio/debugger/types'
import JsonBlock from './JsonBlock'
import { formatDuration, STEP_KIND_LABELS, STEP_STATUS_LABELS, statusClass } from './format'

function ResultList({ items }: { items: DebugKnowledgeResult[] }) {
  return (
    <ul className="list-disc space-y-0.5 pl-5 text-sm">
      {items.map((item, index) => (
        <li key={`${item.url ?? item.name ?? 'result'}-${index}`} className="break-words">
          {item.name ?? item.url}
          {item.url && item.name ? <span className="portal-standard-muted"> ({item.url})</span> : null}
          {item.type ? <span className="portal-standard-muted"> · {item.type}</span> : null}
        </li>
      ))}
    </ul>
  )
}

export default function StepDetail({
  step,
  citations,
  headingId,
}: {
  step: DebugStep
  citations: DebugKnowledgeResult[]
  headingId: string
}) {
  const durationNote =
    step.durationSource === 'reported'
      ? 'Reported by the step'
      : step.durationSource === 'timestamps'
        ? step.durationPrecisionMs && step.durationPrecisionMs >= 1000
          ? 'Derived from whole-second timestamps'
          : 'Derived from timestamps'
        : 'No timing recorded'

  return (
    <article aria-labelledby={headingId} className="space-y-4">
      <header className="space-y-1">
        <h3 id={headingId} className="text-base font-semibold break-words">{step.name}</h3>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="portal-badge portal-badge-neutral">{STEP_KIND_LABELS[step.kind]}</span>
          <span className={`portal-standard-status ${statusClass(step.status)}`}>{STEP_STATUS_LABELS[step.status]}</span>
          {!step.recognized && (
            <span className="portal-standard-status portal-standard-status-warning">Unrecognized payload shape</span>
          )}
        </div>
      </header>

      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="portal-standard-muted text-xs">Duration</dt>
          <dd>{formatDuration(step.durationMs, step.durationPrecisionMs)} <span className="portal-standard-muted text-xs">({durationNote})</span></dd>
        </div>
        {step.identifier && (
          <div>
            <dt className="portal-standard-muted text-xs">Identifier</dt>
            <dd className="font-mono text-xs break-all">{step.identifier}</dd>
          </div>
        )}
        {step.tokens && (
          <div>
            <dt className="portal-standard-muted text-xs">Tokens</dt>
            <dd>
              {step.tokens.prompt !== undefined ? `${step.tokens.prompt.toLocaleString()} prompt · ` : ''}
              {step.tokens.completion !== undefined ? `${step.tokens.completion.toLocaleString()} completion · ` : ''}
              {step.tokens.total !== undefined ? `${step.tokens.total.toLocaleString()} total` : ''}
              {step.tokens.model ? <span className="portal-standard-muted"> ({step.tokens.model})</span> : null}
            </dd>
          </div>
        )}
        {step.children.length > 0 && (
          <div>
            <dt className="portal-standard-muted text-xs">Child steps</dt>
            <dd>{step.children.length}</dd>
          </div>
        )}
      </dl>

      {step.error && (
        <section aria-label="Error information" className="portal-standard-status-danger block rounded-md p-3 text-sm">
          <h4 className="font-semibold">{step.error.responsibleAiBlock ? 'Blocked by content filtering' : 'Error'}</h4>
          {step.error.code && <p className="font-mono text-xs break-all">{step.error.code}</p>}
          {step.error.message && <p className="break-words">{step.error.message}</p>}
        </section>
      )}

      {step.thought && (
        <section className="space-y-1">
          <h4 className="text-sm font-semibold">Thought process</h4>
          <p className="text-sm whitespace-pre-wrap break-words">{step.thought}</p>
        </section>
      )}

      {step.knowledge && (
        <section className="space-y-2">
          <h4 className="text-sm font-semibold">Knowledge sources</h4>
          <div>
            <h5 className="portal-standard-muted text-xs">Searched</h5>
            {step.knowledge.searched.length ? (
              <ResultList items={step.knowledge.searched.map((name) => ({ name }))} />
            ) : (
              <p className="text-sm">None recorded.</p>
            )}
          </div>
          <div>
            <h5 className="portal-standard-muted text-xs">
              Output{step.knowledge.resultCount !== undefined ? ` (${step.knowledge.resultCount} results reported)` : ''}
            </h5>
            {step.knowledge.output.length ? <ResultList items={step.knowledge.output} /> : <p className="text-sm">No results recorded.</p>}
          </div>
          <div>
            <h5 className="portal-standard-muted text-xs">Cited in this turn&apos;s answer</h5>
            {citations.length ? <ResultList items={citations} /> : <p className="text-sm">No citations recorded.</p>}
          </div>
        </section>
      )}

      {step.arguments !== undefined && <JsonBlock label="Arguments" value={step.arguments} />}
      {step.observation !== undefined && <JsonBlock label="Observation" value={step.observation} />}
      {step.arguments === undefined && step.observation === undefined && (
        <p className="portal-standard-muted text-sm">This step recorded no arguments or observation.</p>
      )}
    </article>
  )
}
