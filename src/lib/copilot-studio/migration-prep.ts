/**
 * Pre-flight analysis for migrating a Classic Copilot Studio agent (isCLIAgent = false)
 * to the modern CLI-authored harness (isCLIAgent = true).
 *
 * The actual migration is performed locally by the Power Platform CLI plus the
 * microsoft/copilot-studio-plugin. Portal 360 only inspects the source agent and
 * reports what that toolchain will be able to convert, so an admin can see the
 * scope and the blockers before installing anything.
 *
 * The action classification below intentionally mirrors the plugin's
 * `scripts/convert-actions-to-tools.js`, so the decision shown here matches the
 * decision the converter makes on the user's machine.
 */
import { parse as parseYaml } from 'yaml'

/** Raw `botcomponent` row as selected by the migration-prep route. */
export interface MigrationSourceComponent {
  botcomponentid?: string | null
  name?: string | null
  schemaname?: string | null
  description?: string | null
  componenttype?: number | null
  statecode?: number | null
  content?: string | null
  data?: string | null
}

export type ActionSupport = 'convertible' | 'unsupported' | 'invalid'

/** Decision vocabulary used by the plugin's migration plan. */
export type ActionDecision = 'migrate' | 'manual'

export type ModernToolKind = 'ConnectorTool' | 'McpTool' | 'WorkflowTool'

export interface ActionAssessment {
  /** `botcomponent.name` — the stable selector for the converter's --include/--exclude. */
  name: string
  displayName: string | null
  description: string | null
  /** e.g. `InvokeConnectorTaskAction`; null when the YAML could not be read. */
  actionKind: string | null
  /** Modern tool the converter would emit, when convertible. */
  toolKind: ModernToolKind | null
  operationId: string | null
  flowId: string | null
  connectionReference: string | null
  support: ActionSupport
  decision: ActionDecision
  reason: string
  /**
   * True when the verdict cannot be fully settled from Dataverse alone and the
   * converter re-checks it against cloned files on disk.
   */
  requiresLocalCheck: boolean
}

export interface ComponentGroup {
  key: string
  label: string
  count: number
  names: string[]
}

export interface MigrationPrepReport {
  botId: string
  agentDisplayName: string
  schemaName: string | null
  environmentId: string
  componentTotal: number
  groups: ComponentGroup[]
  actions: ActionAssessment[]
  actionTotals: { migrate: number; manual: number }
  /** Blocking or noteworthy conditions surfaced above the fold in the UI. */
  warnings: string[]
}

// ─── Component grouping ───────────────────────────────────────────────────────

// botcomponent.componenttype values, grouped by what they mean for a migration.
// Full label set lives in app/power-platform/environments/modals/utils/botParsers.ts;
// this map deliberately collapses them into migration-relevant buckets instead.
const COMPONENT_GROUPS: { key: string; label: string; types: number[] }[] = [
  { key: 'instructions', label: 'Agent instructions (Custom GPT)', types: [15] },
  { key: 'topics', label: 'Topics', types: [0, 9] },
  { key: 'actions', label: 'Actions and skills', types: [1, 13] },
  { key: 'knowledge', label: 'Knowledge sources', types: [3, 11, 16] },
  { key: 'variables', label: 'Variables', types: [2, 12] },
  { key: 'triggers', label: 'Triggers', types: [5, 17] },
  { key: 'settings', label: 'Copilot settings', types: [18] },
  { key: 'testCases', label: 'Test cases', types: [19] },
]

const ACTION_TYPES = new Set([1, 13])

// ─── YAML helpers ─────────────────────────────────────────────────────────────

function componentYaml(component: MigrationSourceComponent): string | null {
  const raw = component.content ?? component.data
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : null
}

