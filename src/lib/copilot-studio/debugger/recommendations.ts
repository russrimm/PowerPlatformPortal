// Deterministic recommendations for a debugged conversation. The rule set
// follows the issue types documented for the Copilot Agent Kit debugger:
// https://learn.microsoft.com/microsoft-copilot-studio/guidance/kit-agent-debugger
// Kit "High" maps to `critical`, "Medium" to `warning`, and "Low" to `info`.

import type { Severity } from '@/lib/copilot-studio/analyzer/types'
import { flattenSteps, isSlowStep, SLOW_STEP_THRESHOLD_MS } from './timeline'
import type {
  DebugConversationInfo,
  DebugRecommendation,
  DebugSession,
  DebugStep,
  DebugTurn,
} from './types'

const MAX_PER_RULE = 20
const TOKEN_LIMIT_PATTERN = /context.?length|context.?window|token.?limit|max.?tokens|too.?many.?tokens/i

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, warning: 1, info: 2 }

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`
}

function errorText(step: DebugStep): string {
  const parts = [step.error?.code, step.error?.message].filter(Boolean)
  return parts.length ? parts.join(': ') : 'No error details were recorded.'
}

export function buildRecommendations(
  turns: DebugTurn[],
  sessions: DebugSession[],
  conversation: DebugConversationInfo,
): DebugRecommendation[] {
  const recommendations: DebugRecommendation[] = []
  const counts = new Map<string, number>()

  const add = (rule: string, recommendation: Omit<DebugRecommendation, 'id'>) => {
    const count = counts.get(rule) ?? 0
    if (count >= MAX_PER_RULE) return
    counts.set(rule, count + 1)
    recommendations.push({ id: `${rule}-${count}`, ...recommendation })
  }

  for (const turn of turns) {
    for (const step of flattenSteps(turn.steps)) {
      const message = `${step.error?.code ?? ''} ${step.error?.message ?? ''}`

      if (step.error?.responsibleAiBlock) {
        add('rai-block', {
          severity: 'critical',
          category: 'Safety',
          title: `Content was filtered during "${step.name}"`,
          detail: errorText(step),
          suggestion:
            'Review the user input and the step output that triggered the content filter. Adjust instructions or knowledge so the agent avoids producing filtered content.',
          turnIndex: turn.index,
          stepId: step.id,
        })
      } else if (step.status === 'failed' && step.kind === 'mcp' && /initiali[sz]/i.test(message)) {
        add('mcp-init', {
          severity: 'critical',
          category: 'Errors',
          title: `MCP server "${step.name}" failed to initialize`,
          detail: errorText(step),
          suggestion: 'Check the MCP server URL, its connection, and its authentication, then retest the tool in Copilot Studio.',
          turnIndex: turn.index,
          stepId: step.id,
        })
      } else if (step.status === 'failed' && step.kind === 'code') {
        add('code-error', {
          severity: 'critical',
          category: 'Errors',
          title: `Code step "${step.name}" raised an error`,
          detail: errorText(step),
          suggestion: 'Inspect the step arguments and the error, then fix the code or the inputs passed to it.',
          turnIndex: turn.index,
          stepId: step.id,
        })
      } else if (step.status === 'failed') {
        add('failed-step', {
          severity: 'critical',
          category: 'Errors',
          title: `Step "${step.name}" failed`,
          detail: errorText(step),
          suggestion:
            'Open the step to review its arguments and observation. Check the connection, permissions, and required inputs for this tool or topic.',
          turnIndex: turn.index,
          stepId: step.id,
        })
      }

      if (TOKEN_LIMIT_PATTERN.test(message)) {
        add('token-limit', {
          severity: 'warning',
          category: 'Tokens',
          title: `Token limit reached during "${step.name}"`,
          detail: errorText(step),
          suggestion: 'Reduce the size of the instructions, knowledge results, or tool outputs passed to the model.',
          turnIndex: turn.index,
          stepId: step.id,
        })
      }

      if (step.status === 'incomplete') {
        add('incomplete-step', {
          severity: 'warning',
          category: 'Errors',
          title: `Step "${step.name}" did not report completion`,
          detail: 'The transcript records that this step started but has no matching finish event.',
          suggestion: 'Check whether the conversation timed out or was interrupted during this step.',
          turnIndex: turn.index,
          stepId: step.id,
        })
      }

      if (isSlowStep(step) && step.durationMs !== undefined) {
        add('slow-step', {
          severity: 'warning',
          category: 'Performance',
          title: `Step "${step.name}" took ${formatSeconds(step.durationMs)}`,
          detail: `Steps slower than ${formatSeconds(SLOW_STEP_THRESHOLD_MS)} noticeably delay the response.`,
          suggestion: 'Check the latency of the underlying connector, flow, or connected agent, and reduce the work it performs.',
          turnIndex: turn.index,
          stepId: step.id,
        })
      }

      if (step.kind === 'knowledge' && step.knowledge) {
        const noResults =
          step.knowledge.resultCount === 0 ||
          (step.knowledge.resultCount === undefined &&
            step.knowledge.output.length === 0 &&
            step.knowledge.searched.length > 0)
        if (noResults) {
          add('knowledge-empty', {
            severity: 'warning',
            category: 'Knowledge',
            title: 'Knowledge search returned no results',
            detail: step.knowledge.searched.length
              ? `Searched: ${step.knowledge.searched.join(', ')}`
              : 'No knowledge results were returned for this search.',
            suggestion: 'Confirm the knowledge source is indexed and accessible to the user, and that it covers this question.',
            turnIndex: turn.index,
            stepId: step.id,
          })
        }
      }
    }

    for (const error of turn.systemErrors) {
      const text = [error.code, error.message].filter(Boolean).join(': ') || 'No error details were recorded.'
      if (error.responsibleAiBlock) {
        add('rai-block', {
          severity: 'critical',
          category: 'Safety',
          title: 'Content was filtered by Responsible AI',
          detail: text,
          suggestion: 'Review the message that triggered the filter and adjust the agent instructions or knowledge.',
          turnIndex: turn.index,
        })
      } else {
        add('system-error', {
          severity: 'critical',
          category: 'Errors',
          title: error.isUserError ? 'The agent reported a user error' : 'The agent reported a system error',
          detail: text,
          suggestion: 'Look up the error code in the Copilot Studio documentation and review the steps that ran in this turn.',
          turnIndex: turn.index,
        })
      }
      if (TOKEN_LIMIT_PATTERN.test(text)) {
        add('token-limit', {
          severity: 'warning',
          category: 'Tokens',
          title: 'Token limit reached',
          detail: text,
          suggestion: 'Reduce the size of the instructions, knowledge results, or tool outputs passed to the model.',
          turnIndex: turn.index,
        })
      }
    }

    if (turn.fallbackTriggered) {
      add('fallback', {
        severity: 'critical',
        category: 'Conversation',
        title: 'The fallback topic was triggered',
        detail: 'The agent could not route this message to a topic or tool.',
        suggestion: 'Add trigger phrases, improve topic and tool descriptions, or add knowledge that covers this question.',
        turnIndex: turn.index,
      })
    }

    if (turn.escalated) {
      add('escalation', {
        severity: 'critical',
        category: 'Conversation',
        title: 'The conversation was escalated to a human',
        detail: 'The agent handed the conversation off during this turn.',
        suggestion: 'Review the preceding turns to see whether the agent could have resolved the request itself.',
        turnIndex: turn.index,
      })
    }
  }

  for (const session of sessions) {
    if (session.outcome && /^abandon/i.test(session.outcome)) {
      add('abandoned', {
        severity: 'critical',
        category: 'Conversation',
        title: 'The user abandoned the conversation',
        detail: session.outcomeReason
          ? `Session outcome: ${session.outcome} (${session.outcomeReason}).`
          : `Session outcome: ${session.outcome}.`,
        suggestion: 'Review the last turn of the session to find where the agent stopped being helpful.',
        turnIndex: session.turnIndexes.at(-1),
      })
    }
  }

  if (conversation.escalated && !turns.some((turn) => turn.escalated)) {
    add('escalation', {
      severity: 'critical',
      category: 'Conversation',
      title: 'The conversation was escalated to a human',
      detail: 'The transcript records a handoff.',
      suggestion: 'Review the conversation to see whether the agent could have resolved the request itself.',
    })
  }

  return recommendations.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      (a.turnIndex ?? Number.MAX_SAFE_INTEGER) - (b.turnIndex ?? Number.MAX_SAFE_INTEGER),
  )
}
