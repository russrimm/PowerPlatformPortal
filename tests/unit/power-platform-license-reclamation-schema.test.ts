import { describe, expect, it } from 'vitest'

import {
  RECLAMATION_DAYS_DEFAULT,
  RECLAMATION_DAYS_MAX,
  RECLAMATION_DAYS_MIN,
  RECLAMATION_DAY_PRESETS,
  parseReclamationDays,
} from '@/lib/schemas/power-platform-license-reclamation'

describe('license reclamation inactivity period (N)', () => {
  it('defaults to 90 days when absent or empty', () => {
    expect(parseReclamationDays(null)).toEqual({ ok: true, days: RECLAMATION_DAYS_DEFAULT })
    expect(parseReclamationDays(undefined)).toEqual({ ok: true, days: 90 })
    expect(parseReclamationDays('')).toEqual({ ok: true, days: 90 })
  })

  it('accepts every preset and both bounds', () => {
    for (const preset of RECLAMATION_DAY_PRESETS) expect(parseReclamationDays(String(preset))).toEqual({ ok: true, days: preset })
    expect(parseReclamationDays(String(RECLAMATION_DAYS_MIN))).toEqual({ ok: true, days: 1 })
    expect(parseReclamationDays(String(RECLAMATION_DAYS_MAX))).toEqual({ ok: true, days: 730 })
  })

  it.each(['0', '731', '1000', '-5', '9.5', '1e2', '+30', ' 90', '90 ', '0090', 'abc', '١٢٣', '9999999999'])(
    'rejects %j with a message that names the valid range',
    (value) => {
      const result = parseReclamationDays(value)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.message).toContain('1 to 730')
    },
  )
})
