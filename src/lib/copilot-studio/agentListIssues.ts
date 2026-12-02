import type { CopilotStudioAgentsIssue, CopilotStudioAgentsMeta } from '@/types/agentAnalytics'

/**
 * Client-safe wording for the reasons the Copilot Studio agent list is
 * incomplete. One line per cause, with environment names grouped so a tenant
 * with many failing environments still produces a short, readable list.
 */

const MAX_NAMED_ENVIRONMENTS = 5

function environmentLabel(issue: CopilotStudioAgentsIssue): string {
  return issue.environmentName || issue.environmentId || 'an environment'
}

function listEnvironments(issues: CopilotStudioAgentsIssue[]): string {
  const names = [...new Set(issues.map(environmentLabel))]
  const shown = names.slice(0, MAX_NAMED_ENVIRONMENTS).join(', ')
  return names.length > MAX_NAMED_ENVIRONMENTS ? `${shown}, and ${names.length - MAX_NAMED_ENVIRONMENTS} more` : shown
}

function select(
  issues: CopilotStudioAgentsIssue[],
  scope: CopilotStudioAgentsIssue['scope'],
  codes: CopilotStudioAgentsIssue['code'][],
): CopilotStudioAgentsIssue[] {
  return issues.filter((issue) => issue.scope === scope && codes.includes(issue.code))
}

export function describeAgentListIssues(meta: CopilotStudioAgentsMeta | null | undefined): string[] {
  if (!meta || meta.complete || meta.issues.length === 0) return []
  const lines: string[] = []
  const { issues } = meta

  const inventoryUnavailable = select(issues, 'inventory', ['unavailable'])
  if (inventoryUnavailable.length > 0) {
    lines.push('The Power Platform inventory could not be read, so the agent list may be missing agents.')
  }
  const inventoryPartial = select(issues, 'inventory', ['partial'])
  if (inventoryPartial.length > 0) {
    lines.push('The Power Platform inventory stopped responding part-way through, so some agents are missing.')
  }
  const inventoryTruncated = select(issues, 'inventory', ['truncated'])
  if (inventoryTruncated.length > 0) {
    lines.push('The inventory page limit was reached, so this list is a subset of your agents.')
  }
  if (select(issues, 'environments', ['unavailable']).length > 0) {
    lines.push('The environment list could not be read, so environment names and Dataverse details are unavailable.')
  }

  const forbidden = select(issues, 'dataverse', ['forbidden'])
  if (forbidden.length > 0) {
    lines.push(
      `Dataverse refused access for ${listEnvironments(forbidden)}. Status, authentication, and publishing details ` +
      'are unknown there until your account has a Dataverse security role in that environment.',
    )
  }
  const consent = select(issues, 'dataverse', ['consent_required'])
  if (consent.length > 0) {
    lines.push(
      `Dataverse details for ${listEnvironments(consent)} need administrator consent: an administrator must grant this ` +
      'portal the delegated Dataverse (Dynamics CRM) user_impersonation permission. Signing in again will not fix this.',
    )
  }
  const reauth = select(issues, 'dataverse', ['reauth_required'])
  if (reauth.length > 0) {
    lines.push(`Sign in again to load Dataverse details for ${listEnvironments(reauth)}.`)
  }
  const unavailable = select(issues, 'dataverse', ['unavailable'])
  if (unavailable.length > 0) {
    lines.push(
      `Dataverse details could not be loaded for ${listEnvironments(unavailable)}. ` +
      'Status, authentication, and publishing details are unknown there.',
    )
  }

  const transcriptsForbidden = select(issues, 'transcripts', ['forbidden'])
  if (transcriptsForbidden.length > 0) {
    lines.push(
      `Your account has no read access to conversation transcripts in ${listEnvironments(transcriptsForbidden)}, so ` +
      'conversation counts are unavailable there. Ask an administrator to assign you the Bot Transcript Viewer ' +
      'security role in that environment.',
    )
  }
  const transcriptsReauth = select(issues, 'transcripts', ['reauth_required'])
  if (transcriptsReauth.length > 0) {
    lines.push(`Sign in again to load conversation counts for ${listEnvironments(transcriptsReauth)}.`)
  }
  const transcriptsUnavailable = select(issues, 'transcripts', ['unavailable'])
  if (transcriptsUnavailable.length > 0) {
    lines.push(
      `Conversation counts for ${listEnvironments(transcriptsUnavailable)} could not be read because Dataverse ` +
      'returned an error or did not respond. Reload to try again.',
    )
  }
  const transcriptsTruncated = select(issues, 'transcripts', ['truncated', 'partial'])
  if (transcriptsTruncated.length > 0) {
    lines.push(`Conversation counts for ${listEnvironments(transcriptsTruncated)} are lower bounds because the read stopped early.`)
  }

  return lines
}
