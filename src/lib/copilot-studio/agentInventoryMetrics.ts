import type { CopilotStudioAgent } from '@/types/agentAnalytics'

/**
 * Metric rules for the Copilot Studio inventory dashboards. Kept separate from
 * the React components so the field choices are testable and shared.
 */

/** Dataverse `bot.authenticationmode` choices. */
export const AUTHENTICATION_MODE_LABELS: Record<number, string> = {
  0: 'Unspecified',
  1: 'None',
  2: 'Integrated',
  3: 'Custom Entra ID',
  4: 'Generic OAuth2',
}

/**
 * A null mode means the Dataverse bot record could not be read. That is Unknown,
 * which is different from the documented "Unspecified" choice (0).
 */
export function authenticationModeLabel(mode: number | null | undefined): string {
  if (mode == null) return 'Unknown'
  return AUTHENTICATION_MODE_LABELS[mode] ?? `Mode ${mode}`
}

/**
 * An agent counts as published once it has a last-published time (Dataverse
 * `bot.publishedon`, or the inventory `lastPublishedAt` when Dataverse could
 * not be read). `bot.componentstate` is a solution-layer value documented as
 * "for internal use only" and is Published for agents that were never published,
 * so it is deliberately not used.
 */
export function isAgentPublished(agent: Pick<CopilotStudioAgent, 'publishedon'>): boolean {
  return Boolean(agent.publishedon)
}
