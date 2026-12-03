/**
 * Runs the probes: bounded in time and in concurrency, in an order that lets
 * one probe use what another found, and without letting any single failure
 * look like success.
 *
 * - Each probe has its own deadline; the whole run has another. A probe that
 *   is still running at its deadline is reported as a timeout. A probe that has
 *   not started when the run deadline passes is reported as not run.
 * - At most `concurrency` probes run at once.
 * - A probe that throws is reported as unavailable. Its error text is neither
 *   returned nor logged, because it can carry tokens or host names.
 */

import { MANUAL_STEPS, PROBES, LIMITS, type ProbeDefinition } from './catalog'
import { outcome, type ProbeOutcome } from './classify'
import { createProbeContext, PROBE_IMPLEMENTATIONS, type SetupVerificationDeps } from './probes'
import { summarize } from './summary'
import type { ProbeResult, SetupVerificationReport } from './types'

export interface RunOptions {
  perProbeTimeoutMs?: number
  runDeadlineMs?: number
  concurrency?: number
}

export const DEFAULT_PER_PROBE_TIMEOUT_MS = 12_000
export const DEFAULT_RUN_DEADLINE_MS = 45_000
export const DEFAULT_CONCURRENCY = 4

function createGate(limit: number) {
  let active = 0
  const waiting: Array<() => void> = []
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    // A finishing task hands its slot straight to the next one, so the limit is never exceeded.
    if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve))
    else active++
    try {
      return await task()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }
}

function toResult(
  definition: Pick<ProbeDefinition, 'id' | 'area' | 'label' | 'requirement'>,
  automated: boolean,
  result: ProbeOutcome,
  latencyMs: number | null,
): ProbeResult {
  return {
    id: definition.id,
    area: definition.area,
    label: definition.label,
    requirement: definition.requirement,
    automated,
    status: result.status,
    reason: result.reason,
    coverage: result.status === 'passed' ? (result.coverage ?? 'complete') : 'partial',
    latencyMs,
    facts: result.facts ?? [],
    ...(result.storageReason ? { storageReason: result.storageReason } : {}),
  }
}

export function manualResults(): ProbeResult[] {
  return MANUAL_STEPS.map(step => toResult(step, false, outcome('not_run', 'manual_only'), null))
}

export async function runSetupVerification(
  deps: SetupVerificationDeps,
  options: RunOptions = {},
): Promise<SetupVerificationReport> {
  const perProbeTimeoutMs = options.perProbeTimeoutMs ?? DEFAULT_PER_PROBE_TIMEOUT_MS
  const runDeadlineMs = options.runDeadlineMs ?? DEFAULT_RUN_DEADLINE_MS
  const startedAt = deps.now()

  const runSignal = AbortSignal.timeout(runDeadlineMs)
  const context = createProbeContext(deps, runSignal)
  const gate = createGate(Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY))
  const pending = new Map<string, Promise<ProbeResult>>()

  const execute = async (definition: ProbeDefinition): Promise<ProbeResult> => {
    // Order only: a probe still decides for itself what an earlier failure means.
    await Promise.all(definition.after.map(id => pending.get(id)))
    return gate(async () => {
      if (runSignal.aborted) return toResult(definition, true, outcome('not_run', 'run_deadline'), null)
      const probeStarted = deps.now()
      const probeSignal = AbortSignal.any([AbortSignal.timeout(perProbeTimeoutMs), runSignal])
      const implementation = PROBE_IMPLEMENTATIONS[definition.id]
      const timedOut = new Promise<ProbeOutcome>(resolve => {
        const onAbort = () => resolve(outcome('unavailable', 'timeout'))
        if (probeSignal.aborted) onAbort()
        else probeSignal.addEventListener('abort', onAbort, { once: true })
      })
      const finished = implementation({ ...context, signal: probeSignal }).catch((): ProbeOutcome => {
        console.error(`[SetupVerification] The ${definition.id} check failed unexpectedly.`)
        return outcome('unavailable', 'unexpected_response')
      })
      const result = await Promise.race([finished, timedOut])
      return toResult(definition, true, result, Math.max(0, deps.now() - probeStarted))
    })
  }

  for (const definition of PROBES) pending.set(definition.id, execute(definition))
  const automated = await Promise.all(PROBES.map(definition => pending.get(definition.id) as Promise<ProbeResult>))

  const probes = [...automated, ...manualResults()]
  const finishedAt = deps.now()
  return {
    version: 1,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date(finishedAt).toISOString(),
    durationMs: Math.max(0, finishedAt - startedAt),
    summary: summarize(probes),
    probes,
    limits: [...LIMITS],
  }
}
