// Anti-pattern taxonomy for the Copilot Studio agent review.
//
// Ported from the Copilot Agent Kit agent-review-pipeline
// (src/analysis/patternUtils.ts). See ./NOTICE.
//
// Only the ten patterns that the deterministic Stage A analyzer can produce are
// listed here. Upstream also carries eight AI-detected pattern names ("Unclear
// Model Name", "Overlapping Topic Descriptions", "Tool Routing Gap", ...) that
// are emitted by its Stage B AI Builder prompt, which this port does not use.

import type { PatternCategory, ReviewSeverity } from './types'

/** The ten deterministic pattern names Stage A can emit. */
export type StageAPatternName =
  | 'Missing Model Name'
  | 'Missing Model Description'
  | 'Missing Input Variable Name'
  | 'Missing Input Variable Description'
  | 'Missing Output Variable Name'
  | 'Missing Output Variable Description'
  | 'Excessive Tools Usage'
  | 'Inadequate Test Cases'
  | 'Missing Child Agent Description'
  | 'Child Agent Architecture Sprawl'

export const PATTERN_SEVERITY: Record<StageAPatternName, ReviewSeverity> = {
  'Missing Model Name': 'High',
  'Missing Model Description': 'High',
  'Missing Input Variable Name': 'Medium',
  'Missing Input Variable Description': 'Medium',
  'Missing Output Variable Name': 'Medium',
  'Missing Output Variable Description': 'Medium',
  'Excessive Tools Usage': 'High',
  'Inadequate Test Cases': 'Medium',
  'Missing Child Agent Description': 'High',
  'Child Agent Architecture Sprawl': 'Medium',
}

export const PATTERN_CATEGORY: Record<StageAPatternName, PatternCategory> = {
  'Missing Model Name': 'Model Naming',
  'Missing Model Description': 'Model Description',
  'Missing Input Variable Name': 'Input Variables',
  'Missing Input Variable Description': 'Input Variables',
  'Missing Output Variable Name': 'Output Variables',
  'Missing Output Variable Description': 'Output Variables',
  'Excessive Tools Usage': 'Architecture',
  'Inadequate Test Cases': 'Evaluation',
  'Missing Child Agent Description': 'Architecture',
  'Child Agent Architecture Sprawl': 'Architecture',
}

/** Display order used when grouping findings in the UI. */
export const PATTERN_CATEGORY_ORDER: PatternCategory[] = [
  'Model Naming',
  'Model Description',
  'Input Variables',
  'Output Variables',
  'Architecture',
  'Orchestration',
  'Evaluation',
  'Unknown',
]

/** Thresholds that decide whether an architectural pattern fails. */
export const PATTERN_THRESHOLDS = {
  /** Tool count above which complexity and latency become a High finding. */
  toolCountHigh: 25,
  /** Tool count above which complexity is flagged at all. */
  toolCountMedium: 15,
  /** Minimum test cases considered adequate coverage. */
  testCaseMinimum: 10,
  /** Child agent count above which delegation is considered sprawl. */
  childAgentSprawl: 5,
} as const
