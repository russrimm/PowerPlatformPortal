/**
 * Registry of Power Platform tenant settings related to Copilot, AI, and generative
 * features. Used by /api/power-platform/governance/copilot-settings to filter the
 * full tenant settings payload down to keys an admin actually wants to govern.
 *
 * Key paths come from:
 * https://learn.microsoft.com/en-us/power-platform/admin/list-tenantsettings
 *
 * Mutating these settings calls the BAP
 * `scopes/admin/updateTenantSettings` action with a partial tenantSettings
 * document that contains only the changed keys.
 */

export type CopilotSettingType = 'boolean'

export interface CopilotSettingDescriptor {
  /** Dotted path inside the tenantSettings document. */
  path: string
  /** Short label shown in the UI. */
  label: string
  /** Longer explanation pulled from Microsoft Learn. */
  description: string
  /** Grouping for the UI panel. */
  category: 'copilot' | 'modelData' | 'powerAutomate' | 'powerApps' | 'governance'
  /** Documented default; helpful when the API omits a key. */
  defaultValue: boolean
  /**
   * When true, enabling the setting *restricts* a Copilot/AI capability.
   * When false, enabling the setting *grants* a capability.
   * Used so the UI can render an intuitive "Copilot enabled" vs "Disabled" view.
   */
  enabledMeansDisabled: boolean
  type: CopilotSettingType
}

export const COPILOT_GOVERNANCE_SETTINGS: CopilotSettingDescriptor[] = [
  // --- Power Apps / canvas Copilot
  {
    path: 'powerPlatform.intelligence.disableCopilot',
    label: 'Disable Copilot in Power Apps',
    description:
      'When enabled, canvas editors and admins cannot get AI-powered answers to how-to questions. Default off.',
    category: 'copilot',
    defaultValue: false,
    enabledMeansDisabled: true,
    type: 'boolean',
  },
  {
    path: 'powerPlatform.intelligence.disableCopilotFeedback',
    label: 'Allow Copilot feedback submission',
    // Microsoft documents this flag name as inverted from its meaning: false
    // (the default) means users cannot send Copilot feedback to Microsoft.
    description:
      'The setting is named disableCopilotFeedback, but Microsoft documents the name as inverted. When on, users can submit Copilot feedback to Microsoft from Power Apps. When off (default), they cannot.',
    category: 'copilot',
    defaultValue: false,
    enabledMeansDisabled: false,
    type: 'boolean',
  },
  {
    path: 'powerPlatform.intelligence.disableCopilotFeedbackMetadata',
    label: 'Disable sharing prompts with Microsoft',
    description:
      'When enabled, users cannot share their prompts, questions, and requests with Microsoft when submitting feedback. Default on.',
    category: 'copilot',
    defaultValue: true,
    enabledMeansDisabled: true,
    type: 'boolean',
  },
  {
    path: 'powerPlatform.powerApps.disableCreateFromImage',
    label: 'Disable "create app from image"',
    description:
      'When enabled, users cannot use AI to generate a Power App based on an uploaded image. Default off.',
    category: 'powerApps',
    defaultValue: false,
    enabledMeansDisabled: true,
    type: 'boolean',
  },
  {
    path: 'powerPlatform.powerApps.disableCreateFromFigma',
    label: 'Disable "create app from Figma"',
    description:
      'When enabled, users cannot create a canvas app based on a Figma design file. Default off.',
    category: 'powerApps',
    defaultValue: false,
    enabledMeansDisabled: true,
    type: 'boolean',
  },

  // --- Power Automate / cloud flows Copilot
  {
    path: 'powerPlatform.powerAutomate.disableCopilot',
    label: 'Disable Copilot in Power Automate',
    description:
      'When enabled, the cloud flows Copilot is disabled. Does NOT control AI Builder actions or the Skills connector. Default off.',
    category: 'powerAutomate',
    defaultValue: false,
    enabledMeansDisabled: true,
    type: 'boolean',
  },
  {
    path: 'powerPlatform.powerAutomate.disableCopilotWithBing',
    label: 'Disable Bing-enhanced Copilot help in Power Automate',
    description:
      'When enabled, the copilot-enhanced help feature in Power Automate cannot use Bing Search to enrich responses. Default off.',
    category: 'powerAutomate',
    defaultValue: false,
    enabledMeansDisabled: true,
    type: 'boolean',
  },

  // --- Model data sharing / training
  {
    path: 'powerPlatform.modelExperimentation.enableModelDataSharing',
    label: 'Allow Microsoft to read AI feature data for model improvement',
    description:
      'When enabled, Microsoft can read Power Automate Copilot AI feature customer data (inputs and outputs) to provide improved models. Default off.',
    category: 'modelData',
    defaultValue: false,
    enabledMeansDisabled: false,
    type: 'boolean',
  },
  {
    path: 'powerPlatform.modelExperimentation.disableDataLogging',
    label: 'Disable AI feature data logging',
    description:
      'When enabled, disables data logging and removes all logged Power Automate Copilot AI feature data. Default off.',
    category: 'modelData',
    defaultValue: false,
    enabledMeansDisabled: true,
    type: 'boolean',
  },

  // --- Managed environment / governance digest
  {
    path: 'powerPlatform.governance.disableAdminDigest',
    label: 'Disable Managed Environments admin digest email',
    description:
      'When enabled, the weekly admin digest email for Managed Environments is suppressed. Default off.',
    category: 'governance',
    defaultValue: false,
    enabledMeansDisabled: true,
    type: 'boolean',
  },
]

export const COPILOT_GOVERNANCE_PATHS: ReadonlySet<string> = new Set(
  COPILOT_GOVERNANCE_SETTINGS.map((s) => s.path)
)

/** Walk a dotted path against an object and return the value (or undefined). */
export function getByPath(source: unknown, path: string): unknown {
  if (!source || typeof source !== 'object') return undefined
  const segments = path.split('.')
  let cursor: unknown = source
  for (const segment of segments) {
    if (cursor && typeof cursor === 'object' && segment in (cursor as Record<string, unknown>)) {
      cursor = (cursor as Record<string, unknown>)[segment]
    } else {
      return undefined
    }
  }
  return cursor
}

/** Immutably set a dotted path on an object, creating intermediate objects as needed. */
export function setByPath(
  source: Record<string, unknown>,
  path: string,
  value: unknown
): Record<string, unknown> {
  const segments = path.split('.')
  const clone: Record<string, unknown> = { ...source }
  let cursor: Record<string, unknown> = clone
  for (let i = 0; i < segments.length - 1; i += 1) {
    const segment = segments[i]
    const next = cursor[segment]
    const nextObj: Record<string, unknown> =
      next && typeof next === 'object' && !Array.isArray(next)
        ? { ...(next as Record<string, unknown>) }
        : {}
    cursor[segment] = nextObj
    cursor = nextObj
  }
  cursor[segments[segments.length - 1]] = value
  return clone
}
