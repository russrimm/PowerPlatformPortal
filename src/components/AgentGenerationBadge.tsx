import React from 'react'

/**
 * Agent generation, derived from the Copilot Studio inventory API's
 * `properties.isCLIAgent` (microsoft.copilotstudio/agents in Azure Resource Graph).
 *
 *   true            -> Modern agent
 *   false / absent  -> Classic agent
 *   null/undefined  -> generation unknown (inventory enrichment unavailable)
 */
export type AgentGeneration = 'Modern' | 'Classic'

export function agentGenerationFrom(
  isCLIAgent: boolean | null | undefined
): AgentGeneration | null {
  if (isCLIAgent === true) return 'Modern'
  if (isCLIAgent === false) return 'Classic'
  return null
}

interface Props {
  isCLIAgent: boolean | null | undefined
  /** `pill` matches the card/detail treatment; `compact` suits dense table rows. */
  variant?: 'pill' | 'compact'
  /** Append the word "agent" after the generation. */
  withSuffix?: boolean
  className?: string
}

/**
 * Renders the Modern/Classic generation badge. Returns null when the generation
 * is unknown so callers never show a misleading label.
 */
export default function AgentGenerationBadge({
  isCLIAgent,
  variant = 'pill',
  withSuffix = false,
  className = '',
}: Props) {
  const generation = agentGenerationFrom(isCLIAgent)
  if (!generation) return null

  const label = withSuffix ? `${generation} agent` : generation
  const title =
    generation === 'Modern'
      ? 'Modern agent (isCLIAgent = true)'
      : 'Classic agent (isCLIAgent = false)'

  if (variant === 'compact') {
    return (
      <span
        title={title}
        className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none ${
          generation === 'Modern'
            ? 'border-portal-accent-violet-border bg-portal-accent-violet-bg text-portal-accent-violet-fg'
            : 'border-slate-300 bg-slate-100 text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300'
        } ${className}`}
      >
        {label}
      </span>
    )
  }

  return (
    <span
      title={title}
      className={`portal-pill inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
        generation === 'Modern'
          ? 'border-portal-accent-violet-border bg-portal-accent-violet-bg text-portal-accent-violet-fg'
          : ''
      } ${className}`}
    >
      {label}
    </span>
  )
}
