import 'server-only'
import { parseSolutionZip } from './solution-zip'
import { reviewAgent } from './stage-a'
import type { SolutionReviewResponse } from './types'

/**
 * Review every agent in an exported Copilot Studio solution ZIP.
 *
 * Entirely deterministic: no AI Builder credits, no Dataverse calls, and no
 * dependency on the Copilot Agent Kit being installed in the tenant.
 */
export async function reviewSolutionZip(
  buffer: Buffer,
  fileName: string,
): Promise<SolutionReviewResponse> {
  const {
    bots,
    componentsBySchemaName,
    cloudFlowsBySchemaName,
    toolConnectorsBySchemaName,
    unreadableEntryCount,
  } = await parseSolutionZip(buffer)
  const warnings: string[] = []

  if (unreadableEntryCount > 0) {
    warnings.push(
      `${unreadableEntryCount} file${unreadableEntryCount === 1 ? ' was' : 's were'} in this export but could not be read (too large or unreadable). The findings below may be incomplete or miss components.`,
    )
  }
  if (bots.length === 0) {
    warnings.push(
      'No agents were found in this solution. Make sure you exported a solution that contains the Copilot Studio agent itself, not just its dependencies.',
    )
  }

  const agents = bots.map((bot) => {
    const components = componentsBySchemaName[bot.schemaName] ?? []
    if (components.length === 0) {
      warnings.push(
        `"${bot.name}" has no bot components in this export, so only its metadata could be reviewed.`,
      )
    }
    return reviewAgent(
      bot,
      components,
      cloudFlowsBySchemaName[bot.schemaName] ?? [],
      toolConnectorsBySchemaName,
    )
  })

  return { fileName, agents, warnings }
}

export { parseSolutionZip } from './solution-zip'
export { generatePatterns, parseBotComponents, reviewAgent } from './stage-a'
export {
  calculateInstructionScore,
  calculatePatternScore,
  calculateReviewScore,
  passedCriteriaIds,
} from './score'
export {
  COMPLIANCE_CRITERIA,
  DEFAULT_THRESHOLD,
  MAX_INSTRUCTION_POINTS,
  MISSING_INSTRUCTIONS_ISSUE_ID,
  SEVERITY_POINTS,
  getCriterion,
} from './criteria'
export type { ComplianceCriterion } from './criteria'
export {
  PATTERN_CATEGORY,
  PATTERN_CATEGORY_ORDER,
  PATTERN_SEVERITY,
  PATTERN_THRESHOLDS,
} from './patterns'
export type { StageAPatternName } from './patterns'
export type {
  AgentReview,
  BotComponent,
  ChildAgentDetail,
  CloudFlowDetail,
  InstructionEvaluation,
  InstructionIssue,
  KnowledgeDetail,
  PatternCategory,
  ReviewPattern,
  ReviewScore,
  ReviewSeverity,
  SolutionReviewResponse,
  SolutionZipBot,
  TestCaseDetail,
  ToolDetail,
  TopicComponent,
} from './types'
