'use client'

import { useId, useState, type FormEvent } from 'react'

import {
  RECLAMATION_DAYS_MAX,
  RECLAMATION_DAYS_MIN,
  RECLAMATION_DAY_PRESETS,
  ReclamationDaysSchema,
} from '@/lib/schemas/power-platform-license-reclamation'

export interface PeriodControlProps {
  days: number
  onChange: (days: number) => void
  disabled?: boolean
}

function CustomDaysForm({ days, onChange, disabled }: Required<PeriodControlProps>) {
  const inputId = useId()
  const errorId = useId()
  const [custom, setCustom] = useState(String(days))
  const [error, setError] = useState<string | null>(null)

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const parsed = ReclamationDaysSchema.safeParse(custom.trim())
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Enter a valid number of days.')
      return
    }
    setError(null)
    onChange(parsed.data)
  }

  return (
    <form onSubmit={apply} noValidate className="flex flex-wrap items-end gap-2">
      <div className="space-y-1">
        <label htmlFor={inputId} className="block text-xs font-medium text-[color:var(--portal-standard-muted)]">
          Custom number of days ({RECLAMATION_DAYS_MIN} to {RECLAMATION_DAYS_MAX})
        </label>
        <input
          id={inputId}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          className="portal-input w-32"
          value={custom}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            setCustom(event.target.value)
            setError(null)
          }}
        />
      </div>
      <button type="submit" className="portal-btn portal-btn-secondary portal-btn-sm" disabled={disabled}>
        Apply
      </button>
      {error && (
        <p id={errorId} role="alert" className="basis-full text-sm text-[color:var(--portal-standard-danger-fg)]">
          {error}
        </p>
      )}
    </form>
  )
}

/** Inactivity period: four presets plus a custom whole number of days, validated with the same schema as the API. */
export default function PeriodControl({ days, onChange, disabled = false }: PeriodControlProps) {
  const labelId = useId()

  return (
    <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
      <div role="group" aria-labelledby={labelId} className="space-y-1">
        <p id={labelId} className="text-xs font-medium text-[color:var(--portal-standard-muted)]">
          No use for more than
        </p>
        <div className="flex flex-wrap gap-2">
          {RECLAMATION_DAY_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className={`portal-btn portal-btn-sm ${days === preset ? 'portal-btn-primary' : 'portal-btn-secondary'}`}
              aria-pressed={days === preset}
              disabled={disabled}
              onClick={() => onChange(preset)}
            >
              {preset} days
            </button>
          ))}
        </div>
      </div>

      {/* Keyed by the applied period so the field follows a preset or a shared link and drops a stale error. */}
      <CustomDaysForm key={days} days={days} onChange={onChange} disabled={disabled} />
    </div>
  )
}
