// Deterministic scoring for an agent review.
//
// Ported from the Copilot Agent Kit agent-review-pipeline
// (src/evaluation/scoreCalculator.ts). See ./NOTICE.

import {
  COMPLIANCE_CRITERIA,
  DEFAULT_THRESHOLD,
  MAX_INSTRUCTION_POINTS,
  MISSING_INSTRUCTIONS_ISSUE_ID,
  SEVERITY_POINTS,
} from './criteria'
import type { InstructionIssue, ReviewPattern, ReviewScore } from './types'

/** Share of deterministic patterns that passed, as a percentage. */
export function calculatePatternScore(patterns: readonly ReviewPattern[]): number {
  if (!patterns.length) return 0
  const passing = patterns.filter((pattern) => pattern.status).length
  return Math.round((passing / patterns.length) * 100)
}

/**
 * Severity-weighted instruction compliance, as a percentage of the 35 points on
 * offer. A criterion fails when any reported issue id starts with its id, which
 * lets an evaluator report several distinct issues against one criterion.
 */
export function calculateInstructionScore(issues: readonly InstructionIssue[] | undefined): number {
  if (!issues) return 0
  if (issues.some((issue) => issue.id === MISSING_INSTRUCTIONS_ISSUE_ID)) return 0

  const issueIds = issues.map((issue) => issue.id)
  const earned = COMPLIANCE_CRITERIA.reduce((sum, criterion) => {
    const failed = issueIds.some((id) => id.startsWith(criterion.id))
    return failed ? sum : sum + SEVERITY_POINTS[criterion.severity]
  }, 0)

  return Math.round((earned / MAX_INSTRUCTION_POINTS) * 100)
}

/** Criterion ids with no reported issue against them. */
export function passedCriteriaIds(issues: readonly InstructionIssue[]): string[] {
  if (issues.some((issue) => issue.id === MISSING_INSTRUCTIONS_ISSUE_ID)) return []
  const issueIds = issues.map((issue) => issue.id)
  return COMPLIANCE_CRITERIA.filter(
    (criterion) => !issueIds.some((id) => id.startsWith(criterion.id)),
  ).map((criterion) => criterion.id)
}

/**
 * Combine the two halves of the review. When only one half has run, that half
 * stands alone rather than being averaged against a zero.
 */
export function calculateReviewScore(
  patterns: readonly ReviewPattern[],
  issues?: readonly InstructionIssue[],
  threshold: number = DEFAULT_THRESHOLD,
): ReviewScore {
  const patternScore = calculatePatternScore(patterns)
  const instructionScore = calculateInstructionScore(issues)

  const hasPatterns = patterns.length > 0
  const hasInstructions = issues !== undefined

  let overallScore: number
  if (hasPatterns && hasInstructions) {
    overallScore = Math.round(patternScore * 0.5 + instructionScore * 0.5)
  } else if (hasPatterns) {
    overallScore = patternScore
  } else if (hasInstructions) {
    overallScore = instructionScore
  } else {
    overallScore = 0
  }

  return {
    patternScore,
    instructionScore,
    overallScore,
    passed: overallScore >= threshold,
    threshold,
    patternCount: patterns.length,
    passingPatternCount: patterns.filter((pattern) => pattern.status).length,
    instructionIssueCount: issues?.length ?? 0,
  }
}
