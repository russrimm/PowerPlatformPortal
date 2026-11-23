'use client'

import { useMemo, useState } from 'react'
import { CheckCircleIcon, ChevronDownIcon, XCircleIcon } from '@heroicons/react/24/outline'
import { PATTERN_CATEGORY_ORDER } from '@/lib/copilot-studio/agent-review/patterns'
import type { AgentReview, ReviewPattern, ReviewSeverity } from '@/lib/copilot-studio/agent-review/types'
import InstructionCompliance from './InstructionCompliance'

const SEVERITY_STYLES: Record<ReviewSeverity, string> = {
  High: 'bg-(--portal-standard-danger-bg) text-(--portal-standard-danger-text)',
  Medium: 'bg-(--portal-standard-warning-bg) text-(--portal-standard-warning-text)',
  Low: 'bg-(--portal-standard-info-bg) text-(--portal-standard-info-text)',
}

function scoreTone(score: number): string {
  if (score >= 80) return 'text-(--portal-standard-success-text)'
  if (score >= 60) return 'text-(--portal-standard-warning-text)'
  return 'text-(--portal-standard-danger-text)'
}

function Finding({ pattern }: { pattern: ReviewPattern }) {
  return (
    <div className="rounded-lg border border-(--portal-standard-border) p-3">
      <div className="flex items-start gap-2">
        {pattern.status ? (
          <CheckCircleIcon className="h-5 w-5 text-(--portal-standard-success-text) flex-shrink-0 mt-0.5" />
        ) : (
          <XCircleIcon className="h-5 w-5 text-(--portal-standard-danger-text) flex-shrink-0 mt-0.5" />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-(--portal-standard-text)">
                <span className="sr-only">{pattern.status ? 'Passed: ' : 'Failed: '}</span>
              {pattern.patternName}
            </span>
            {!pattern.status && (
              <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${SEVERITY_STYLES[pattern.severity]}`}>
                {pattern.severity}
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-(--portal-standard-muted)">{pattern.description}</p>
          {!pattern.status && (
            <p className="mt-1.5 text-sm text-(--portal-standard-muted)">{pattern.recommendation}</p>
          )}
          {!pattern.status && pattern.topics.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {pattern.topics.map((topic) => (
                <span key={topic} className="portal-pill text-[11px]">
                  {topic}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default function AgentReviewCard({ agent }: { agent: AgentReview }) {
  const [showPassing, setShowPassing] = useState(false)
  const [showInventory, setShowInventory] = useState(false)

  const { failing, passing } = useMemo(() => {
    const order = (pattern: ReviewPattern) => PATTERN_CATEGORY_ORDER.indexOf(pattern.category)
    const sorted = [...agent.patterns].sort((a, b) => order(a) - order(b))
    return {
      failing: sorted.filter((pattern) => !pattern.status),
      passing: sorted.filter((pattern) => pattern.status),
    }
  }, [agent.patterns])

  const stats = [
    { label: 'Topics', value: agent.topicCount },
    { label: 'Tools', value: agent.toolCount },
    { label: 'Knowledge', value: agent.knowledgeCount },
    { label: 'Child agents', value: agent.childAgentCount },
    { label: 'Test cases', value: agent.testCaseCount },
  ]

  return (
    <div className="portal-card p-5 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold portal-header truncate">{agent.botName}</h2>
          {agent.agentDescription && (
            <p className="mt-1 text-sm text-(--portal-standard-muted)">{agent.agentDescription}</p>
          )}
          <span className="mt-2 inline-block portal-pill text-[11px] capitalize">
            {agent.orchestrationMode} orchestration
          </span>
        </div>
        <div className="text-center flex-shrink-0">
          <div className={`text-3xl font-bold ${scoreTone(agent.patternScore)}`}>{agent.patternScore}%</div>
          <div className="text-xs text-(--portal-standard-muted)">
            {agent.patterns.length - failing.length} of {agent.patterns.length} checks passed
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 sm:grid-cols-5 gap-3">
        {stats.map((stat) => (
          <div key={stat.label} className="portal-tile p-3 text-center">
            <div className="text-lg font-semibold portal-header">{stat.value}</div>
            <div className="text-[11px] text-(--portal-standard-muted)">{stat.label}</div>
          </div>
        ))}
      </div>

      {failing.length === 0 ? (
        <p className="text-sm text-(--portal-standard-success-text)">
          No design anti-patterns were detected in this agent.
        </p>
      ) : (
        <div className="space-y-2">
          {failing.map((pattern) => (
            <Finding key={pattern.patternId} pattern={pattern} />
          ))}
        </div>
      )}

      {passing.length > 0 && (
        <div>
          <button
            onClick={() => setShowPassing((open) => !open)}
            className="flex items-center gap-1.5 text-sm text-(--portal-standard-muted) hover:text-(--portal-standard-text)"
          >
            <ChevronDownIcon className={`h-4 w-4 transition-transform ${showPassing ? 'rotate-180' : ''}`} />
            {passing.length} passing check{passing.length === 1 ? '' : 's'}
          </button>
          {showPassing && (
            <div className="mt-2 space-y-2">
              {passing.map((pattern) => (
                <Finding key={pattern.patternId} pattern={pattern} />
              ))}
            </div>
          )}
        </div>
      )}

      <div>
        <button
          onClick={() => setShowInventory((open) => !open)}
          className="flex items-center gap-1.5 text-sm text-(--portal-standard-muted) hover:text-(--portal-standard-text)"
        >
          <ChevronDownIcon className={`h-4 w-4 transition-transform ${showInventory ? 'rotate-180' : ''}`} />
          Component inventory
        </button>
        {showInventory && (
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <InventoryList
              title="Tools"
              items={agent.toolDetails.map((tool) => ({
                key: tool.name,
                primary: tool.displayName || tool.name,
                secondary: [
                  tool.toolType,
                  tool.connectors?.length ? tool.connectors.join(', ') : null,
                  tool.description || null,
                ]
                  .filter(Boolean)
                  .join(' — '),
              }))}
            />
            <InventoryList
              title="Knowledge sources"
              items={agent.knowledgeDetails.map((source) => ({
                key: source.name,
                primary: source.name,
                secondary: [source.sourceType, source.url || null, source.description || null]
                  .filter(Boolean)
                  .join(' — '),
              }))}
            />
            <InventoryList
              title="Cloud flows"
              items={agent.cloudFlows.map((flow) => ({
                key: flow.workflowId,
                primary: flow.name,
                secondary: [
                  `Invoked by ${flow.invokedByTopics.join(', ')}`,
                  flow.connectors.length ? `Connectors: ${flow.connectors.join(', ')}` : null,
                ]
                  .filter(Boolean)
                  .join(' — '),
              }))}
            />
            <InventoryList
              title="Child agents"
              items={agent.childAgents.map((child) => ({
                key: child.name,
                primary: child.name,
                secondary: child.description || 'No description',
              }))}
            />
            <InventoryList
              title="Test cases"
              items={agent.testCaseDetails.map((testCase) => ({
                key: testCase.name,
                primary: testCase.name,
                secondary: `${testCase.source} — ${testCase.input}`,
              }))}
            />
          </div>
        )}
      </div>

      <InstructionCompliance agentName={agent.botName} instructions={agent.agentInstructions} />
    </div>
  )
}

function InventoryList({
  title,
  items,
}: {
  title: string
  items: Array<{ key: string; primary: string; secondary: string }>
}) {
  return (
    <div>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-(--portal-standard-muted)">
        {title}
      </h3>
      {items.length === 0 ? (
        <p className="mt-1 text-sm text-(--portal-standard-muted)">None</p>
      ) : (
        <ul className="mt-1 space-y-1">
          {items.map((item) => (
            <li key={item.key} className="text-sm">
              <span className="text-(--portal-standard-text)">{item.primary}</span>
              <span className="block text-xs text-(--portal-standard-muted) break-words">
                {item.secondary}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
