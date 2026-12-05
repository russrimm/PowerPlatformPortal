/**
 * Canvas App (`.msapp`) analysis entry points.
 *
 * Parsing lives in `canvas-parse.ts`, rule evaluation in `canvas-rules.ts`, and
 * the rule catalog in `rules.ts`.
 */
export { analyzeCanvasApp, analyzeCanvasApps, analyzeParsedApp } from './canvas-rules'
export { parseCanvasApp } from './canvas-parse'
