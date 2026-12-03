import type { ComponentKeyMatch } from './sources.server'
import type { AgentConnectionRow, AgentSourceState } from './types'

/**
 * Pure assembly of the per-agent Application Insights view. The connection
 * strings are read and parsed on the server before this runs, so only parsed
 * identifiers reach it and only a component name and ARM ID leave it.
 */

export type SettingRead =
  | { kind: 'connection'; instrumentationKey: string | null; applicationId: string | null }
  | { kind: 'not_set' }
  | { kind: 'failed'; status: 'no_access' | 'not_found' | 'unavailable' | 'not_read' }

export interface AgentSettingResult {
  agentId: string
  agentName: string
  read: SettingRead
}

export const AGENT_NOTES = {
  notSet: 'This agent has no Application Insights connection of its own.',
  noAccess: "Copilot Studio did not show this agent's setting to your account.",
  notFound: 'Copilot Studio did not find this agent (it may have been deleted).',
  unavailable: 'The setting could not be read right now.',
  notRead: 'Not read; see the source notes above.',
  noKey: 'The setting has no recognizable instrumentation key or application ID, so no resource could be matched.',
  invisible:
    'Reports to an Application Insights resource you cannot see through Azure Resource Graph (Reader access to its ' +
    'subscription is needed), or to one in another tenant.',
  lookupFailed: 'The resource could not be identified because the Azure Resource Graph lookup did not complete; see the source notes above.',
} as const

function matchComponent(read: Extract<SettingRead, { kind: 'connection' }>, components: readonly ComponentKeyMatch[]): ComponentKeyMatch | null {
  const byKey = read.instrumentationKey
    ? components.find((component) => component.instrumentationKey === read.instrumentationKey)
    : undefined
  if (byKey) return byKey
  const byApplication = read.applicationId
    ? components.find((component) => component.applicationId === read.applicationId)
    : undefined
  return byApplication ?? null
}

/**
 * One row per agent. `components` is null when the Resource Graph lookup itself
 * failed, so a setting is reported as unidentified rather than as "no match".
 */
export function assembleAgentRows(
  results: readonly AgentSettingResult[],
  components: readonly ComponentKeyMatch[] | null,
): AgentConnectionRow[] {
  return results.map(({ agentId, agentName, read }): AgentConnectionRow => {
    const row = (status: AgentConnectionRow['status'], note: string | null, component: AgentConnectionRow['component'] = null) =>
      ({ agentId, agentName, status, note, component })
    if (read.kind === 'not_set') return row('not_set', AGENT_NOTES.notSet)
    if (read.kind === 'failed') {
      const note = { no_access: AGENT_NOTES.noAccess, not_found: AGENT_NOTES.notFound, unavailable: AGENT_NOTES.unavailable, not_read: AGENT_NOTES.notRead }[read.status]
      return row(read.status, note)
    }
    if (!read.instrumentationKey && !read.applicationId) return row('unresolved', AGENT_NOTES.noKey)
    if (components === null) return row('unresolved', AGENT_NOTES.lookupFailed)
    const match = matchComponent(read, components)
    return match
      ? row('connected', null, { resourceId: match.resourceId, name: match.name })
      : row('unresolved', AGENT_NOTES.invisible)
  })
}

/** True when every source answered and no agent was left unread, so the result is safe to cache. */
export function isCompleteResult(sources: readonly AgentSourceState[], rows: readonly AgentConnectionRow[]): boolean {
  return sources.every((source) => source.status === 'ok') &&
    rows.every((row) => row.status !== 'unavailable' && row.status !== 'not_read')
}
