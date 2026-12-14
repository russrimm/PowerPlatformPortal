import 'server-only'
import { analyzeExtraction, analyzeSolution, type AnalyzeOptions } from './analyze'
import { emptyExtraction } from './extract'
import type { SolutionAnalysis, SolutionAnalysisResponse } from './types'
import { logger } from '@/lib/logger'

export { analyzeExtraction, analyzeSolution } from './analyze'
export { extractSolution, emptyExtraction } from './extract'
export { analyzeCanvasApp, analyzeCanvasApps } from './canvas-app'
export { buildInventory, parseManifest } from './components'
export { scanSecurity } from './security'
export { AiAnalysisError, resolveEndpoint } from './ai'
export type * from './types'

/** Wraps an analysis in the response envelope shared by the analyze routes. */
export function toAnalysisResponse(analysis: SolutionAnalysis): SolutionAnalysisResponse {
  return {
    success: true,
    // The AI summary is a separate, explicit step (see the ai route). Nothing is sent to a model here.
    analysis: null,
    metadata: { ...analysis, tokensUsed: 0, briefTokens: 0 },
  }
}

/**
 * Runs extraction and deterministic analysis. No AI is involved.
 *
 * @param buffer Raw solution `.zip` bytes.
 * @param options Provenance for the report, and optional Dataverse metadata.
 * @throws When the archive cannot be read.
 */
export async function analyzeSolutionArchive(buffer: Buffer, options: AnalyzeOptions): Promise<SolutionAnalysisResponse> {
  const analysis = analyzeSolution(buffer, options)
  logger.debug(
    '[Solution Analysis] %d files, %d flows, %d canvas apps, %d findings',
    analysis.statistics.totalFiles,
    analysis.statistics.flowsLinted,
    analysis.statistics.canvasAppsAnalyzed,
    analysis.statistics.totalFindings,
  )
  return toAnalysisResponse(analysis)
}

/** Analysis from Dataverse metadata only, used when no package could be exported. */
export function analyzeMetadataOnly(options: AnalyzeOptions): SolutionAnalysisResponse {
  return toAnalysisResponse(analyzeExtraction(emptyExtraction(), { ...options, source: 'dataverse-metadata' }))
}
