import type {
  AnalysisFinding,
  Confidence,
  FindingCategory,
  FindingLocation,
  FindingSeverity,
} from './types'

/**
 * Data-driven rule catalog for solution analysis.
 *
 * Every finding the analyzer emits comes from one of these definitions, so the
 * rule ID, category, default severity, confidence, wording and Microsoft Learn
 * link are stable and reviewable in one place. Evaluators live next to the
 * code that reads the data (formula, theme, flow, environment variable, ...).
 *
 * `heuristic: true` means the rule infers a problem from patterns and cannot
 * prove it. Heuristic rules are never `high` confidence.
 */

export const ANALYZER_VERSION = '2.0.0'
export const RULE_SET_VERSION = '2026.12.1'

const LEARN = 'https://learn.microsoft.com'
const DELEGATION = `${LEARN}/power-apps/maker/canvas-apps/delegation-overview`
const DATAVERSE_DELEGATION = `${LEARN}/power-apps/maker/canvas-apps/connections/connection-common-data-service#power-apps-delegable-functions-and-operations-for-dataverse`
const ONSTART = `${LEARN}/power-apps/guidance/coding-guidelines/code-optimization#optimize-app-onstart`
const LARGE_APPS = `${LEARN}/power-apps/maker/canvas-apps/working-with-large-apps`
const CONCURRENT = `${LEARN}/power-platform/power-fx/reference/function-concurrent`
const START_SCREEN = `${LEARN}/power-platform/power-fx/reference/object-app#startscreen-property`
const IF_SWITCH = `${LEARN}/power-platform/power-fx/reference/function-if`
const WITH = `${LEARN}/power-platform/power-fx/reference/function-with`
const NAMED_FORMULAS = `${LEARN}/power-platform/power-fx/reference/object-app#formulas-property`
const VARIABLES = `${LEARN}/power-platform/power-fx/variables`
const ERROR_HANDLING = `${LEARN}/power-platform/power-fx/error-handling`
const FAST_LOAD = `${LEARN}/power-apps/maker/canvas-apps/fast-app-page-load`
const ACCESSIBLE = `${LEARN}/power-apps/maker/canvas-apps/accessible-apps`
const ACCESSIBLE_COLOR = `${LEARN}/power-apps/maker/canvas-apps/accessible-apps-color`
const MODERN_OVERVIEW = `${LEARN}/power-apps/maker/canvas-apps/controls/modern-controls/overview-modern-controls`
const MODERN_THEMING = `${LEARN}/power-apps/maker/canvas-apps/controls/modern-controls/modern-theming`
const RESPONSIVE = `${LEARN}/power-apps/maker/canvas-apps/create-responsive-layout`
const PREVIEW_FEATURES = `${LEARN}/power-apps/maker/canvas-apps/working-with-experimental-preview`
const PERF_CONSIDERATIONS = `${LEARN}/power-apps/maker/canvas-apps/app-performance-considerations`
const ENV_VARS = `${LEARN}/power-apps/maker/data-platform/environmentvariables`
const ENV_VAR_SECRETS = `${LEARN}/power-apps/maker/data-platform/environmentvariables-azure-key-vault-secrets`
const CONNECTION_REFERENCES = `${LEARN}/power-apps/maker/data-platform/create-connection-reference`
const SOLUTION_AWARE_FLOWS = `${LEARN}/power-automate/guidance/coding-guidelines/understand-benefits-solution-aware-flows`
const FLOW_LIMITS = `${LEARN}/power-automate/limits-and-config`
const FLOW_PARALLEL = `${LEARN}/power-automate/guidance/coding-guidelines/implement-parallel-execution`
const FLOW_TRIGGERS = `${LEARN}/power-automate/guidance/coding-guidelines/optimize-power-automate-triggers`
const FLOW_ERRORS = `${LEARN}/power-automate/guidance/coding-guidelines/error-handling`
const SOLUTION_CONCEPTS = `${LEARN}/power-platform/alm/solution-concepts-alm`
const PATCHES = `${LEARN}/power-platform/alm/patches-solution-upgrade`
/** Where Microsoft documents Power Apps Studio versions. No "current" version number is published there. */
export const STUDIO_VERSIONS = `${LEARN}/power-apps/maker/canvas-apps/studio-versions`
const SAVE_PUBLISH = `${LEARN}/power-apps/maker/canvas-apps/save-publish-app`
const PUBLISH_CUSTOMIZATIONS = `${LEARN}/power-apps/maker/model-driven-apps/create-manage-model-driven-apps`
const PUBLISH_AGENT = `${LEARN}/microsoft-copilot-studio/publication-fundamentals-publish-channels`

