import 'server-only'
import { AiAnalysisError, requestAnalysis } from './ai'
import { analyzeSolution } from './analyze'
import { buildAnalysisBrief } from './brief'
import type { SolutionAnalysisResponse, SolutionSource } from './types'
import { logger } from '@/lib/logger'

export { analyzeSolution } from './analyze'
export { buildAnalysisBrief } from './brief'
export { extractSolution } from './extract'
export { analyzeCanvasApp, analyzeCanvasApps } from './canvas-app'
export { buildInventory, parseManifest } from './components'
export { scanSecurity } from './security'
export { AiAnalysisError, resolveEndpoint } from './ai'
export type * from './types'

/**
 * Runs the full pipeline: extract, analyze deterministically, then summarize
 * with AI.
 *
 * The AI step is best-effort. When it fails, the deterministic analysis is still
 * returned with `analysisError` set, so the caller can render real findings
 * rather than an error page.
 *
 * @param buffer Raw solution `.zip` bytes.
 * @param options Provenance for the report.
 * @throws When the archive cannot be read. AI failures do not throw.
 */
export async function analyzeSolutionArchive(
  buffer: Buffer,
  options: { source: SolutionSource; fileName: string; deadline?: number },
): Promise<SolutionAnalysisResponse> {
  const analysis = analyzeSolution(buffer, options)
  const { brief, approximateTokens, truncated } = buildAnalysisBrief(analysis)

  if (truncated) {
    analysis.warnings.push(
      'The findings exceeded the AI analysis budget, so the lowest-priority evidence was omitted from the summary. The structured findings below remain complete.',
    )
  }

  logger.debug(
    '[Solution Analysis] %s: %d files, %d flows, %d canvas apps, %d security findings, ~%d prompt tokens',
    options.fileName,
    analysis.statistics.totalFiles,
    analysis.statistics.flowsLinted,
    analysis.statistics.canvasAppsAnalyzed,
    analysis.statistics.securityFindings,
    approximateTokens,
  )

  try {
    const result = await requestAnalysis(brief, approximateTokens, options.deadline)
    return {
      success: true,
      analysis: result.analysis,
      metadata: {
        ...analysis,
        tokensUsed: result.tokensUsed,
        briefTokens: approximateTokens,
        model: result.model,
      },
    }
  } catch (error) {
    const message =
      error instanceof AiAnalysisError
        ? error.message
        : error instanceof Error
          ? error.message
          : 'The AI summary could not be generated.'

    console.error('[Solution Analysis] AI summary failed: %s', message)

    return {
      success: true,
      analysis: null,
      analysisError: message,
      metadata: {
        ...analysis,
        tokensUsed: 0,
        briefTokens: approximateTokens,
      },
    }
  }
}
