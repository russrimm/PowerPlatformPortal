interface InventoryAxisTickProps {
  x?: number | string
  y?: number | string
  payload?: { value?: string }
  maxCharacters?: number
}

export function InventoryAxisTick({ x, y, payload, maxCharacters = 18 }: InventoryAxisTickProps) {
  const name = payload?.value ?? ''
  return (
    <text x={x} y={y} dy="0.32em" textAnchor="end" fontSize={11} fontWeight={500}
      fill="var(--portal-standard-text)" aria-label={name}>
      <title>{name}</title>
      {name.length > maxCharacters ? `${name.slice(0, maxCharacters - 3)}...` : name}
    </text>
  )
}