export interface RuleDefinition {
  id: string
  category: FindingCategory
  severity: FindingSeverity
  confidence: Confidence
  heuristic: boolean
  title: string
  /** What the rule checks. */
  checks: string
  /** Why it matters. */
  why: string
  recommendation: string
  docUrl: string
}

function rule(definition: RuleDefinition): RuleDefinition {
  return definition
}

export const RULES: readonly RuleDefinition[] = [
  rule({
    id: 'FX-DELEG-001', category: 'delegation', severity: 'high', confidence: 'medium', heuristic: true,
    title: 'Function that is not delegable to common data sources inside a query predicate',
    checks: 'Len, Trim, TrimEnds or Text() used inside the predicate of Filter, LookUp, Sort, SortByColumns or Search.',
    why: 'If any part of a query is not delegable, Power Apps does not delegate any of it. It reads only the first rows up to the data row limit (500 by default) and can return incomplete results.',
    recommendation: 'Move the expression to a delegable comparison (for example StartsWith or a stored column), or filter on a column you maintain. Confirm delegability for your data source on the linked page.',
    docUrl: DATAVERSE_DELEGATION,
  }),
  rule({
    id: 'FX-DELEG-002', category: 'delegation', severity: 'medium', confidence: 'medium', heuristic: true,
    title: 'Whole data source copied into a collection',
    checks: 'Collect or ClearCollect whose source is a bare data source name from the app (no Filter, FirstN or other narrowing).',
    why: 'Collections are best for small data. Copying a whole table reads at most the data row limit and keeps it in memory, which delays screens and can truncate silently.',
    recommendation: 'Read only what the screen needs with a delegable Filter, or query the data source directly from the control that shows it.',
    docUrl: FAST_LOAD,
  }),
  rule({
    id: 'FX-PERF-001', category: 'performance', severity: 'medium', confidence: 'high', heuristic: false,
    title: 'Data work in App.OnStart',
    checks: 'App.OnStart contains Set, Collect, ClearCollect or other data calls.',
    why: 'OnStart runs in order before the first screen shows, so every call adds to start-up time and limits optimizations.',
    recommendation: 'Move values to named formulas in App.Formulas, load data per screen, and keep OnStart for work that truly must run first.',
    docUrl: ONSTART,
  }),
  rule({
    id: 'FX-PERF-002', category: 'performance', severity: 'medium', confidence: 'high', heuristic: false,
    title: 'Navigate in App.OnStart instead of App.StartScreen',
    checks: 'App.OnStart calls Navigate.',
    why: 'App.StartScreen picks the first screen declaratively without waiting for OnStart to finish.',
    recommendation: 'Set App.StartScreen to the screen (or an If that returns a screen) and remove Navigate from OnStart.',
    docUrl: START_SCREEN,
  }),
  rule({
    id: 'FX-PERF-003', category: 'performance', severity: 'medium', confidence: 'medium', heuristic: true,
    title: 'Independent data calls that are not wrapped in Concurrent',
    checks: 'Two or more Collect, ClearCollect, LookUp, Filter or connector calls in one behavior formula without Concurrent.',
    why: 'Calls chained with a semicolon can wait for each other. Concurrent starts independent calls together so users wait for the slowest one, not the sum.',
    recommendation: 'Wrap independent calls in Concurrent. Keep calls that depend on earlier results outside it, and avoid adding many data sources at once (throttling).',
    docUrl: CONCURRENT,
  }),
  rule({
    id: 'FX-PERF-004', category: 'performance', severity: 'medium', confidence: 'medium', heuristic: true,
    title: 'Per-row lookup inside a gallery template',
    checks: 'LookUp, Filter, CountRows, Sum or CountIf in a property of a control inside a gallery.',
    why: 'A formula inside a gallery template runs once per visible row, which multiplies data calls (an N+1 pattern).',
    recommendation: 'Shape the data once (for example with AddColumns or a collection) or compute the value with a named formula, then read the column in the template.',
    docUrl: ONSTART,
  }),
  rule({
    id: 'FX-PERF-005', category: 'performance', severity: 'low', confidence: 'high', heuristic: false,
    title: 'Same expensive call repeated in one formula',
    checks: 'The same LookUp, Filter, CountRows or Sum call text appears three or more times in one formula.',
    why: 'Each repeat can trigger another evaluation or data call.',
    recommendation: 'Evaluate it once with With() or a variable and reuse the result.',
    docUrl: WITH,
  }),
  rule({
    id: 'FX-READ-001', category: 'formula', severity: 'low', confidence: 'high', heuristic: false,
    title: 'Deeply nested If',
    checks: 'If calls nested four or more levels deep.',
    why: 'Deep nesting is hard to read and review.',
    recommendation: 'Use Switch for matching one value against several cases, or split the logic into named formulas.',
    docUrl: IF_SWITCH,
  }),
  rule({
    id: 'FX-READ-002', category: 'formula', severity: 'low', confidence: 'high', heuristic: false,
    title: 'Very long formula',
    checks: 'A single formula longer than 1,500 characters.',
    why: 'Long formulas are hard to test and reuse, and are re-parsed by Studio on every change.',
    recommendation: 'Extract reusable parts into named formulas in App.Formulas (and user-defined functions where available in your authoring version).',
    docUrl: NAMED_FORMULAS,
  }),
  rule({
    id: 'FX-STATE-001', category: 'formula', severity: 'low', confidence: 'low', heuristic: true,
    title: 'Heavy use of Set and UpdateContext',
    checks: 'More than 40 Set or UpdateContext calls in one app.',
    why: 'Variables are mutable state that is hard to trace. Values derived from data are easier to keep correct as named formulas.',
    recommendation: 'Keep Set and UpdateContext for real state changes, and move derived values to named formulas.',
    docUrl: VARIABLES,
  }),
  rule({
    id: 'FX-ERR-001', category: 'formula', severity: 'medium', confidence: 'low', heuristic: true,
    title: 'Data change without error handling',
    checks: 'Patch, SubmitForm, Remove, RemoveIf, UpdateIf or Collect against a data source in a formula with no IfError, IsError or Errors.',
    why: 'A failed write is silent to the user unless the formula checks for errors.',
    recommendation: 'Wrap the call in IfError (or check Errors) and tell the user what failed.',
    docUrl: ERROR_HANDLING,
  }),
  rule({
    id: 'FX-SEC-001', category: 'security', severity: 'critical', confidence: 'medium', heuristic: true,
    title: 'Secret-like literal in a formula',
    checks: 'A string literal that looks like a key, token or password (shape and entropy, or a secret-named neighbor).',
    why: 'Formulas ship inside the app package. Anyone who can open the package can read the literal.',
    recommendation: 'Remove the literal, rotate it, and read it at run time from a secret environment variable or a connection.',
    docUrl: ENV_VAR_SECRETS,
  }),
  rule({
    id: 'FX-SEC-002', category: 'security', severity: 'high', confidence: 'high', heuristic: false,
    title: 'Cleartext http:// URL in a formula',
    checks: 'A string literal that starts with http:// (excluding localhost).',
    why: 'Traffic and any token on a cleartext connection can be intercepted.',
    recommendation: 'Use https:// and store the endpoint in an environment variable.',
    docUrl: ENV_VARS,
  }),
  rule({
    id: 'FX-SEC-003', category: 'security', severity: 'high', confidence: 'low', heuristic: true,
    title: 'SQL text built by concatenation',
    checks: 'A string literal with a SQL keyword that is concatenated with & or Concat.',
    why: 'Concatenating user input into SQL text invites injection.',
    recommendation: 'Use a parameterized stored procedure or a delegable Filter instead of building SQL text.',
    docUrl: DELEGATION,
  }),
  rule({
    id: 'FX-ENV-001', category: 'environment', severity: 'medium', confidence: 'medium', heuristic: true,
    title: 'Environment-specific literal in a formula',
    checks: 'A string literal that is a URL, GUID or email address.',
    why: 'Literals pin the app to one environment, tenant or person, so the solution does not move cleanly between environments.',
    recommendation: 'Store the value in an environment variable (or a data-source setting) and read it at run time.',
    docUrl: ENV_VARS,
  }),
  rule({
    id: 'FX-ACC-001', category: 'accessibility', severity: 'medium', confidence: 'medium', heuristic: true,
    title: 'Interactive icon or image without AccessibleLabel',
    checks: 'An icon, image or shape that has OnSelect but no AccessibleLabel.',
    why: 'Screen readers announce AccessibleLabel. Without it the control has no name.',
    recommendation: 'Set AccessibleLabel to a short description of the action.',
    docUrl: ACCESSIBLE,
  }),
  rule({
    id: 'FX-ACC-002', category: 'accessibility', severity: 'medium', confidence: 'high', heuristic: false,
    title: 'TabIndex greater than zero',
    checks: 'A TabIndex property set to a number above 0.',
    why: 'Microsoft recommends 0 (interactive) or -1 (not focusable) and letting layout order drive the tab order.',
    recommendation: 'Set TabIndex to 0 or -1 and order controls by layout.',
    docUrl: ACCESSIBLE,
  }),
  rule({
    id: 'TH-CLASSIC-001', category: 'theme', severity: 'low', confidence: 'low', heuristic: true,
    title: 'App relies on classic control templates',
    checks: 'More than half of the controls use classic templates rather than PCF-based (modern) templates.',
    why: 'Modern controls follow the app theme (App.Theme) and are the direction for new apps.',
    recommendation: 'Use modern controls and a modern theme for new screens; migrate classic screens when you next change them.',
    docUrl: MODERN_OVERVIEW,
  }),
  rule({
    id: 'TH-COLOR-001', category: 'theme', severity: 'low', confidence: 'high', heuristic: false,
    title: 'Hard-coded colors instead of theme-driven values',
    checks: 'Color properties set to RGBA, ColorValue or Color.X literals, with few or no theme or named-formula references.',
    why: 'Hard-coded colors do not follow a theme change and are easy to make inconsistent.',
    recommendation: 'Define colors once as named formulas (or reference App.Theme for modern controls) and use them everywhere.',
    docUrl: MODERN_THEMING,
  }),
  rule({
    id: 'TH-CONTRAST-001', category: 'accessibility', severity: 'medium', confidence: 'high', heuristic: false,
    title: 'Low color contrast between hard-coded foreground and background',
    checks: 'A control whose Color and Fill (or Hover/Pressed pair) are both opaque literals and whose WCAG contrast ratio is below 4.5:1 (3:1 for large text).',
    why: 'Microsoft requires at least 4.5:1 for text and 3:1 for large text so people with low vision can read it.',
    recommendation: 'Pick a darker or lighter color so the ratio meets the minimum. The report shows the computed ratio and the minimum.',
    docUrl: ACCESSIBLE_COLOR,
  }),
  rule({
    id: 'TH-FONT-001', category: 'theme', severity: 'low', confidence: 'medium', heuristic: true,
    title: 'Many different font families or sizes',
    checks: 'More than three font families or more than eight font sizes set by literals.',
    why: 'Inconsistent type makes an app look unfinished and is harder to maintain.',
    recommendation: 'Choose one or two families and a small size scale, and define them as named formulas or in the theme.',
    docUrl: MODERN_THEMING,
  }),
  rule({
    id: 'TH-LAYOUT-001', category: 'theme', severity: 'low', confidence: 'high', heuristic: false,
    title: 'Fixed layout with scale-to-fit or locked orientation',
    checks: 'Scale to fit or Lock orientation is on in the app settings.',
    why: 'A fixed canvas that scales cannot reflow, and low-vision users who zoom cannot use it without scrolling back and forth.',
    recommendation: 'Turn off Scale to fit and Lock orientation and use a responsive layout.',
    docUrl: RESPONSIVE,
  }),
  rule({
    id: 'ENG-001', category: 'engine', severity: 'medium', confidence: 'medium', heuristic: true,
    title: 'Preview or experimental feature flags enabled',
    checks: 'Properties.json AppPreviewFlagsKey lists one or more feature flags.',
    why: 'Preview and experimental features are not generally available and should not be used in production. A listed flag can also be one that has since reached general availability.',
    recommendation: 'Open Settings > Updates in Power Apps Studio and review which features are Preview or Experimental. Turn off the ones you do not need.',
    docUrl: PREVIEW_FEATURES,
  }),
  rule({
    id: 'PERF-001', category: 'performance', severity: 'low', confidence: 'high', heuristic: false,
    title: 'Data row limit raised above the default',
    checks: 'The app Data row limit is above 500.',
    why: 'A higher limit makes every non-delegable query read more rows. Larger result sets can hurt performance.',
    recommendation: 'Fix non-delegable queries first, then keep the limit as low as the app needs.',
    docUrl: DELEGATION,
  }),
  rule({
    id: 'PERF-002', category: 'performance', severity: 'medium', confidence: 'medium', heuristic: true,
    title: 'Large embedded media files',
    checks: 'Embedded media files of 1 MB or more, or more than 10 MB of media in total.',
    why: 'Embedded media ships in the app package and is downloaded when the app starts. Microsoft recommends retrieving media from data sources.',
    recommendation: 'Compress images, remove unused media, or host media in a data source and load it on demand.',
    docUrl: PERF_CONSIDERATIONS,
  }),
  rule({
    id: 'PERF-003', category: 'performance', severity: 'low', confidence: 'low', heuristic: true,
    title: 'Many controls on one screen',
    checks: 'A screen with more than 300 controls (an analyzer threshold, not a Microsoft limit).',
    why: 'Large numbers of controls and formulas slow Studio and can slow runtime performance.',
    recommendation: 'Split the screen, use components, and hide or defer work that is not needed at first paint.',
    docUrl: LARGE_APPS,
  }),
  rule({
    id: 'PERF-004', category: 'performance', severity: 'low', confidence: 'low', heuristic: true,
    title: 'Many data sources in one app',
    checks: 'More than 15 data sources in one app (an analyzer threshold, not a Microsoft limit).',
    why: 'Adding many data sources can cause timing and throttling problems.',
    recommendation: 'Load only the sources a screen needs and avoid starting many calls at once.',
    docUrl: FAST_LOAD,
  }),
  rule({
    id: 'FLW-SCHEMA-001', category: 'flows', severity: 'high', confidence: 'high', heuristic: false,
    title: 'Flow definition is incomplete or invalid',
    checks: 'Missing triggers or actions, an invalid definition, or runAfter that points at an unknown action or status.',
    why: 'The flow may not run, or may not run in the order you expect.',
    recommendation: 'Open the flow in the designer, fix the reported action, and save it.',
    docUrl: FLOW_LIMITS,
  }),
  rule({
    id: 'FLW-SEC-001', category: 'flows', severity: 'high', confidence: 'medium', heuristic: true,
    title: 'Flow security review item',
    checks: 'A request (HTTP) trigger, or an action that handles sensitive data without Secure inputs and outputs.',
    why: 'Run history shows inputs and outputs to people who can read the flow runs.',
    recommendation: 'Turn on Secure inputs and outputs for actions that handle secrets or personal data, and restrict who can call request triggers.',
    docUrl: FLOW_ERRORS,
  }),
  rule({
    id: 'FLW-REL-001', category: 'flows', severity: 'medium', confidence: 'medium', heuristic: true,
    title: 'Flow reliability gap',
    checks: 'No explicit retry policy, retry disabled on an external call, or no action that runs after a failure.',
    why: 'Transient failures and throttling are common. Without handling, one failure ends the run.',
    recommendation: 'Set a retry policy, add a scope with a Configure run after step for failures, and notify an owner.',
    docUrl: FLOW_ERRORS,
  }),
  rule({
    id: 'FLW-PERF-001', category: 'flows', severity: 'medium', confidence: 'medium', heuristic: true,
    title: 'Loop concurrency or nesting',
    checks: 'Apply to each with very high concurrency, or loops nested inside loops.',
    why: 'Nested loops multiply runs and counts against flow limits. High concurrency can hit throttling.',
    recommendation: 'Flatten nested loops with a filter or select, and keep concurrency within documented limits.',
    docUrl: FLOW_LIMITS,
  }),
  rule({
    id: 'FLW-PERF-002', category: 'flows', severity: 'medium', confidence: 'low', heuristic: true,
    title: 'Apply to each over a list read with no row limit',
    checks: 'An Apply to each whose items come from a list action that has no $top (Top Count) and no $filter.',
    why: 'Looping over every row of a large table is slow and can exceed flow limits.',
    recommendation: 'Add a filter query and a Top Count to the list action, or process in batches.',
    docUrl: FLOW_LIMITS,
  }),
  rule({
    id: 'FLW-PERF-003', category: 'flows', severity: 'low', confidence: 'low', heuristic: true,
    title: 'Sequential actions that could run in parallel',
    checks: 'Two or more consecutive connector or HTTP actions where the second does not use the first action output.',
    why: 'Independent actions can run in parallel branches, which shortens the run.',
    recommendation: 'Move independent actions into parallel branches (watch for dependencies you cannot see in the definition).',
    docUrl: FLOW_PARALLEL,
  }),
  rule({
    id: 'FLW-PERF-004', category: 'flows', severity: 'low', confidence: 'low', heuristic: true,
    title: 'Row trigger without filter',
    checks: 'A Dataverse row trigger with no filter expression and no filter columns.',
    why: 'Without filters the flow runs for every change, including ones you do not care about.',
    recommendation: 'Add filter rows and filter columns (or a trigger condition) to the trigger.',
    docUrl: FLOW_TRIGGERS,
  }),
  rule({
    id: 'FLW-STATE-001', category: 'publishing', severity: 'medium', confidence: 'high', heuristic: false,
    title: 'Flow is not turned on',
    checks: 'workflow.statecode is Draft or Suspended.',
    why: 'A flow that is off does not run. Cloud flows have no separate publish date; the state is the signal.',
    recommendation: 'Turn the flow on after fixing its connections, or remove it from the solution.',
    docUrl: SOLUTION_AWARE_FLOWS,
  }),
  rule({
    id: 'ENV-001', category: 'environment', severity: 'high', confidence: 'high', heuristic: false,
    title: 'Environment variable has no value',
    checks: 'No default value and no current value in this environment (non-secret, required to run).',
    why: 'Apps and flows that read the variable fail or behave unexpectedly until a value is set.',
    recommendation: 'Set a current value in this environment, or give the variable a default value.',
    docUrl: ENV_VARS,
  }),
  rule({
    id: 'ENV-002', category: 'environment', severity: 'low', confidence: 'high', heuristic: false,
    title: 'Current value differs from the default',
    checks: 'A non-secret variable has a current value that is different from its default.',
    why: 'This is normal for environment-specific settings. It is listed so you can confirm the override is intended.',
    recommendation: 'Confirm the override. Document which values differ per environment.',
    docUrl: ENV_VARS,
  }),
  rule({
    id: 'ENV-003', category: 'environment', severity: 'low', confidence: 'low', heuristic: true,
    title: 'Environment variable with no reference found in the package',
    checks: 'No app formula or flow definition in the package mentions the variable schema name or display name.',
    why: 'An unused definition adds clutter and can hide a broken reference.',
    recommendation: 'Confirm nothing outside the package uses it, then remove it from the solution.',
    docUrl: ENV_VARS,
  }),
  rule({
    id: 'ENV-004', category: 'environment', severity: 'critical', confidence: 'high', heuristic: false,
    title: 'Secret environment variable ships a default value',
    checks: 'A secret-type variable has a default value in the package.',
    why: 'The default travels inside the solution export.',
    recommendation: 'Clear the default and set the secret per environment from Azure Key Vault.',
    docUrl: ENV_VAR_SECRETS,
  }),
  rule({
    id: 'ENV-005', category: 'environment', severity: 'high', confidence: 'medium', heuristic: true,
    title: 'Secret-named variable is not a secret type',
    checks: 'A variable whose name suggests a secret is stored as plain text.',
    why: 'Plain text values are readable by anyone who can read the variable.',
    recommendation: 'Recreate it as a Secret variable backed by Azure Key Vault.',
    docUrl: ENV_VAR_SECRETS,
  }),
  rule({
    id: 'ENV-006', category: 'environment', severity: 'medium', confidence: 'medium', heuristic: true,
    title: 'Environment-specific literal in a flow',
    checks: 'A flow action or parameter contains a URL, GUID or email address literal.',
    why: 'Literals pin the flow to one environment, site or person.',
    recommendation: 'Use environment variables or flow parameters so the solution deploys cleanly.',
    docUrl: ENV_VARS,
  }),
  rule({
    id: 'CONN-001', category: 'connections', severity: 'high', confidence: 'high', heuristic: false,
    title: 'Connection reference has no connection',
    checks: 'connectionreference.connectionid is empty in this environment.',
    why: 'Flows and apps that use it fail until a connection is bound.',
    recommendation: 'Open the connection reference and select or create a connection.',
    docUrl: CONNECTION_REFERENCES,
  }),
  rule({
    id: 'CONN-002', category: 'connections', severity: 'medium', confidence: 'high', heuristic: false,
    title: 'Connection reference is inactive',
    checks: 'connectionreference.statecode is not Active.',
    why: 'An inactive reference cannot be used by flows or apps.',
    recommendation: 'Reactivate the reference or remove it.',
    docUrl: CONNECTION_REFERENCES,
  }),
  rule({
    id: 'CONN-003', category: 'connections', severity: 'low', confidence: 'medium', heuristic: true,
    title: 'Custom connector or HTTP action in use',
    checks: 'A flow uses a custom connector or an HTTP action.',
    why: 'These can need premium licensing and extra review (authentication, endpoint ownership).',
    recommendation: 'Confirm licensing for the users and flows, and keep endpoints in environment variables.',
    docUrl: `${LEARN}/power-platform/admin/powerapps-flow-licensing-faq`,
  }),
  rule({
    id: 'CONN-004', category: 'connections', severity: 'medium', confidence: 'high', heuristic: false,
    title: 'Connection is not portable between environments',
    checks: 'A flow connection uses an embedded runtime source, or has no connection reference logical name.',
    why: 'Embedded connections store credentials in the solution and do not move between environments. A missing reference name forces manual rebinding after import.',
    recommendation: 'Use a connection reference for every connection in the flow.',
    docUrl: CONNECTION_REFERENCES,
  }),
  rule({
    id: 'SEC-001', category: 'security', severity: 'critical', confidence: 'medium', heuristic: true,
    title: 'Exposed or weakly stored credential',
    checks: 'Secret-named parameters, inline tokens, embedded connections and secret-like values in flows and web resources.',
    why: 'Credentials in a solution export are readable by anyone who can read the package.',
    recommendation: 'Rotate the credential and move it to a secret environment variable or a connection reference.',
    docUrl: ENV_VAR_SECRETS,
  }),
  rule({
    id: 'SEC-002', category: 'security', severity: 'high', confidence: 'high', heuristic: false,
    title: 'Cleartext http:// endpoint in a flow',
    checks: 'A flow contains an http:// URL (excluding localhost and schema URLs).',
    why: 'Traffic on a cleartext connection can be intercepted.',
    recommendation: 'Use https://.',
    docUrl: FLOW_ERRORS,
  }),
  rule({
    id: 'ALM-001', category: 'alm', severity: 'high', confidence: 'high', heuristic: false,
    title: 'Missing dependency',
    checks: 'Dataverse (RetrieveMissingDependencies) or solution.xml reports a required component that is not in the target.',
    why: 'Importing or upgrading fails or leaves components broken when a required component is missing.',
    recommendation: 'Install the required solution (or add the component) before deploying.',
    docUrl: SOLUTION_CONCEPTS,
  }),
  rule({
    id: 'ALM-002', category: 'alm', severity: 'low', confidence: 'high', heuristic: false,
    title: 'Unmanaged solution',
    checks: 'The solution is unmanaged.',
    why: 'Unmanaged solutions are for development. Managed solutions are recommended for deployment to test and production.',
    recommendation: 'Deploy a managed export to other environments.',
    docUrl: SOLUTION_CONCEPTS,
  }),
  rule({
    id: 'ALM-003', category: 'alm', severity: 'low', confidence: 'high', heuristic: false,
    title: 'Patch or staged upgrade present',
    checks: 'The solution has patches, or a holding solution exists for a staged upgrade.',
    why: 'A pending patch or upgrade can leave the environment with mixed versions until it is applied or deleted.',
    recommendation: 'Apply or delete the pending upgrade and clean up old patches.',
    docUrl: PATCHES,
  }),
  rule({
    id: 'PUB-001', category: 'publishing', severity: 'medium', confidence: 'medium', heuristic: true,
    title: 'Canvas app modified after it was last published',
    checks: 'canvasapp.lastmodifiedtime is later than canvasapp.lastpublishtime.',
    why: 'Users run the last published version. Saved changes are not visible to them until the app is published.',
    recommendation: 'Publish the app if the changes are ready, or discard them.',
    docUrl: SAVE_PUBLISH,
  }),
  rule({
    id: 'PUB-002', category: 'publishing', severity: 'medium', confidence: 'medium', heuristic: true,
    title: 'Model-driven app modified after it was last published',
    checks: 'appmodule.modifiedon is later than appmodule.publishedon.',
    why: 'Users see the published app. Unpublished changes are not visible to them.',
    recommendation: 'Publish the app from the app designer or Publish all customizations.',
    docUrl: PUBLISH_CUSTOMIZATIONS,
  }),
  rule({
    id: 'PUB-003', category: 'publishing', severity: 'medium', confidence: 'medium', heuristic: true,
    title: 'Agent modified after it was last published',
    checks: 'bot.modifiedon is later than bot.publishedon.',
    why: 'Channels serve the last published version of the agent.',
    recommendation: 'Publish the agent if the changes are ready.',
    docUrl: PUBLISH_AGENT,
  }),
  rule({
    id: 'PUB-004', category: 'publishing', severity: 'low', confidence: 'high', heuristic: false,
    title: 'Component has never been published',
    checks: 'A canvas app, model-driven app or agent has a modified time and no published time.',
    why: 'Nobody can run it until it is published.',
    recommendation: 'Publish it, or remove it if it is unused.',
    docUrl: SAVE_PUBLISH,
  }),
]

