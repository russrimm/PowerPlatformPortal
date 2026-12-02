import type {
  DriftBaseline,
  DriftFact,
  DriftFinding,
  DriftReport,
  DriftSeverity,
  DriftSignalId,
  DriftSignalReport,
  DriftSignalResult,
  DriftSnapshot,
  DriftValue,
} from './types'
import { DRIFT_SIGNALS, getDriftSignalDefinition } from './types'

/**
 * Signal-agnostic drift differ.
 *
 * Compares an approved baseline against a freshly collected snapshot and emits
 * one {@link DriftFinding} per changed attribute (not per changed fact), so the
 * UI can show exactly which knob moved rather than "this environment changed".
 *
 * Design rules:
 *  - Only `attributes` participate in the diff. `context` is display-only, so a
 *    collector can surface volatile fields (timestamps, consumed counters)
 *    without generating drift noise.
 *  - A signal that failed to collect never produces findings. Treating an
 *    unavailable API as "everything was removed" would be actively misleading.
 *  - A signal absent from the baseline produces no findings either — there is
 *    nothing to compare against, and reporting every fact as `added` would bury
 *    the real drift.
 */

function factIndex(facts: readonly DriftFact[]): Map<string, DriftFact> {
  const index = new Map<string, DriftFact>()
  for (const fact of facts) index.set(fact.key, fact)
  return index
}

function severityForAttribute(signal: DriftSignalId, attribute: string): DriftSeverity {
  const definition = getDriftSignalDefinition(signal)
  return definition.attributeSeverity?.[attribute] ?? definition.defaultChangeSeverity
}

/**
 * Numbers are compared with a relative tolerance so a consumption counter
 * ticking from 1000 to 1001 does not register as drift. Everything else is
 * strict equality.
 */
const RELATIVE_TOLERANCE = 0.01

function valuesEqual(a: DriftValue, b: DriftValue): boolean {
  if (a === b) return true
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) && Number.isNaN(b)) return true
    const magnitude = Math.max(Math.abs(a), Math.abs(b))
    if (magnitude === 0) return true
    return Math.abs(a - b) / magnitude <= RELATIVE_TOLERANCE
  }
  return false
}

function diffFacts(
  signal: DriftSignalId,
  baselineFacts: readonly DriftFact[],
  currentFacts: readonly DriftFact[]
): DriftFinding[] {
  const definition = getDriftSignalDefinition(signal)
  const baselineIndex = factIndex(baselineFacts)
  const currentIndex = factIndex(currentFacts)
  const findings: DriftFinding[] = []

  for (const current of currentFacts) {
    const baseline = baselineIndex.get(current.key)
    if (!baseline) {
      findings.push({
        signal,
        kind: 'added',
        key: current.key,
        label: current.label,
        severity: definition.addedSeverity,
        details: { ...current.context, ...current.attributes },
      })
      continue
    }

    // Union of attribute names so an attribute that only exists on one side is
    // still reported rather than silently dropped.
    const attributes = new Set([
      ...Object.keys(baseline.attributes),
      ...Object.keys(current.attributes),
    ])

    for (const attribute of attributes) {
      const baselineValue = baseline.attributes[attribute] ?? null
      const currentValue = current.attributes[attribute] ?? null
      if (valuesEqual(baselineValue, currentValue)) continue

      findings.push({
        signal,
        kind: 'changed',
        key: current.key,
        label: current.label,
        attribute,
        baselineValue,
        currentValue,
        severity: severityForAttribute(signal, attribute),
      })
    }
  }

  for (const baseline of baselineFacts) {
    if (currentIndex.has(baseline.key)) continue
    findings.push({
      signal,
      kind: 'removed',
      key: baseline.key,
      label: baseline.label,
      severity: definition.removedSeverity,
    })
  }

  return findings
}

const SEVERITY_RANK: Record<DriftSeverity, number> = {
  high: 0,
  medium: 1,
  low: 2,
  info: 3,
}

function sortFindings(findings: DriftFinding[]): DriftFinding[] {
  return findings.sort((a, b) => {
    const bySeverity = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    if (bySeverity !== 0) return bySeverity
    const byLabel = a.label.localeCompare(b.label)
    if (byLabel !== 0) return byLabel
    return (a.attribute ?? '').localeCompare(b.attribute ?? '')
  })
}

function signalResultIndex(
  signals: readonly DriftSignalResult[]
): Map<DriftSignalId, DriftSignalResult> {
  const index = new Map<DriftSignalId, DriftSignalResult>()
  for (const signal of signals) index.set(signal.signal, signal)
  return index
}

/** Identity of a finding across snapshots, ignoring the observed value. */
function findingIdentity(finding: DriftFinding): string {
  return `${finding.kind}|${finding.key}|${finding.attribute ?? ''}`
}

function findingsEquivalent(a: DriftFinding, b: DriftFinding): boolean {
  if (findingIdentity(a) !== findingIdentity(b)) return false
  // A value that drifted again is a *new* finding, so the clock restarts.
  return valuesEqual(a.currentValue ?? null, b.currentValue ?? null)
}

