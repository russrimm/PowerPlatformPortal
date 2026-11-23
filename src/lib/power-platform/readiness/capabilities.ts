export const PAC_DOCUMENTATION = {
  solution: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/solution',
  auth: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/auth#pac-auth-create',
  pipeline: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/pipeline',
  copilot: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/copilot',
  env: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/env',
  admin: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/admin',
  evaluations: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/copilot-studio',
  installation: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/introduction#check-which-version-of-power-platform-cli-is-installed',
} as const

export const PAC_COMMAND_DOCUMENTATION = {
  deploymentSettings: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/solution#pac-solution-create-settings',
  sourceExport: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/solution#pac-solution-export',
  environmentSettings: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/env#pac-env-list-settings',
  pipelineList: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/pipeline#pac-pipeline-list',
  checker: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/solution#pac-solution-check',
  governance: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/admin#pac-admin-dlp-policy-list',
  agents: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/copilot#pac-copilot-list',
  evaluations: 'https://learn.microsoft.com/en-us/power-platform/developer/cli/reference/copilot-studio#pac-copilot-studio-list-maker-evaluation-test-runs',
} as const

export const PAC_CATALOG_REVIEW_NOTICE = 'This is a manually reviewed catalog, not a live capability feed. Re-review the linked sources before changing a recipe, adopting different PAC tooling, or relying on a preview contract. Update the review date only after that review.'

export const NATIVE_HANDOFFS = {
  powerApps: 'https://make.powerapps.com/',
  adminCenter: 'https://admin.powerplatform.microsoft.com/',
  copilotStudio: 'https://copilotstudio.microsoft.com/',
} as const

export type HandoffRecipeId = 'deployment-settings' | 'source-solution-export' | 'environment-settings' | 'pipeline-list'
export type PacCapabilityId = HandoffRecipeId | 'checker-evidence' | 'connection-impact' | 'governance-review' | 'agent-review' | 'agent-evaluations'

export interface PacCapability {
  readonly id: PacCapabilityId
  readonly task: string
  readonly description: string
  readonly documentationUrl: typeof PAC_COMMAND_DOCUMENTATION[keyof typeof PAC_COMMAND_DOCUMENTATION]
  readonly status: 'GA' | 'preview'
  readonly statusNote: string
  readonly delegatedIdentity: string
  readonly prerequisites: readonly string[]
  readonly sideEffects: readonly string[]
  readonly versionValidation: string
  readonly lastReviewed: string
  readonly scope: 'local' | 'source' | 'target'
  readonly recipe: HandoffRecipeId | null
  readonly nativeUrl: typeof NATIVE_HANDOFFS[keyof typeof NATIVE_HANDOFFS]
  readonly pageAnchor: '#readiness-scope' | '#checker-evidence' | '#portal-analysis' | '#release-evidence'
  readonly expectedPostconditions: readonly string[]
  readonly limits: readonly string[]
}

const reviewed = '2026-09-17'
const gaNote = 'The referenced command is not marked preview. Availability still depends on installed PAC version and environment support.'
const delegated = 'Use your own interactive delegated account on a private workstation. No shared profile, application identity, or portal credential is supplied.'
const signInEffect = 'Creates a uniquely named local PAC authentication profile and makes it active. The profile remains on your workstation; manage it locally after review.'
const versionReview = 'Review the installed version shown by pac and the relevant command --help against the linked reference. No minimum or end-to-end validated PAC version is claimed.'