const BY_ID = new Map(RULES.map((entry) => [entry.id, entry]))

export function getRule(id: string): RuleDefinition {
  const found = BY_ID.get(id)
  if (!found) throw new Error(`Unknown rule ID ${id}`)
  return found
}

export function locationToText(location: FindingLocation): string {
  const parts = [location.component, location.app, location.screen, location.control, location.property, location.file]
  return parts.filter((part): part is string => Boolean(part)).join(' > ')
}

export interface FindingOverrides {
  severity?: FindingSeverity
  confidence?: Confidence
  title?: string
  explanation?: string
  recommendation?: string
  evidence?: string
  occurrences?: number
}

/** Builds a finding from the catalog so wording, links and defaults never drift. */
export function makeFinding(
  ruleId: string,
  location: FindingLocation,
  overrides: FindingOverrides = {},
): AnalysisFinding {
  const definition = getRule(ruleId)
  return {
    ruleId,
    category: definition.category,
    severity: overrides.severity ?? definition.severity,
    confidence: definition.heuristic && (overrides.confidence ?? definition.confidence) === 'high'
      ? 'medium'
      : (overrides.confidence ?? definition.confidence),
    title: overrides.title ?? definition.title,
    explanation: overrides.explanation ?? definition.why,
    recommendation: overrides.recommendation ?? definition.recommendation,
    docUrl: definition.docUrl,
    location,
    locationText: locationToText(location),
    ...(overrides.evidence ? { evidence: overrides.evidence } : {}),
    occurrences: overrides.occurrences ?? 1,
  }
}

