import type { QuarantineStatus } from '../types/botTypes'

/**
 * Turns one quarantine probe into a status the agents modal can show.
 *
 * A probe that failed, returned an unexpected body, or reported that Copilot
 * Studio does not track the agent says nothing about quarantine. It is `unknown`,
 * never "not quarantined": a quarantined agent that looks Active invites the wrong
 * action and hides a disabled agent from the count.
 */
export function quarantineStatusFromProbe(ok: boolean, body: unknown): QuarantineStatus {
  if (ok && typeof body === 'object' && body !== null) {
    const { isQuarantined, quarantineStatusUnavailable } = body as { isQuarantined?: unknown, quarantineStatusUnavailable?: unknown }
    if (quarantineStatusUnavailable !== true && typeof isQuarantined === 'boolean') {
      return { isQuarantined, loading: false, unknown: false }
    }
  }
  return { isQuarantined: false, loading: false, unknown: true }
}

/** The state to show while a probe is in flight. */
export const QUARANTINE_STATUS_LOADING: QuarantineStatus = { isQuarantined: false, loading: true, unknown: false }

/**
 * Counts for the modal's summary: agents known to be quarantined, agents still being
 * checked, and agents whose status could not be read.
 */
export function summarizeQuarantine(
  botIds: readonly string[],
  statuses: Readonly<Record<string, QuarantineStatus | undefined>>,
): { quarantined: number, loading: number, unknown: number } {
  let quarantined = 0
  let loading = 0
  let unknown = 0
  for (const id of botIds) {
    const status = statuses[id]
    if (!status || status.loading) loading++
    else if (status.unknown) unknown++
    else if (status.isQuarantined) quarantined++
  }
  return { quarantined, loading, unknown }
}
