/**
 * Keeps verification runs from being used to hammer Microsoft services.
 *
 * - One run at a time per process. A second request while one is running is
 *   refused, not queued.
 * - One run per administrator and tenant every `MIN_INTERVAL_MS`.
 *
 * The portal's per-route request limit still applies before this. State lives on
 * `globalThis` so a dev-server module reload does not reset it. Keys are used
 * only inside the process and never returned.
 */

export const MIN_INTERVAL_MS = 15_000
/** A run that never reported back is treated as finished after this long, so one hang cannot block everyone. */
export const STALE_RUN_MS = 90_000

export type RunRefusal = { ok: false; code: 'run_in_progress' | 'too_soon'; retryAfterSeconds: number }
export type RunGrant = { ok: true; finish: () => void }

interface GuardState {
  runningSince: number | null
  lastStart: Map<string, number>
}

declare global {
  var __portalSetupVerificationGuard: GuardState | undefined
}

function state(): GuardState {
  globalThis.__portalSetupVerificationGuard ??= { runningSince: null, lastStart: new Map() }
  return globalThis.__portalSetupVerificationGuard
}

export function beginRun(key: string, now: number = Date.now()): RunGrant | RunRefusal {
  const guard = state()
  if (guard.runningSince !== null && now - guard.runningSince < STALE_RUN_MS) {
    return { ok: false, code: 'run_in_progress', retryAfterSeconds: Math.max(1, Math.ceil((STALE_RUN_MS - (now - guard.runningSince)) / 1000)) }
  }
  for (const [entry, at] of guard.lastStart) if (now - at > 10 * 60_000) guard.lastStart.delete(entry)
  const last = guard.lastStart.get(key)
  if (last !== undefined && now - last < MIN_INTERVAL_MS) {
    return { ok: false, code: 'too_soon', retryAfterSeconds: Math.max(1, Math.ceil((MIN_INTERVAL_MS - (now - last)) / 1000)) }
  }
  guard.runningSince = now
  guard.lastStart.set(key, now)
  let finished = false
  return {
    ok: true,
    finish() {
      if (finished) return
      finished = true
      if (guard.runningSince === now) guard.runningSince = null
    },
  }
}

/** Exposed for tests. */
export function _resetRunGuardForTests(): void {
  globalThis.__portalSetupVerificationGuard = undefined
}
