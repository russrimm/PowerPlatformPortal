/**
 * Eligibility and documentation links for upgrading an agent from the standard harness to the Microsoft
 * Copilot harness.
 *
 * Microsoft documents this upgrade as a prompt typed into the Copilot Studio home page. It has no public
 * API, deep link, or URL parameter, so the portal only estimates readiness (see `harnessUpgradeReadiness`).
 * It never creates a copy and never calls a Copilot Studio or Dataverse write API.
 *
 * Sources (preview documentation, as of 2026-11-24):
 * - https://learn.microsoft.com/en-us/microsoft-copilot-studio/upgrade-to-microsoft-copilot-from-standard-harness
 * - https://learn.microsoft.com/en-us/microsoft-copilot-studio/guidance/migrate-harness
 */

export const HARNESS_UPGRADE_DOCS_AS_OF = '2026-11-24'

const LEARN_BASE = 'https://learn.microsoft.com/en-us/microsoft-copilot-studio'

export interface UpgradeLearnLink {
  label: string
  href: string
}

export const UPGRADE_LEARN_LINKS = {
  upgrade: {
    label: 'Upgrade agents to the Microsoft Copilot harness (preview)',
    href: `${LEARN_BASE}/upgrade-to-microsoft-copilot-from-standard-harness`,
  },
  migrate: {
    label: 'Migrate an agent to the Microsoft Copilot harness',
    href: `${LEARN_BASE}/guidance/migrate-harness`,
  },
  billing: {
    label: 'Overview of usage-based billing',
    href: `${LEARN_BASE}/agents-experience/billing-credit-overview`,
  },
  foundryIq: {
    label: 'Connect to Foundry IQ as a tool',
    href: `${LEARN_BASE}/agents-experience/foundry-iq-connect`,
  },
  addTools: {
    label: 'Add a connector as a tool',
    href: `${LEARN_BASE}/agents-experience/add-tools-custom-agent`,
  },
  azureAiSearchConnector: {
    label: 'Azure AI Search connector',
    href: 'https://learn.microsoft.com/en-us/connectors/azureaisearch/',
  },
  skills: {
    label: 'Skills overview',
    href: `${LEARN_BASE}/agents-experience/skills-overview`,
  },
  workflows: {
    label: 'Edit and manage your workflow in the designer',
    href: `${LEARN_BASE}/workflows-experience/flow-designer`,
  },
} as const satisfies Record<string, UpgradeLearnLink>

// ─── Eligibility ──────────────────────────────────────────────────────────────

export interface UpgradeAgentInfo {
  harness?: string | null
  /** True when `harness` was derived by the portal rather than reported by the inventory. */
  harnessDerived?: boolean | null
  isCLIAgent?: boolean | null
}

export type UpgradeEligibilityStatus =
  | 'eligible'
  | 'already-copilot-harness'
  | 'copilot-chat-harness'
  | 'other-harness'
  | 'unknown-harness'

export interface UpgradeEligibility {
  status: UpgradeEligibilityStatus
  canUpgrade: boolean
  /** The harness exactly as the portal shows it, for example `Standard (derived)`. */
  harnessLabel: string | null
  /** Why the upgrade is unavailable, or a short note when it is available. */
  reason: string
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function harnessLabel(harness: string, derived: boolean): string | null {
  return harness ? (derived ? `${harness} (derived)` : harness) : null
}

/**
 * Decide whether the upgrade applies to an agent, using the portal's existing harness resolution
 * (`resolveAgentHarness`). The documented process upgrades agents "powered by the standard harness", so
 * anything the portal cannot place on that harness is not offered: it never guesses.
 */
export function classifyHarnessForUpgrade(agent: UpgradeAgentInfo): UpgradeEligibility {
  const harness = text(agent.harness)
  const derived = agent.harnessDerived === true || !harness
  const label = harnessLabel(harness, derived)
  const lower = harness.toLowerCase()

  const eligible = (note: string): UpgradeEligibility => ({
    status: 'eligible',
    canUpgrade: true,
    harnessLabel: label,
    reason: note,
  })
  const blocked = (status: Exclude<UpgradeEligibilityStatus, 'eligible'>, reason: string): UpgradeEligibility => ({
    status,
    canUpgrade: false,
    harnessLabel: label,
    reason,
  })

  const alreadyCopilot = blocked(
    'already-copilot-harness',
    'This agent already runs on the Microsoft Copilot harness. The upgrade only applies to agents powered by the standard harness.',
  )
  const copilotChat = blocked(
    'copilot-chat-harness',
    'This agent runs on the Copilot Chat harness. The documented upgrade only applies to agents powered by the standard harness.',
  )

  if (harness && !derived) {
    if (/\bstandard\b/.test(lower) && !/copilot/.test(lower)) {
      return eligible('The inventory reports this agent on the standard harness.')
    }
    if (/copilot chat|agent builder|microsoft 365 copilot/.test(lower)) return copilotChat
    if (/customer conversation|contact center/.test(lower)) {
      return blocked(
        'other-harness',
        'This agent runs on the Customer Conversation harness. The documented upgrade only applies to agents powered by the standard harness.',
      )
    }
    if (/copilot|ghcp/.test(lower)) return alreadyCopilot
    return blocked(
      'unknown-harness',
      'The inventory reports a harness the portal does not recognize, so it cannot confirm that the agent is on the standard harness.',
    )
  }

  if (agent.isCLIAgent === true) return alreadyCopilot
  if (/copilot chat/.test(lower)) return copilotChat
  if (agent.isCLIAgent === false) {
    return eligible('The portal derived the standard harness from the inventory, which did not report a harness value.')
  }
  return blocked(
    'unknown-harness',
    'The harness could not be determined because the inventory did not report enough data. Reload the agent list, or check the Harness column in the Power Platform admin center.',
  )
}