export const PAC_CAPABILITIES: readonly PacCapability[] = [
  {
    id: 'deployment-settings', task: 'Prepare deployment settings',
    description: 'Create a local connection-reference and environment-variable settings template from an existing solution ZIP.',
    documentationUrl: PAC_COMMAND_DOCUMENTATION.deploymentSettings, status: 'GA', statusNote: gaNote,
    delegatedIdentity: 'Local-only preparation: no sign-in or environment call is needed.',
    prerequisites: ['A trusted solution ZIP already on your workstation.', 'An existing local destination directory and a new .json filename.'],
    sideEffects: ['Reads the local ZIP and writes a new local JSON file. Does not upload, import, or change an environment.'],
    versionValidation: versionReview, lastReviewed: reviewed, scope: 'local', recipe: 'deployment-settings',
    nativeUrl: NATIVE_HANDOFFS.powerApps, pageAnchor: '#readiness-scope',
    expectedPostconditions: ['A nonempty settings file exists. Review its connection references and variable entries against the intended target.'],
    limits: ['The template does not validate target connections, supply credentials, or prove import readiness.', 'Keep the ZIP and settings private: exported defaults may contain sensitive values. Never paste those values into this workspace.'],
  },
  {
    id: 'source-solution-export', task: 'Export an unmanaged source solution',
    description: 'Prepare an explicit source-environment export to a new local ZIP, without publishing customizations.',
    documentationUrl: PAC_COMMAND_DOCUMENTATION.sourceExport, status: 'GA', statusNote: gaNote, delegatedIdentity: delegated,
    prerequisites: ['A selected tenant, source Dataverse environment, and unmanaged source solution other than the Default Solution.', 'The signed-in user must have solution export privileges.', 'A new .zip destination in an existing local directory.'],
    sideEffects: [signInEffect, 'Requests a solution export and writes its package to your workstation. No target environment is modified.'],
    versionValidation: versionReview, lastReviewed: reviewed, scope: 'source', recipe: 'source-solution-export',
    nativeUrl: NATIVE_HANDOFFS.powerApps, pageAnchor: '#portal-analysis',
    expectedPostconditions: ['A nonempty ZIP exists. Inspect its solution name, version, contents, and export outcome before using it.'],
    limits: ['Installed managed solutions cannot be exported. A managed output flag does not change that restriction.', 'This recipe uses unmanaged output. It does not establish that the exported bytes match an earlier assessment or are safe to import.'],
  },
  {
    id: 'environment-settings', task: 'Inspect target environment settings',
    description: 'Read organization settings from the explicitly selected target environment.',
    documentationUrl: PAC_COMMAND_DOCUMENTATION.environmentSettings, status: 'GA', statusNote: gaNote, delegatedIdentity: delegated,
    prerequisites: ['A selected tenant and target Dataverse environment.', 'Delegated access to read the target organization settings.'],
    sideEffects: [signInEffect, 'Reads settings into the local terminal. Treat its output as private administrative metadata.'],
    versionValidation: versionReview, lastReviewed: reviewed, scope: 'target', recipe: 'environment-settings',
    nativeUrl: NATIVE_HANDOFFS.adminCenter, pageAnchor: '#readiness-scope',
    expectedPostconditions: ['Settings returned for the reviewed target can be compared with approved configuration evidence.'],
    limits: ['No settings are updated. A readable organization row is not a complete governance or readiness assessment.'],
  },
  {
    id: 'pipeline-list', task: 'List source environment pipelines',
    description: 'Discover pipelines available from the selected source environment, then review stages and approvals in Power Apps.',
    documentationUrl: PAC_COMMAND_DOCUMENTATION.pipelineList, status: 'GA', statusNote: gaNote, delegatedIdentity: delegated,
    prerequisites: ['A selected tenant and source Dataverse environment.', 'Existing pipelines and delegated access to their configuration.'],
    sideEffects: [signInEffect, 'Reads available pipeline metadata. Does not start a deployment.'],
    versionValidation: versionReview, lastReviewed: reviewed, scope: 'source', recipe: 'pipeline-list',
    nativeUrl: NATIVE_HANDOFFS.powerApps, pageAnchor: '#release-evidence',
    expectedPostconditions: ['Review the returned pipeline and stage configuration in the source environment before any separately approved deployment.'],
    limits: ['The PAC pipeline group documents list and deploy, not run or status commands.', 'No deployment script or BFF execution is provided. A pipeline list is not deployment history, approval, or completion evidence; the deployment identity may differ from the reviewer.'],
  },
  {
    id: 'checker-evidence', task: 'Review Microsoft Checker evidence',
    description: 'Review an existing Checker report or use the native solution experience for a separately authorized submission.',
    documentationUrl: PAC_COMMAND_DOCUMENTATION.checker, status: 'GA', statusNote: gaNote,
    delegatedIdentity: 'Use an authorized delegated maker account for a native Checker submission; importing a local report requires no PAC sign-in.',
    prerequisites: ['Identify the exact artifact, ruleset, exclusions, service geography, and report completion state.'],
    sideEffects: ['A new pac solution check submission uploads solution content to Microsoft. Saving results or clearing the enforcement cache has additional effects. No Checker command is generated here.'],
    versionValidation: versionReview, lastReviewed: reviewed, scope: 'source', recipe: null,
    nativeUrl: NATIVE_HANDOFFS.powerApps, pageAnchor: '#checker-evidence',
    expectedPostconditions: ['Review actual completed findings for the intended artifact; label missing or failed execution evidence as incomplete.'],
    limits: ['Imported report provenance is unverified. Zero findings do not establish target compatibility or a deployment pass.'],
  },
  {
    id: 'connection-impact', task: 'Review target connection impact',
    description: 'Review target connection ownership, reference mappings, and policy impact in Power Apps before deployment.',
    documentationUrl: PAC_COMMAND_DOCUMENTATION.deploymentSettings, status: 'GA', statusNote: gaNote,
    delegatedIdentity: 'Use the delegated maker or connection owner with access to the selected target.',
    prerequisites: ['A reviewed target environment and solution reference inventory.', 'Connection owners available to confirm access and bindings.'],
    sideEffects: ['Opening the native portal does not alter connections. Rebinding or sharing is a separate, explicitly approved action.'],
    versionValidation: 'For local mapping templates, validate solution create-settings help against this reference; the template cannot verify live connection access.',
    lastReviewed: reviewed, scope: 'target', recipe: null, nativeUrl: NATIVE_HANDOFFS.powerApps, pageAnchor: '#readiness-scope',
    expectedPostconditions: ['Record verified target mappings, ownership, and unresolved access or policy requirements.'],
    limits: ['Reference metadata is not a connectivity test. No secrets or connection credentials are collected.'],
  },
  {
    id: 'governance-review', task: 'Review target governance',
    description: 'Inspect applicable DLP policies, environment governance, roles, and ownership in the admin center.',
    documentationUrl: PAC_COMMAND_DOCUMENTATION.governance, status: 'GA', statusNote: gaNote,
    delegatedIdentity: 'Use an authorized delegated administrator; native role and tenant checks still apply.',
    prerequisites: ['Confirm the selected tenant and target environment in the admin center.', 'Use least-privilege access appropriate to the governance evidence being reviewed.'],
    sideEffects: ['Native review only. No self-elevation, role changes, policy updates, or environment lifecycle commands are generated.'],
    versionValidation: versionReview, lastReviewed: reviewed, scope: 'target', recipe: null,
    nativeUrl: NATIVE_HANDOFFS.adminCenter, pageAnchor: '#readiness-scope',
    expectedPostconditions: ['Record applicable policy and ownership evidence, including denied or unavailable sources.'],
    limits: ['Source-to-target differences are not compliance findings against an approved baseline.'],
  },
  {
    id: 'agent-review', task: 'Review an existing agent in Copilot Studio',
    description: 'Inspect authentication, reader sharing, knowledge, tool connections, ownership, and publication state in the selected target.',
    documentationUrl: PAC_COMMAND_DOCUMENTATION.agents, status: 'GA', statusNote: gaNote,
    delegatedIdentity: 'Use the delegated agent maker or owner in the intended environment.',
    prerequisites: ['Select the exact existing agent in Copilot Studio; this workspace does not infer an agent from the solution name.'],
    sideEffects: ['Native review only. No agent create, import, push, publish, or bootstrap command is generated.'],
    versionValidation: 'The existing modern-agent package preflight remains mandatory. PAC 2.12.2 has a recorded reader-policy packaging blocker; documented command availability does not establish a compatible package.',
    lastReviewed: reviewed, scope: 'target', recipe: null, nativeUrl: NATIVE_HANDOFFS.copilotStudio, pageAnchor: '#release-evidence',
    expectedPostconditions: ['Review the actual agent and its effective access separately from its creation, publication, and evaluation outcomes.'],
    limits: ['Do not bypass the existing import preflight or infer successful publication from a package or script.'],
  },
  {
    id: 'agent-evaluations', task: 'Review existing agent evaluation results',
    description: 'Inspect existing maker evaluation runs and individual test outcomes; do not start a new evaluation from this handoff.',
    documentationUrl: PAC_COMMAND_DOCUMENTATION.evaluations, status: 'preview',
    statusNote: 'Microsoft marks the copilot-studio command group and maker evaluation commands preview. Contracts and availability can change.',
    delegatedIdentity: 'Use an authorized delegated maker in the selected target environment.',
    prerequisites: ['An existing agent, evaluation test set, and run accessible to the reviewer.'],
    sideEffects: ['Native review only. New evaluation runs can invoke tools or consume capacity; no execution command is generated.'],
    versionValidation: 'Verify preview availability and installed copilot-studio help before any separately reviewed CLI use.',
    lastReviewed: reviewed, scope: 'target', recipe: null, nativeUrl: NATIVE_HANDOFFS.copilotStudio, pageAnchor: '#release-evidence',
    expectedPostconditions: ['Distinguish completed runs, failed or unknown execution, and each test outcome for the exact agent version.'],
    limits: ['A completed evaluation run does not mean every test passed or that the agent is published.'],
  },
]
