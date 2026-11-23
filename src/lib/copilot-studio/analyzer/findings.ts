import 'server-only'
import type { AnalysisReport, Finding } from './types'

const SEVERITY_RANK: Record<Finding['severity'], number> = {
  critical: 0,
  warning: 1,
  info: 2,
}

export function collectFindings(report: AnalysisReport): Finding[] {
  const out: Finding[] = []

  if (!report.agent) {
    out.push({
      severity: 'info',
      category: 'Agent',
      title: 'No agent definition provided',
      detail: 'Cross-reference and instruction checks were skipped.',
    })
  }
  if (!report.overview) {
    out.push({
      severity: 'info',
      category: 'Agent',
      title: 'No transcript provided',
      detail: 'Conversation, tool, knowledge and quality analysis were skipped.',
    })
  }

  const tools = report.tools
  if (tools) {
    if (tools.failures.length) {
      const hidden = tools.failures.filter((f) => f.embedded).length
      const hint = hidden ? ` (${hidden} hidden behind a 'completed' status)` : ''
      const first = tools.failures[0]
      out.push({
        severity: hidden ? 'critical' : 'warning',
        category: 'Tools',
        title: `${tools.failures.length} tool call failure${tools.failures.length === 1 ? '' : 's'}${hint}`,
        detail: `${first.name}: ${first.error}`,
        turnIndex: first.turnIndex,
      })
    }
  }

  const knowledge = report.knowledge
  if (knowledge) {
    if (knowledge.zeroResultQueries.length) {
      out.push({
        severity: 'warning',
        category: 'Knowledge',
        title: `${knowledge.zeroResultQueries.length} knowledge search${knowledge.zeroResultQueries.length === 1 ? '' : 'es'} returned no results`,
        detail: knowledge.zeroResultQueries.slice(0, 3).join('; '),
      })
    }
    if (knowledge.uncitedDocs.length) {
      const titles = knowledge.uncitedDocs
        .slice(0, 5)
        .map((d) => d.title ?? d.referenceId ?? '?')
        .join(', ')
      out.push({
        severity: 'info',
        category: 'Knowledge',
        title: `${knowledge.uncitedDocs.length} retrieved document${knowledge.uncitedDocs.length === 1 ? '' : 's'} never used in an answer`,
        detail: titles,
      })
    }
  }

  const citations = report.citations
  if (citations && citations.uncitedAnswerCount) {
    const first = citations.uncitedAnswers[0]
    out.push({
      severity: 'warning',
      category: 'Citations',
      title: `${citations.uncitedAnswerCount} substantive answer${citations.uncitedAnswerCount === 1 ? '' : 's'} without a citation or search`,
      detail: first ? first.excerpt : 'Answers that make claims without grounding in a knowledge search.',
      turnIndex: first?.turnIndex,
    })
  }

  const g = report.groundedness
  if (g) {
    for (const risk of g.hallucinationRisk) {
      out.push({
        severity: 'critical',
        category: 'Quality',
        title: 'Hallucination risk — substantive answer despite zero results',
        detail: risk.excerpt,
        turnIndex: risk.turnIndex,
      })
    }
    if (g.ungroundedAnswers) {
      out.push({
        severity: 'warning',
        category: 'Quality',
        title: `${g.ungroundedAnswers} ungrounded answer${g.ungroundedAnswers === 1 ? '' : 's'}`,
        detail: 'Substantive answer(s) without supporting retrieval.',
      })
    }
    for (const h of g.honestGaps) {
      out.push({
        severity: 'info',
        category: 'Quality',
        title: 'Honest knowledge gap acknowledged',
        detail: h.excerpt,
        turnIndex: h.turnIndex,
      })
    }
  }

  const xref = report.crossReference
  if (xref) {
    for (const src of xref.unusedKnowledgeSources) {
      out.push({
        severity: 'warning',
        category: 'Knowledge',
        title: `Knowledge source "${src}" never contributed`,
        detail: 'Defined in the agent but no retrieved document came from it in this conversation.',
      })
    }
    if (xref.toolsUsedNotDefined.length) {
      out.push({
        severity: 'info',
        category: 'Tools',
        title: 'Tools used but not defined on the agent',
        detail: xref.toolsUsedNotDefined.join(', '),
      })
    }
  }

  const credits = report.creditEstimate
  if (credits) {
    out.push({
      severity: 'info',
      category: 'Cost',
      title: `Estimated ${credits.totalCredits} Copilot Credit${credits.totalCredits === 1 ? '' : 's'} for this conversation`,
      detail: 'Heuristic — see the Credit Estimate section for the per-step breakdown.',
    })
  }

  out.sort((a, b) => (SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]))
  return out
}