const SEVERITY_ORDER: Record<FindingSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3 }
const CONFIDENCE_ORDER: Record<Confidence, number> = { high: 0, medium: 1, low: 2 }

/** Worst first, then most certain, then by rule and location so output is deterministic. */
export function compareFindings(a: AnalysisFinding, b: AnalysisFinding): number {
  return (
    SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
    CONFIDENCE_ORDER[a.confidence] - CONFIDENCE_ORDER[b.confidence] ||
    a.ruleId.localeCompare(b.ruleId) ||
    a.locationText.localeCompare(b.locationText)
  )
}

export const MAX_FINDINGS = 1_500
export const MAX_FINDINGS_PER_RULE_PER_APP = 25

/**
 * Collapses identical findings (same rule, location and evidence) into one with
 * a count, caps per-rule volume per app, and applies the overall output cap.
 */
export function finalizeFindings(findings: AnalysisFinding[]): { findings: AnalysisFinding[]; omitted: number } {
  const merged = new Map<string, AnalysisFinding>()
  for (const finding of findings) {
    const key = `${finding.ruleId}|${finding.locationText}|${finding.evidence ?? ''}`
    const existing = merged.get(key)
    if (existing) existing.occurrences += finding.occurrences
    else merged.set(key, { ...finding })
  }

  const sorted = [...merged.values()].sort(compareFindings)
  const perRule = new Map<string, number>()
  const kept: AnalysisFinding[] = []
  let omitted = 0
  for (const finding of sorted) {
    const scope = `${finding.ruleId}|${finding.location.app ?? finding.location.file ?? ''}`
    const seen = perRule.get(scope) ?? 0
    perRule.set(scope, seen + 1)
    if (seen >= MAX_FINDINGS_PER_RULE_PER_APP || kept.length >= MAX_FINDINGS) {
      omitted += finding.occurrences
      continue
    }
    kept.push(finding)
  }
  return { findings: kept, omitted }
}
