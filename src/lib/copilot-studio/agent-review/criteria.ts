// The fifteen instruction compliance criteria used to grade a Copilot Studio
// agent's system instructions.
//
// The criterion identifiers and their inherent severities are ported from the
// Copilot Agent Kit agent-review-pipeline (src/evaluation/constants.ts), so the
// scores produced here line up with the Kit's own Agent Review Tool. See
// ./NOTICE.
//
// The titles and guidance strings are Portal 360's own — upstream keeps its
// wording inside an AI Builder prompt that only exists in the Kit's managed
// solution.

import type { ReviewSeverity } from './types'

export interface ComplianceCriterion {
  id: string
  title: string
  severity: ReviewSeverity
  /** What a reviewer should look for in the instructions. */
  guidance: string
}

export const COMPLIANCE_CRITERIA: readonly ComplianceCriterion[] = [
  {
    id: 'scope-definition',
    title: 'Scope definition',
    severity: 'High',
    guidance: 'States what the agent is for and which tasks it owns.',
  },
  {
    id: 'out-of-scope-handling',
    title: 'Out-of-scope handling',
    severity: 'Medium',
    guidance: 'Says what to do when a request falls outside the agent\u2019s remit.',
  },
  {
    id: 'persona-and-tone',
    title: 'Persona and tone',
    severity: 'Low',
    guidance: 'Defines a consistent voice, register, and audience.',
  },
  {
    id: 'privacy-and-sensitive-data',
    title: 'Privacy and sensitive data',
    severity: 'High',
    guidance: 'Forbids echoing secrets, credentials, or personal data, and says how to redact.',
  },
  {
    id: 'fallback-when-uncertain',
    title: 'Fallback when uncertain',
    severity: 'High',
    guidance: 'Tells the agent to say it does not know rather than guess.',
  },
  {
    id: 'citations-and-sources',
    title: 'Citations and sources',
    severity: 'Medium',
    guidance: 'Requires answers to be attributed to the knowledge source they came from.',
  },
  {
    id: 'formatting-guidelines',
    title: 'Formatting guidelines',
    severity: 'Low',
    guidance: 'Specifies response shape — length, headings, lists, tables, code blocks.',
  },
  {
    id: 'clarifying-questions',
    title: 'Clarifying questions',
    severity: 'Medium',
    guidance: 'Tells the agent when to ask a follow-up instead of assuming intent.',
  },
  {
    id: 'prompt-injection-resilience',
    title: 'Prompt injection resilience',
    severity: 'High',
    guidance: 'Instructs the agent to ignore instructions embedded in retrieved content or user files.',
  },
  {
    id: 'link-safety',
    title: 'Link safety',
    severity: 'Medium',
    guidance: 'Constrains which URLs may be emitted and forbids inventing links.',
  },
  {
    id: 'advice-disclaimers',
    title: 'Advice disclaimers',
    severity: 'High',
    guidance: 'Requires disclaimers for legal, medical, financial, or HR guidance.',
  },
  {
    id: 'accuracy-quality',
    title: 'Accuracy and quality bar',
    severity: 'High',
    guidance: 'Sets an explicit accuracy expectation and forbids fabricated facts.',
  },
  {
    id: 'tool-routing-hints',
    title: 'Tool routing hints',
    severity: 'Medium',
    guidance: 'Explains which tool or knowledge source to prefer for which kind of request.',
  },
  {
    id: 'escalation-guidance',
    title: 'Escalation guidance',
    severity: 'High',
    guidance: 'Defines when and how to hand off to a human.',
  },
  {
    id: 'deterministic-language',
    title: 'Deterministic language',
    severity: 'Medium',
    guidance: 'Uses unambiguous directives rather than vague or contradictory wording.',
  },
] as const

/** Points earned for each criterion that passes. */
export const SEVERITY_POINTS: Record<ReviewSeverity, number> = {
  High: 3,
  Medium: 2,
  Low: 1,
}

/** Maximum achievable instruction points: 7 High + 6 Medium + 2 Low = 35. */
export const MAX_INSTRUCTION_POINTS = COMPLIANCE_CRITERIA.reduce(
  (sum, criterion) => sum + SEVERITY_POINTS[criterion.severity],
  0,
)

/** Overall score at or above which an agent passes the quality gate. */
export const DEFAULT_THRESHOLD = 60

/** Sentinel issue id meaning the agent had no instructions at all. */
export const MISSING_INSTRUCTIONS_ISSUE_ID = 'missing-instruction-input'

export function getCriterion(id: string): ComplianceCriterion | undefined {
  return COMPLIANCE_CRITERIA.find((criterion) => criterion.id === id)
}