/**
 * Stamp each finding with the earliest snapshot that already showed it.
 *
 * Every prior snapshot is re-diffed against the same baseline, then we walk
 * backwards from the newest looking for an unbroken run in which the identical
 * finding is present. The start of that run is the first observation. Requiring
 * the run to be unbroken matters: a setting that drifted, was corrected, and
 * then drifted again should be dated from the *second* departure, not the first.
 *
 * Snapshots are periodic, so this is when drift was first *seen*, not when the
 * upstream change was made. When the run reaches the oldest snapshot we retain,
 * the finding is flagged as an upper bound because it may predate our history.
 */
function dateFindings(
  signal: DriftSignalId,
  findings: DriftFinding[],
  baselineFacts: readonly DriftFact[],
  priorSnapshots: readonly DriftSnapshot[],
  capturedAt: string
): DriftFinding[] {
  if (findings.length === 0) return findings

  // Oldest first. A snapshot where the signal failed to collect carries no
  // evidence either way, so it is skipped rather than treated as "no drift".
  const timeline = priorSnapshots
    .map((entry) => {
      const result = entry.signals.find((candidate) => candidate.signal === signal)
      if (!result || result.status !== 'ok') return null
      return {
        capturedAt: entry.capturedAt,
        findings: diffFacts(signal, baselineFacts, result.facts),
      }
    })
    .filter((entry): entry is { capturedAt: string; findings: DriftFinding[] } => entry !== null)

  if (timeline.length === 0) {
    // No comparable history: all we know is that it is present in this capture.
    return findings.map((finding) => ({
      ...finding,
      firstObservedAt: capturedAt,
      firstObservedIsUpperBound: true,
    }))
  }

  return findings.map((finding) => {
    let firstObservedAt = capturedAt
    let index = timeline.length - 1

    for (; index >= 0; index -= 1) {
      const present = timeline[index].findings.some((candidate) =>
        findingsEquivalent(candidate, finding)
      )
      if (!present) break
      firstObservedAt = timeline[index].capturedAt
    }

    return {
      ...finding,
      firstObservedAt,
      // Ran off the start of the timeline — the drift may predate our history.
      firstObservedIsUpperBound: index < 0,
    }
  })
}

/**
 * Build the full drift report. When `baseline` is null every signal reports
 * zero findings and `hasBaseline` is false, which the UI renders as "capture a
 * baseline to start tracking drift".
 *
 * `history` is the retained snapshot series (any order). It is replayed against
 * the same baseline to date each finding — see {@link dateFindings}. Passing an
 * empty series is valid; findings then simply carry no observation time.
 */
export function buildDriftReport(
  snapshot: DriftSnapshot,
  baseline: DriftBaseline | null,
  history: readonly DriftSnapshot[] = []
): DriftReport {
  const currentIndex = signalResultIndex(snapshot.signals)
  const baselineIndex = baseline ? signalResultIndex(baseline.signals) : null

  // Oldest first, and never counting the capture we are currently reporting on.
  const priorSnapshots = [...history]
    .filter((entry) => entry.capturedAt < snapshot.capturedAt)
    .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))

  const signals: DriftSignalReport[] = DRIFT_SIGNALS.map((definition) => {
    const current = currentIndex.get(definition.id)
    const baselineSignal = baselineIndex?.get(definition.id) ?? null

    const status = current?.status ?? 'unavailable'
    const currentFacts = current?.facts ?? []

    // Only diff when both sides collected successfully. A failed collector must
    // not be reported as mass removal, and an uncollected baseline signal has
    // nothing meaningful to compare.
    const comparable =
      status === 'ok' && baselineSignal != null && baselineSignal.status === 'ok'

    const findings = comparable
      ? sortFindings(
          dateFindings(
            definition.id,
            diffFacts(definition.id, baselineSignal.facts, currentFacts),
            baselineSignal.facts,
            priorSnapshots,
            snapshot.capturedAt
          )
        )
      : []

    return {
      signal: definition.id,
      definition,
      status,
      note: current?.note,
      ...(current?.cause ? { cause: current.cause } : {}),
      ...(current?.requiredScopes ? { requiredScopes: current.requiredScopes } : {}),
      findings,
      currentCount: currentFacts.length,
      baselineCount: baselineSignal ? baselineSignal.facts.length : null,
    }
  })

  const totals = signals.reduce(
    (acc, signal) => {
      for (const finding of signal.findings) {
        acc[finding.severity] += 1
        acc.findings += 1
      }
      return acc
    },
    { high: 0, medium: 0, low: 0, info: 0, findings: 0 } as DriftReport['totals']
  )

  return {
    tenantId: snapshot.tenantId,
    capturedAt: snapshot.capturedAt,
    baselineApprovedAt: baseline?.approvedAt ?? null,
    baselineApprovedBy: baseline?.approvedBy ?? null,
    baselineLabel: baseline?.label ?? null,
    hasBaseline: baseline != null,
    oldestSnapshotAt: priorSnapshots[0]?.capturedAt ?? null,
    snapshotCount: priorSnapshots.length,
    signals,
    totals,
  }
}