function parseDocument(source: string): Record<string, unknown> | null {
  try {
    const parsed = parseYaml(source)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

// ─── Action classification ────────────────────────────────────────────────────

/**
 * Classify one classic action the way `convert-actions-to-tools.js` would.
 *
 * Flow actions are reported as convertible but flagged `requiresLocalCheck`: the
 * converter resolves them by matching `action.flowId` to the ID suffix of a folder
 * under the cloned `workflows/` directory, which does not exist until `pac copilot
 * clone` has run, so the portal cannot confirm the match.
 */
export function assessAction(component: MigrationSourceComponent): ActionAssessment {
  const name = str(component.name) ?? str(component.schemaname) ?? '(unnamed)'
  const base = {
    name,
    displayName: null as string | null,
    description: str(component.description),
    actionKind: null as string | null,
    toolKind: null as ModernToolKind | null,
    operationId: null as string | null,
    flowId: null as string | null,
    connectionReference: null as string | null,
    requiresLocalCheck: false,
  }

  const source = componentYaml(component)
  if (!source) {
    return {
      ...base,
      support: 'invalid',
      decision: 'manual',
      reason: 'No YAML definition stored on the component — inspect it after cloning.',
    }
  }

  const document = parseDocument(source)
  if (!document) {
    return {
      ...base,
      support: 'invalid',
      decision: 'manual',
      reason: 'Component YAML could not be parsed.',
    }
  }

  const metadata = record(document['mcs.metadata'])
  const displayName =
    str(metadata.componentName) ?? str(document.modelDisplayName) ?? null
  const description =
    str(metadata.description) ?? str(document.modelDescription) ?? base.description

  const action = record(document.action)
  const actionKind = str(action.kind)
  const operationId =
    str(action.operationId) ?? str(record(action.operationDetails).operationId)
  const flowId = str(action.flowId)
  const connectionReference = str(action.connectionReference)

  const common = {
    ...base,
    displayName,
    description,
    actionKind,
    operationId,
    flowId,
    connectionReference,
  }

  const topLevelKind = str(document.kind)
  if (topLevelKind !== 'TaskDialog') {
    return {
      ...common,
      support: 'unsupported',
      decision: 'manual',
      reason: `Unsupported top-level kind '${topLevelKind ?? 'unknown'}' — the converter only handles TaskDialog.`,
    }
  }

  switch (actionKind) {
    case 'InvokeConnectorTaskAction': {
      if (!connectionReference || !operationId) {
        return {
          ...common,
          support: 'invalid',
          decision: 'manual',
          reason: 'Connector action is missing a connectionReference or operationId.',
        }
      }
      return {
        ...common,
        toolKind: 'ConnectorTool',
        support: 'convertible',
        decision: 'migrate',
        reason: 'Converts to a ConnectorTool. Needs a working connection in the target environment.',
        requiresLocalCheck: true,
      }
    }
    case 'InvokeExternalAgentTaskAction':
      return {
        ...common,
        toolKind: 'McpTool',
        support: 'convertible',
        decision: 'migrate',
        reason: 'Converts to an McpTool.',
      }
    case 'InvokeFlowTaskAction': {
      if (!flowId) {
        return {
          ...common,
          support: 'invalid',
          decision: 'manual',
          reason: 'Flow action is missing flowId.',
        }
      }
      return {
        ...common,
        toolKind: 'WorkflowTool',
        support: 'convertible',
        decision: 'migrate',
        reason:
          'Converts to a WorkflowTool if the converter can match the flow to a cloned workflow folder and the flow has a manual trigger.',
        requiresLocalCheck: true,
      }
    }
    case 'InvokeAIBuilderModelTaskAction':
      return {
        ...common,
        support: 'unsupported',
        decision: 'manual',
        reason: 'AI prompt actions are not supported by the converter — rebuild this behavior by hand.',
      }
    default:
      return {
        ...common,
        support: 'unsupported',
        decision: 'manual',
        reason: `Unsupported action kind '${actionKind ?? 'unknown'}'.`,
      }
  }
}

// ─── Report ───────────────────────────────────────────────────────────────────

export function buildMigrationPrepReport(input: {
  botId: string
  agentDisplayName: string
  schemaName: string | null
  environmentId: string
  components: MigrationSourceComponent[]
}): MigrationPrepReport {
  const { components } = input

  const groups: ComponentGroup[] = COMPONENT_GROUPS.map((group) => {
    const matched = components.filter(
      (c) => typeof c.componenttype === 'number' && group.types.includes(c.componenttype),
    )
    return {
      key: group.key,
      label: group.label,
      count: matched.length,
      names: matched.map((c) => str(c.name) ?? '(unnamed)').sort((a, b) => a.localeCompare(b)),
    }
  }).filter((group) => group.count > 0)

  const actions = components
    .filter((c) => typeof c.componenttype === 'number' && ACTION_TYPES.has(c.componenttype))
    .map(assessAction)
    .sort((a, b) => a.name.localeCompare(b.name))

  const actionTotals = {
    migrate: actions.filter((a) => a.decision === 'migrate').length,
    manual: actions.filter((a) => a.decision === 'manual').length,
  }

  const warnings: string[] = []
  if (components.length === 0) {
    warnings.push(
      'No components were returned for this agent. Confirm you have read access to its Dataverse solution before migrating.',
    )
  }
  if (actionTotals.manual > 0) {
    warnings.push(
      `${actionTotals.manual} action${actionTotals.manual === 1 ? '' : 's'} cannot be auto-converted. Their behavior must be rebuilt by hand or dropped.`,
    )
  }
  if (actions.some((a) => a.toolKind === 'ConnectorTool')) {
    warnings.push(
      'Connector-backed tools need a connection that already exists in the target environment, plus a dedicated connection reference for the migrated agent.',
    )
  }
  if (actions.some((a) => a.toolKind === 'WorkflowTool')) {
    warnings.push(
      'Workflow tools only convert when the flow exposes a manual trigger and the converter can match it to a cloned workflow folder.',
    )
  }

  return {
    botId: input.botId,
    agentDisplayName: input.agentDisplayName,
    schemaName: input.schemaName,
    environmentId: input.environmentId,
    componentTotal: components.length,
    groups,
    actions,
    actionTotals,
    warnings,
  }
}
