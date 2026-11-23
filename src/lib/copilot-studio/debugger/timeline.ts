// Per-turn and conversation-wide step statistics for the performance timeline.

import type { DebugStep, DebugTimelineSummary, DebugTurn } from './types'

/** Steps slower than this are flagged, matching the Copilot Agent Kit debugger. */
export const SLOW_STEP_THRESHOLD_MS = 10_000

export function flattenSteps(steps: DebugStep[]): DebugStep[] {
  const flat: DebugStep[] = []
  const visit = (list: DebugStep[]) => {
    for (const step of list) {
      flat.push(step)
      visit(step.children)
    }
  }
  visit(steps)
  return flat
}

export function isSlowStep(step: DebugStep): boolean {
  return step.durationMs !== undefined && step.durationMs > SLOW_STEP_THRESHOLD_MS
}

export function computeTimeline(turns: DebugTurn[]): DebugTimelineSummary {
  for (const turn of turns) {
    const steps = flattenSteps(turn.steps)
    const stats = turn.stats
    stats.stepCount = steps.length
    stats.failedCount = steps.filter((step) => step.status === 'failed').length
    stats.incompleteCount = steps.filter((step) => step.status === 'incomplete').length
    stats.slowStepCount = steps.filter(isSlowStep).length
    delete stats.slowest
    for (const step of steps) {
      if (step.durationMs === undefined) continue
      if (!stats.slowest || step.durationMs > stats.slowest.durationMs) {
        stats.slowest = { stepId: step.id, name: step.name, durationMs: step.durationMs }
      }
    }
  }
  return summarizeTurns(turns)
}

/** Aggregates already-computed per-turn statistics, for example for one session. */
export function summarizeTurns(turns: DebugTurn[]): DebugTimelineSummary {
  const summary: DebugTimelineSummary = {
    totalSteps: 0,
    failedCount: 0,
    incompleteCount: 0,
    slowStepCount: 0,
    slowStepThresholdMs: SLOW_STEP_THRESHOLD_MS,
  }
  for (const turn of turns) {
    const stats = turn.stats
    summary.totalSteps += stats.stepCount
    summary.failedCount += stats.failedCount
    summary.incompleteCount += stats.incompleteCount
    summary.slowStepCount += stats.slowStepCount
    if (stats.slowest && (!summary.slowest || stats.slowest.durationMs > summary.slowest.durationMs)) {
      summary.slowest = { ...stats.slowest, turnIndex: turn.index }
    }
  }
  return summary
}
