/**
 * Plain-language result of an evaluation run, for the guardrails page.
 *
 * The page must report what actually changed. An enforcement that failed, an
 * `alertOnly` guardrail, and a signal that could not be read each leave the
 * billing policy untouched, so none of them may read as "unlinked" or "no
 * breach".
 */

export interface EvaluationRunView {
  dryRun: boolean
  evaluations: {
    breached: boolean
    action: 'unlink' | 'alertOnly'
    error?: string
    policySignals: { budget: number | null; observed: number | null }[]
    outcomes: { unlinked: boolean; error?: string }[]
    /** Absent on evaluations stored before per-environment caps were reported. */
    capReadings?: {
      linked: boolean
      creditAvailable: boolean
      costAvailable: boolean
    }[]
  }[]
}

export interface EvaluationNotice {
  /** `problem` means the run did not do what the admin asked or could not verify it. */
  kind: 'info' | 'problem'
  message: string
}

const plural = (count: number) => `${count} environment${count === 1 ? '' : 's'}`

export function describeEvaluationRun(run: EvaluationRunView): EvaluationNotice {
  if (run.evaluations.length === 0) {
    return { kind: 'info', message: 'No enabled guardrail was evaluated.' }
  }

  const outcomes = run.evaluations.flatMap((e) => e.outcomes)
  const unlinked = outcomes.filter((o) => o.unlinked).length
  const failed = outcomes.filter((o) => o.error).length
  const breached = run.evaluations.some((e) => e.breached)
  const alertOnly = run.evaluations.some((e) => e.breached && e.action === 'alertOnly')
  const unreadable = run.evaluations.some((e) =>
    e.policySignals.some((s) => s.budget !== null && s.observed === null)
  )
  const evaluationFailed = run.evaluations.some((e) => Boolean(e.error))
  // A cap on a linked environment whose credit or cost signal was unavailable
  // was not checked, even though the policy-level budgets may be unset.
  const capUnchecked = run.evaluations.some((e) =>
    (e.capReadings ?? []).some((c) => c.linked && (!c.creditAvailable || !c.costAvailable))
  )
  // The signal breached but the evaluation failed before any target was
  // resolved, so nothing was (or would be) unlinked and the admin must know.
  const targetsUnresolved = run.evaluations.some(
    (e) => e.breached && Boolean(e.error) && e.outcomes.length === 0
  )

  if (!breached) {
    if (evaluationFailed || unreadable) {
      return {
        kind: 'problem',
        message:
          'No breach was detected, but a spend signal could not be read, so the limit was not fully checked. Review the latest evaluation.',
      }
    }
    if (capUnchecked) {
      return {
        kind: 'problem',
        message:
          'No breach was detected, but a limit could not be checked because the signal for an environment cap was unavailable. Review the latest evaluation.',
      }
    }
    return { kind: 'info', message: 'No budget breach detected.' }
  }

  if (targetsUnresolved) {
    const failedNote =
      !run.dryRun && failed > 0 ? ` ${plural(failed)} also could not be unlinked and remain billable.` : ''
    return {
      kind: 'problem',
      message: run.dryRun
        ? 'Budget breached, but the linked environments could not be determined, so the preview cannot show what would be unlinked. Review the latest evaluation.'
        : alertOnly
          ? `Budget breached, but the evaluation reported an error, so the affected environments could not be determined. The guardrail is set to alert only, so no environment was unlinked. Review the latest evaluation.${failedNote}`
          : `Budget breached, but the linked environments could not be determined, so nothing could be unlinked.${failedNote} Review the latest evaluation.`,
    }
  }

  if (run.dryRun) {
    return {
      kind: 'info',
      message: alertOnly
        ? 'Budget breached. This preview is set to alert only, so no environment would be unlinked.'
        : `Budget breached. ${plural(outcomes.length)} would be unlinked.`,
    }
  }

  if (failed > 0) {
    return {
      kind: 'problem',
      message: `Budget breached, but ${plural(failed)} could not be unlinked and remain billable. Review the latest evaluation.`,
    }
  }

  if (alertOnly && unlinked === 0) {
    return {
      kind: 'info',
      message: 'Budget breached. The guardrail is set to alert only, so no environment was unlinked.',
    }
  }

  return { kind: 'info', message: `Budget breached. ${plural(unlinked)} unlinked.` }
}
