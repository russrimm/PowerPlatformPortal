import { getRule } from './rules'
import type {
  AnalysisFinding,
  Confidence,
  FindingCategory,
  FindingSeverity,
  HealthSummary,
  Recommendation,
} from './types'

/**
 * Health scoring and prioritized recommendations.
 *
 * Scoring is deliberately simple and fully disclosed in the report:
 *
 *   score = max(0, 100 - sum over findings of severityWeight x confidenceFactor)
 *
 * A category is only scored when the analyzer actually looked at it, so a
 * missing source never turns into a perfect score.
 */

export const SEVERITY_WEIGHTS: Record<FindingSeverity, number> = { critical: 20, high: 10, medium: 4, low: 1 }
export const CONFIDENCE_FACTORS: Record<Confidence, number> = { high: 1, medium: 0.6, low: 0.3 }

const SEVERITIES: FindingSeverity[] = ['critical', 'high', 'medium', 'low']

function emptyCounts(): Record<FindingSeverity, number> {
  return { critical: 0, high: 0, medium: 0, low: 0 }
}

export function countBySeverity(findings: AnalysisFinding[]): Record<FindingSeverity, number> {
  const counts = emptyCounts()
  for (const finding of findings) counts[finding.severity] += finding.occurrences
  return counts
}

export function buildHealth(findings: AnalysisFinding[], analyzed: ReadonlySet<FindingCategory>): HealthSummary {
  const categories = new Map<FindingCategory, AnalysisFinding[]>()
  for (const category of analyzed) categories.set(category, [])
  for (const finding of findings) {
    const list = categories.get(finding.category) ?? []
    list.push(finding)
    categories.set(finding.category, list)
  }
  return {
    counts: countBySeverity(findings),
    categories: [...categories.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([category, list]) => {
        const penalty = list.reduce((sum, finding) => sum + SEVERITY_WEIGHTS[finding.severity] * CONFIDENCE_FACTORS[finding.confidence], 0)
        return {
          category,
          counts: countBySeverity(list),
          score: analyzed.has(category) ? Math.max(0, Math.round(100 - penalty)) : null,
        }
      }),
    scoring: {
      severityWeights: SEVERITY_WEIGHTS,
      confidenceFactors: CONFIDENCE_FACTORS,
      formula: 'Category score = max(0, 100 - sum of (severity weight x confidence factor) for each finding in the category). Findings that collapse repeated occurrences count once.',
    },
  }
}

const IMPACT: Record<FindingSeverity, Recommendation['impact']> = { critical: 'high', high: 'high', medium: 'medium', low: 'low' }
const IMPACT_WEIGHT: Record<Recommendation['impact'], number> = { high: 3, medium: 2, low: 1 }
const EFFORT_WEIGHT: Record<Recommendation['effort'], number> = { low: 1, medium: 2, high: 3 }

/** Rough effort to act on a rule. Anything not listed is medium. */
const EFFORT: Record<string, Recommendation['effort']> = {
  'FX-PERF-001': 'high', 'FX-PERF-002': 'low', 'FX-PERF-003': 'low', 'FX-PERF-004': 'medium',
  'FX-PERF-005': 'low', 'FX-DELEG-001': 'medium', 'FX-DELEG-002': 'medium',
  'FX-READ-001': 'medium', 'FX-READ-002': 'medium', 'FX-STATE-001': 'high',
  'FX-ACC-001': 'low', 'FX-ACC-002': 'low', 'TH-CONTRAST-001': 'low', 'TH-COLOR-001': 'medium',
  'TH-LAYOUT-001': 'high', 'TH-CLASSIC-001': 'high', 'TH-FONT-001': 'medium',
  'ENG-001': 'low', 'PERF-001': 'low', 'PERF-002': 'low', 'PERF-003': 'medium', 'PERF-004': 'medium',
  'ENV-001': 'low', 'ENV-002': 'low', 'ENV-003': 'low', 'ENV-004': 'low', 'ENV-005': 'low',
  'CONN-001': 'low', 'CONN-002': 'low', 'PUB-001': 'low', 'PUB-002': 'low', 'PUB-003': 'low',
  'PUB-004': 'low', 'FLW-STATE-001': 'low', 'ALM-002': 'low', 'ALM-003': 'low',
}

const CONFIDENCE_RANK: Record<Confidence, number> = { high: 0, medium: 1, low: 2 }

/** One recommendation per rule, ranked by impact x confidence x reach, divided by effort. */
export function buildRecommendations(findings: AnalysisFinding[]): Recommendation[] {
  const groups = new Map<string, AnalysisFinding[]>()
  for (const finding of findings) groups.set(finding.ruleId, [...(groups.get(finding.ruleId) ?? []), finding])

  const recommendations: Recommendation[] = []
  for (const [ruleId, group] of groups) {
    const definition = getRule(ruleId)
    const worst = SEVERITIES.find((severity) => group.some((finding) => finding.severity === severity)) ?? 'low'
    const confidence = group
      .filter((finding) => finding.severity === worst)
      .map((finding) => finding.confidence)
      .sort((a, b) => CONFIDENCE_RANK[b] - CONFIDENCE_RANK[a])[0] ?? 'medium'
    const affected = group.reduce((sum, finding) => sum + finding.occurrences, 0)
    const impact = IMPACT[worst]
    const effort = EFFORT[ruleId] ?? 'medium'
    const priority = Math.round(((IMPACT_WEIGHT[impact] * CONFIDENCE_FACTORS[confidence] * (1 + Math.log2(affected))) / EFFORT_WEIGHT[effort]) * 100) / 100
    recommendations.push({
      id: ruleId,
      title: definition.title,
      impact,
      effort,
      confidence,
      rationale: definition.why,
      docUrl: definition.docUrl,
      ruleIds: [ruleId],
      affected,
      priority,
    })
  }
  return recommendations.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))
}
