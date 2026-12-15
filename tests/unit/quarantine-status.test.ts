import { describe, expect, it } from 'vitest'

import {
  QUARANTINE_STATUS_LOADING,
  quarantineStatusFromProbe,
  summarizeQuarantine,
} from '@/app/power-platform/environments/modals/utils/quarantineStatus'

describe('quarantineStatusFromProbe', () => {
  it('reads a confirmed state', () => {
    expect(quarantineStatusFromProbe(true, { isQuarantined: true })).toEqual({ isQuarantined: true, loading: false, unknown: false })
    expect(quarantineStatusFromProbe(true, { isQuarantined: false })).toEqual({ isQuarantined: false, loading: false, unknown: false })
  })

  it.each([
    ['a failed read', false, { isQuarantined: false }],
    ['a body without the flag', true, {}],
    ['a non-boolean flag', true, { isQuarantined: 'false' }],
    ['an agent Copilot Studio does not track', true, { isQuarantined: false, quarantineStatusUnavailable: true }],
    ['no body', true, null],
  ])('is unknown, never "not quarantined", for %s', (_name, ok, body) => {
    expect(quarantineStatusFromProbe(ok, body)).toEqual({ isQuarantined: false, loading: false, unknown: true })
  })
})

describe('summarizeQuarantine', () => {
  it('counts quarantined, still-loading, and unreadable agents separately', () => {
    const summary = summarizeQuarantine(['a', 'b', 'c', 'd', 'e'], {
      a: { isQuarantined: true, loading: false, unknown: false },
      b: { isQuarantined: false, loading: false, unknown: false },
      c: { isQuarantined: false, loading: false, unknown: true },
      d: QUARANTINE_STATUS_LOADING,
    })
    // `e` has no status yet, so it is still being checked.
    expect(summary).toEqual({ quarantined: 1, loading: 2, unknown: 1 })
  })
})
