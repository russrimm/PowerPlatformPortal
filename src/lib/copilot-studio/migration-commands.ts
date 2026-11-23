/**
 * Pure helpers that turn a migration pre-flight report into the exact local
 * commands an admin runs to migrate a Classic Copilot Studio agent with the
 * Power Platform CLI and the microsoft/copilot-studio-plugin.
 *
 * Dependency-free on purpose: this module is imported by a client component, so
 * it must not pull server-only code or a YAML parser into the browser bundle.
 *
 * Every command string below is taken verbatim from the plugin's own agent
 * definitions (`/migrate`, `copilot-studio-init`, `copilot-studio-manage`).
 * Do not invent flags here — an invented flag produces a command that fails.
 */
import type { MigrationPrepReport } from './migration-prep'

/** Minimum Power Platform CLI version required by the plugin. */
export const REQUIRED_PAC_VERSION = '2.9.3'

export const PLUGIN_INSTALL_COMMANDS = [
  '/plugin marketplace add microsoft/copilot-studio-plugin',
  '/plugin install mcs-assistant@copilot-studio-plugin',
]

/** The plugin's fallback publisher prefix when the caller supplies none. */
export const DEFAULT_PUBLISHER_PREFIX = 'catmgr'

/** Copilot Studio rejects agent display names longer than this. */
export const MAX_DISPLAY_NAME_LENGTH = 30

const MIGRATED_SUFFIX = ' (migrated)'

// ─── Validation ───────────────────────────────────────────────────────────────

/**
 * Publisher prefix rules from `/migrate` step 4a: 2-8 alphanumeric characters,
 * starting with a letter, and not starting with `mscrm` (reserved by Dataverse).
 * Casing is preserved.
 */
export function validatePublisherPrefix(prefix: string): string | null {
  const value = prefix.trim()
  if (!value) return 'Enter a publisher prefix.'
  if (!/^[a-zA-Z][a-zA-Z0-9]{1,7}$/.test(value)) {
    return 'Use 2-8 alphanumeric characters starting with a letter.'
  }
  if (value.toLowerCase().startsWith('mscrm')) {
    return 'Prefixes starting with "mscrm" are reserved by Dataverse.'
  }
  return null
}

export function validateTargetDisplayName(name: string): string | null {
  const value = name.trim()
  if (!value) return 'Enter a display name for the migrated agent.'
  if (value.length > MAX_DISPLAY_NAME_LENGTH) {
    return `Display names are limited to ${MAX_DISPLAY_NAME_LENGTH} characters (currently ${value.length}).`
  }
  return null
}

// ─── Naming ───────────────────────────────────────────────────────────────────

/** The plugin's default target name: `<source displayName> (migrated)`. */
export function defaultTargetDisplayName(sourceDisplayName: string): string {
  return `${sourceDisplayName.trim()}${MIGRATED_SUFFIX}`
}

/**
 * Shorter alternatives for when `<name> (migrated)` exceeds the 30-character
 * limit. All candidates still signal that the agent is a migration.
 */
export function suggestShorterDisplayNames(sourceDisplayName: string): string[] {
  const source = sourceDisplayName.trim()
  const candidates: string[] = []

  const truncated = source.slice(0, MAX_DISPLAY_NAME_LENGTH - MIGRATED_SUFFIX.length).trim()
  if (truncated) candidates.push(`${truncated}${MIGRATED_SUFFIX}`)

  const short = source.slice(0, MAX_DISPLAY_NAME_LENGTH - ' (mig)'.length).trim()
  if (short) candidates.push(`${short} (mig)`)

  const initials = source
    .split(/[\s\-_]+/)
    .filter(Boolean)
    .map((word) => word[0]?.toUpperCase() ?? '')
    .join('')
  if (initials.length >= 2) candidates.push(`${initials}${MIGRATED_SUFFIX}`)

  return Array.from(new Set(candidates)).filter(
    (candidate) => candidate.length <= MAX_DISPLAY_NAME_LENGTH,
  )
}

/** Quote a value for a PowerShell/bash argument. */
function quote(value: string): string {
  return `"${value.replace(/"/g, '')}"`
}

// ─── Command plan ─────────────────────────────────────────────────────────────

export interface CommandStep {
  title: string
  detail: string
  commands: string[]
}

export interface CommandPlanInput {
  botIdOrSchemaName: string
  environmentId: string
  targetDisplayName: string
  publisherPrefix: string
  /** Local folder the classic agent is cloned into. */
  outputDir: string
}

