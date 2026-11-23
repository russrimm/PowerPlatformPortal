/**
 * Registry of all environment-group rules captured from PPAC
 * (Power Platform Admin Center) on 2026-05-27. Used as the source of truth for
 * the management UI and for client-side validation before PATCH.
 *
 * Body shape (from Fiddler):
 *   {
 *     "parameters": [
 *       { "type": "<Type>", "resourceType": "<ResourceType>",
 *         "value": [ { "id": "<inputId>", "value": "<stringValue>" } ],
 *         "hasStagedChanges": true }
 *     ]
 *   }
 *
 * All values are wire-encoded as strings even when they represent booleans or
 * integers (e.g. `"false"`, `"-1"`, `"7.00:00:00"`). The registry tells the UI
 * how to parse/format each field.
 */

export type EnvGroupRuleType =
  | 'Copilot'
  | 'GenerativeAISettings'
  | 'Lifecycle'
  | 'Sharing'
  | 'SolutionChecker'
  | 'AdminDigest'
  | 'FlowAutomationRestrictions'

export type EnvGroupResourceType =
  | 'App'
  | 'Flow'
  | 'AuthoringBot'
  | 'UsersBot'
  | 'NotSpecified'

export type EnvGroupInputKind =
  | { kind: 'boolean' }
  | { kind: 'integer'; min?: number; max?: number; sentinelUnlimited?: number }
  | { kind: 'enum'; options: readonly { value: string; label: string }[] }
  | { kind: 'duration' } // .NET TimeSpan "d.hh:mm:ss"
  | { kind: 'string'; multiline?: boolean }

export interface EnvGroupRuleInputDef {
  id: string
  label: string
  description: string
  defaultValue: string
  type: EnvGroupInputKind
}

export interface EnvGroupRuleDef {
  type: EnvGroupRuleType
  resourceType: EnvGroupResourceType
  /** Category label shown in the UI. */
  category: string
  /** Sub-section label shown in the UI. */
  subcategory: string
  inputs: readonly EnvGroupRuleInputDef[]
}

const SHARING_SECURITY_GROUP_OPTIONS = [
  { value: 'noLimit', label: 'No restriction' },
  { value: 'onlyAllowedSecurityGroups', label: 'Only allowed security groups' },
  { value: 'excludeBlockedSecurityGroups', label: 'Exclude blocked security groups' },
] as const

const SOLUTION_CHECKER_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'warn', label: 'Warn' },
  { value: 'block', label: 'Block' },
] as const

