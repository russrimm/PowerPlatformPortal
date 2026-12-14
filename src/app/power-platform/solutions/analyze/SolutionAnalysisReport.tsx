'use client'

import type { SolutionAnalysisResponse } from '@/lib/power-platform/solution-analysis/types'
import AnalysisReportView from './AnalysisReportView'

/**
 * The solution analysis report: summary, health, tabs for apps, formulas,
 * performance, environment variables, flows and components, prioritized
 * recommendations, downloads, and the optional AI summary. All of it is built
 * from the deterministic analysis, so it renders the same without AI.
 */
export default function SolutionAnalysisReport({ result, headingLevel = 2, environmentLabel }: {
  result: SolutionAnalysisResponse
  headingLevel?: 2 | 3 | 4
  /** Environment display name, already masked by the caller. */
  environmentLabel?: string
}) {
  return <AnalysisReportView result={result} headingLevel={headingLevel} environmentLabel={environmentLabel} />
}
