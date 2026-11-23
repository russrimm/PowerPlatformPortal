import { enforcementRules, type EnforcementRules } from '../governance'

export default function EnforcementFields({ rules, onChange, disabled }: {
  rules: EnforcementRules
  onChange: (rules: EnforcementRules) => void
  disabled?: boolean
}) {
  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="mb-3 font-semibold">When capacity runs out</legend>
      {enforcementRules.map(({ key, label, description }) => (
        <label key={key} className="portal-choice-row flex cursor-pointer items-start gap-3 rounded-lg p-3">
          <input
            className="mt-1 size-4 shrink-0"
            type="checkbox"
            checked={rules[key]}
            onChange={(event) => onChange({ ...rules, [key]: event.target.checked })}
          />
          <span className="min-w-0 text-sm">
            <span className="block font-medium">{label}</span>
            <span className="mt-1 block">{description}</span>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

export function RulesSummary({ rules }: { rules: EnforcementRules }) {
  return (
    <ul className="space-y-2 text-sm">
      {enforcementRules.map(({ key, label }) => (
        <li key={key} className="flex justify-between gap-4">
          <span>{label}</span><strong>{rules[key] ? 'On' : 'Off'}</strong>
        </li>
      ))}
    </ul>
  )
}