export const ENV_GROUP_RULES: readonly EnvGroupRuleDef[] = [
  {
    type: 'Copilot',
    resourceType: 'App',
    category: 'Copilot',
    subcategory: 'Power Apps',
    inputs: [
      {
        id: 'DisableAiGeneratedDescriptions',
        label: 'Disable AI-generated descriptions',
        description: 'Suppress automatically generated descriptions for Power Apps.',
        defaultValue: 'false',
        type: { kind: 'boolean' },
      },
    ],
  },
  {
    type: 'GenerativeAISettings',
    resourceType: 'NotSpecified',
    category: 'Generative AI',
    subcategory: 'Cross-geo & search',
    inputs: [
      {
        id: 'crossGeoCopilotDataMovementEnabled',
        label: 'Allow cross-geo Copilot data movement',
        description:
          'When enabled, Copilot may send data across geographies to power generative features.',
        defaultValue: 'true',
        type: { kind: 'boolean' },
      },
      {
        id: 'bingChatEnabled',
        label: 'Enable Bing search grounding',
        description: 'When enabled, Copilot may use Bing search to ground generative responses.',
        defaultValue: 'true',
        type: { kind: 'boolean' },
      },
    ],
  },
  {
    type: 'Lifecycle',
    resourceType: 'NotSpecified',
    category: 'Lifecycle',
    subcategory: 'Retention',
    inputs: [
      {
        id: 'RetentionPeriod',
        label: 'Soft-delete retention period',
        description:
          'How long a deleted environment is retained before permanent deletion. Format: d.hh:mm:ss (e.g. 7.00:00:00).',
        defaultValue: '7.00:00:00',
        type: { kind: 'duration' },
      },
    ],
  },
  {
    type: 'Sharing',
    resourceType: 'App',
    category: 'Sharing',
    subcategory: 'Canvas apps',
    inputs: [
      {
        id: 'CanShareWithSecurityGroups',
        label: 'Security-group sharing scope',
        description: 'Controls which security groups makers may share canvas apps with.',
        defaultValue: 'noLimit',
        type: { kind: 'enum', options: SHARING_SECURITY_GROUP_OPTIONS },
      },
      {
        id: 'IsGroupSharingDisabled',
        label: 'Disable group sharing',
        description: 'When enabled, canvas apps cannot be shared with groups.',
        defaultValue: 'false',
        type: { kind: 'boolean' },
      },
      {
        id: 'MaximumShareLimit',
        label: 'Maximum share limit',
        description: 'Maximum number of users an app may be shared with. -1 means no limit.',
        defaultValue: '-1',
        type: { kind: 'integer', min: -1, sentinelUnlimited: -1 },
      },
    ],
  },
  {
    type: 'Sharing',
    resourceType: 'Flow',
    category: 'Sharing',
    subcategory: 'Cloud flows',
    inputs: [
      {
        id: 'CanShareWithSecurityGroups',
        label: 'Security-group sharing scope',
        description: 'Controls which security groups makers may share cloud flows with.',
        defaultValue: 'noLimit',
        type: { kind: 'enum', options: SHARING_SECURITY_GROUP_OPTIONS },
      },
      {
        id: 'MaximumShareLimit',
        label: 'Maximum share limit',
        description: 'Maximum number of users a flow may be shared with. -1 means no limit.',
        defaultValue: '-1',
        type: { kind: 'integer', min: -1, sentinelUnlimited: -1 },
      },
    ],
  },
  {
    type: 'Sharing',
    resourceType: 'AuthoringBot',
    category: 'Sharing',
    subcategory: 'Copilot Studio authoring',
    inputs: [
      {
        id: 'CanShareWithSecurityGroups',
        label: 'Security-group sharing scope',
        description: 'Controls which security groups Copilot Studio authors may share agents with.',
        defaultValue: 'noLimit',
        type: { kind: 'enum', options: SHARING_SECURITY_GROUP_OPTIONS },
      },
    ],
  },
  {
    type: 'Sharing',
    resourceType: 'UsersBot',
    category: 'Sharing',
    subcategory: 'Copilot Studio user access',
    inputs: [
      {
        id: 'CanShareWithSecurityGroups',
        label: 'Security-group sharing scope',
        description: 'Controls which security groups user-facing agents may be exposed to.',
        defaultValue: 'noLimit',
        type: { kind: 'enum', options: SHARING_SECURITY_GROUP_OPTIONS },
      },
      {
        id: 'MaximumShareLimit',
        label: 'Maximum share limit',
        description: 'Maximum number of users an agent may be exposed to. -1 means no limit.',
        defaultValue: '-1',
        type: { kind: 'integer', min: -1, sentinelUnlimited: -1 },
      },
    ],
  },
  {
    type: 'SolutionChecker',
    resourceType: 'NotSpecified',
    category: 'Solution checker',
    subcategory: 'Validation enforcement',
    inputs: [
      {
        id: 'solutionCheckerMode',
        label: 'Solution checker mode',
        description:
          'Enforcement level when the solution checker finds issues. "block" prevents solution import.',
        defaultValue: 'warn',
        type: { kind: 'enum', options: SOLUTION_CHECKER_OPTIONS },
      },
      {
        id: 'suppressValidationEmails',
        label: 'Suppress validation emails',
        description: 'When enabled, makers do not receive solution-checker validation emails.',
        defaultValue: 'false',
        type: { kind: 'boolean' },
      },
      {
        id: 'solutionCheckerRuleOverrides',
        label: 'Rule overrides',
        description:
          'Semi-colon-separated list of solution-checker rule overrides (ruleId:severity). Empty = no overrides.',
        defaultValue: '',
        type: { kind: 'string', multiline: true },
      },
    ],
  },
  {
    type: 'AdminDigest',
    resourceType: 'NotSpecified',
    category: 'Managed Environments',
    subcategory: 'Admin digest',
    inputs: [
      {
        id: 'IncludeOnHomePageInsights',
        label: 'Include on home-page insights',
        description: 'When enabled, this environment group is summarized on the PPAC home page.',
        defaultValue: 'false',
        type: { kind: 'boolean' },
      },
      {
        id: 'ExcludeEnvironmentFromAnalysis',
        label: 'Exclude from analysis',
        description: 'When enabled, environments in this group are excluded from usage analysis.',
        defaultValue: 'false',
        type: { kind: 'boolean' },
      },
    ],
  },
  {
    type: 'FlowAutomationRestrictions',
    resourceType: 'Flow',
    category: 'Cloud flows',
    subcategory: 'Automation restrictions',
    inputs: [
      {
        id: 'FlowConnectionsMustBelongToOwner',
        label: 'Flow connections must belong to owner',
        description:
          'When enabled, every connection used by a cloud flow must be owned by the flow owner.',
        defaultValue: 'false',
        type: { kind: 'boolean' },
      },
      {
        id: 'CloudFlowPrimaryOwnerChangeRestricted',
        label: 'Restrict primary-owner changes',
        description: 'When enabled, the primary owner of a cloud flow cannot be changed.',
        defaultValue: 'false',
        type: { kind: 'boolean' },
      },
    ],
  },
]

/** All allowed (type, resourceType, inputId) tuples used to validate PATCH input. */
export const ENV_GROUP_RULE_INPUT_KEYS: ReadonlySet<string> = new Set(
  ENV_GROUP_RULES.flatMap((rule) =>
    rule.inputs.map((input) => `${rule.type}|${rule.resourceType}|${input.id}`)
  )
)

export function envGroupRuleKey(
  type: EnvGroupRuleType,
  resourceType: EnvGroupResourceType,
  inputId: string
): string {
  return `${type}|${resourceType}|${inputId}`
}
