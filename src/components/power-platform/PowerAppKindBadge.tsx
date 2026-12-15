import { POWER_APP_KIND_INFO, type PowerAppKind } from '@/lib/power-platform/powerAppKinds'

interface PowerAppKindBadgeProps {
  kind: PowerAppKind
  /** Overrides the kind label, for example the raw type of an unrecognized app. */
  label?: string
  /** Subtype refinement shown after the label, such as "Vibe app". */
  detail?: string
}

/** Type pill for a Power Apps kind. The text label carries the meaning; the color is only a cue. */
export function PowerAppKindBadge({ kind, label, detail }: PowerAppKindBadgeProps) {
  const info = POWER_APP_KIND_INFO[kind]
  return (
    <span className={`portal-badge ${info.badgeClass}`} title={info.description}>
      {label || info.label}
      {detail ? <span className="font-normal"> · {detail}</span> : null}
    </span>
  )
}

export default PowerAppKindBadge