export function buildCommandPlan(input: CommandPlanInput): CommandStep[] {
  const { botIdOrSchemaName, environmentId, targetDisplayName, publisherPrefix, outputDir } = input
  const targetProjectDir = `${outputDir.replace(/[\\/]$/, '')}/${targetDisplayName}`

  return [
    {
      title: `1. Install the Power Platform CLI ${REQUIRED_PAC_VERSION} or later`,
      detail:
        'The plugin refuses to run on older versions. Check the installed version by running pac with no arguments.',
      commands: ['dotnet tool install --global Microsoft.PowerApps.CLI.Tool', 'pac'],
    },
    {
      title: '2. Install the migration plugin',
      detail:
        'Run these inside your CLI agent session, not in the terminal. Remove the legacy copilot-studio@skills-for-copilot-studio plugin first if you have it — it conflicts.',
      commands: PLUGIN_INSTALL_COMMANDS,
    },
    {
      title: '3. Sign in and clone the classic agent',
      detail:
        'pac writes the agent into a subfolder of the output directory, named after its display name.',
      commands: [
        'pac auth create',
        `pac copilot clone --bot ${quote(botIdOrSchemaName)} --environment ${quote(environmentId)} --output-dir ${quote(outputDir)}`,
      ],
    },
    {
      title: '4. Run the migration',
      detail:
        'The plugin describes the classic agent, proposes a migration plan, and waits for your approval before writing anything. Answer with the display name and publisher prefix below.',
      commands: [`/migrate ${targetDisplayName}`],
    },
    {
      title: '5. Values to supply when the plugin asks',
      detail:
        'These are the decisions the plugin gates on. It initializes the target with pac copilot init and pushes with pac copilot push.',
      commands: [
        `Target display name:   ${targetDisplayName}`,
        `Publisher prefix:      ${publisherPrefix}`,
        `Target environment:    ${environmentId}`,
        `Target project dir:    ${targetProjectDir}`,
      ],
    },
  ]
}

// ─── Migration brief ──────────────────────────────────────────────────────────

/**
 * A Markdown brief the admin drops next to the cloned agent so the plugin's
 * describer and architect sub-agents start from portal-derived facts instead of
 * rediscovering them.
 */
export function buildMigrationBrief(
  report: MigrationPrepReport,
  decisions: { targetDisplayName: string; publisherPrefix: string; outputDir: string },
  generatedAt: Date = new Date(),
): string {
  const lines: string[] = []

  lines.push(`# Migration brief — ${report.agentDisplayName}`)
  lines.push('')
  lines.push(
    `Generated by Portal 360° on ${generatedAt.toISOString()} from the Dataverse definition of the source agent. ` +
      'It records the source inventory and the approved decisions; it does not replace the plugin\'s own describer report.',
  )
  lines.push('')

  lines.push('## Source agent')
  lines.push('')
  lines.push('| Field | Value |')
  lines.push('| --- | --- |')
  lines.push(`| Display name | ${report.agentDisplayName} |`)
  lines.push(`| Bot ID | ${report.botId} |`)
  lines.push(`| Schema name | ${report.schemaName ?? '—'} |`)
  lines.push(`| Environment ID | ${report.environmentId} |`)
  lines.push(`| Generation | Classic (isCLIAgent = false) |`)
  lines.push(`| Components | ${report.componentTotal} |`)
  lines.push('')

  lines.push('## Approved decisions')
  lines.push('')
  lines.push('| Decision | Value |')
  lines.push('| --- | --- |')
  lines.push(`| Target display name | ${decisions.targetDisplayName} |`)
  lines.push(`| Publisher prefix | ${decisions.publisherPrefix} |`)
  lines.push(`| Target environment | ${report.environmentId} (same as source) |`)
  lines.push(`| Clone output dir | ${decisions.outputDir} |`)
  lines.push('')

  lines.push('## Component inventory')
  lines.push('')
  if (report.groups.length === 0) {
    lines.push('No components found.')
  } else {
    lines.push('| Component type | Count |')
    lines.push('| --- | --- |')
    for (const group of report.groups) {
      lines.push(`| ${group.label} | ${group.count} |`)
    }
  }
  lines.push('')

  lines.push('## Action and tool decisions')
  lines.push('')
  if (report.actions.length === 0) {
    lines.push('No legacy actions found, so no tools will be auto-converted.')
  } else {
    lines.push('| Action | Action kind | Modern tool | Decision | Notes |')
    lines.push('| --- | --- | --- | --- | --- |')
    for (const action of report.actions) {
      lines.push(
        `| ${action.name} | ${action.actionKind ?? '—'} | ${action.toolKind ?? '—'} | ${action.decision} | ${action.reason} |`,
      )
    }
    lines.push('')
    lines.push(
      `Totals: ${report.actionTotals.migrate} to convert, ${report.actionTotals.manual} needing manual handling.`,
    )
  }
  lines.push('')

  if (report.warnings.length > 0) {
    lines.push('## ⚠️ Watch-outs')
    lines.push('')
    for (const warning of report.warnings) lines.push(`- ${warning}`)
    lines.push('')
  }

  lines.push('## Verify before trusting this brief')
  lines.push('')
  lines.push(
    '- Action decisions are predicted from the stored component YAML. The converter re-checks connector and workflow actions against the cloned files, so a decision here can still change.',
  )
  lines.push(
    '- The plugin is an experimental research project, not a supported Microsoft product. Review the generated YAML before pushing it to any environment.',
  )
  lines.push('')

  return lines.join('\n')
}
