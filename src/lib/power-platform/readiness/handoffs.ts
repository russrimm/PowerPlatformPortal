import { z } from 'zod'
import { GUID_RE, isValidDataverseUrl } from '@/lib/validators'
import { PAC_CAPABILITIES, PAC_DOCUMENTATION, type HandoffRecipeId } from './capabilities'

export interface HandoffEnvironment {
  readonly id: string
  readonly displayName: string
  readonly instanceUrl: string | null
}

export interface HandoffSolution {
  readonly id: string
  readonly uniqueName: string
  readonly displayName: string
  readonly version: string
  readonly isManaged: boolean
}

export interface HandoffScope {
  readonly tenantId: string
  readonly source: HandoffEnvironment | null
  readonly target: HandoffEnvironment | null
  readonly solution: HandoffSolution | null
}

export interface HandoffRequest extends HandoffScope {
  readonly recipe: HandoffRecipeId
  readonly artifactPath: string
  readonly destinationPath: string
}

export interface PreparedHandoff {
  readonly filename: string
  readonly script: string
}

// PowerShell recognizes typographic quotes too. Reject them and all line/control
// separators rather than letting visually innocent input alter a script boundary.
function hasUnsafeText(value: string): boolean {
  return Array.from(value).some(character => {
    const code = character.charCodeAt(0)
    return code < 32 || (code >= 127 && code <= 159) ||
      (code >= 0x2018 && code <= 0x201f) || code === 0x2028 || code === 0x2029
  })
}
const text = z.string().max(512).refine(value => !hasUnsafeText(value), 'Control characters, line breaks, and typographic quotes are not supported.')
const guid = text.regex(GUID_RE, 'Select a valid identifier.').refine(value => value !== '00000000-0000-0000-0000-000000000000', 'An empty identifier is not a target.')
const environmentId = text.refine(value => {
  const id = value.startsWith('Default-') ? value.slice(8) : value
  return GUID_RE.test(id) && id !== '00000000-0000-0000-0000-000000000000'
}, 'Select a valid environment identifier.')
const environment = z.object({
  id: environmentId, displayName: text.min(1),
  instanceUrl: text.refine(value => value === value.trim() && isValidDataverseUrl(value), 'Select a supported public-cloud Dataverse environment URL.').nullable(),
})
const solution = z.object({
  id: guid, displayName: text.min(1),
  uniqueName: text.regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, 'Select a solution with a valid unique name.'),
  version: text.regex(/^\d+\.\d+\.\d+\.\d+$/, 'Select a solution with a four-part version.'),
  isManaged: z.boolean(),
})

function isLocalPath(value: string, extension: '.zip' | '.json'): boolean {
  if (hasUnsafeText(value) || value.length > 240 || !value.toLowerCase().endsWith(extension)) return false
  if (!/^(?:[A-Za-z]:\\|\.\\)/.test(value)) return false
  const relative = value.replace(/^(?:[A-Za-z]:\\|\.\\)/, '')
  return relative.split('\\').every(segment => segment.length > 0 &&
    !/[<>:"/|?*]/.test(segment) && !/[. ]$/.test(segment) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment))
}

const requestSchema = z.object({
  recipe: z.enum(['deployment-settings', 'source-solution-export', 'environment-settings', 'pipeline-list']),
  tenantId: text, source: environment.nullable(), target: environment.nullable(), solution: solution.nullable(),
  artifactPath: text, destinationPath: text,
}).strict().superRefine((value, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (value.recipe !== 'deployment-settings') {
    if (!guid.safeParse(value.tenantId).success) issue('Select a valid tenant before preparing this script.')
    const scope = value.recipe === 'environment-settings' ? value.target : value.source
    if (!scope?.instanceUrl) issue(`Select a ${value.recipe === 'environment-settings' ? 'target' : 'source'} environment with a supported Dataverse URL.`)
    if (scope?.id.startsWith('Default-') && scope.id.slice(8).toLowerCase() !== value.tenantId.toLowerCase()) {
      issue('The default environment must belong to the selected tenant.')
    }
  }
  if (value.recipe === 'source-solution-export') {
    if (!value.solution) issue('Select an unmanaged source solution before preparing an export.')
    if (value.solution?.isManaged) issue('Installed managed solutions cannot be exported. Select the unmanaged source solution.')
    if (value.solution?.uniqueName.toLowerCase() === 'default') issue('The Default Solution cannot be exported.')
  }
  if (value.recipe === 'deployment-settings' && !isLocalPath(value.artifactPath, '.zip')) {
    issue('Use a local ZIP path starting with .\\ or a drive letter; no network paths, traversal, or wildcards.')
  }
  if (value.recipe === 'deployment-settings' || value.recipe === 'source-solution-export') {
    const extension = value.recipe === 'deployment-settings' ? '.json' : '.zip'
    if (!isLocalPath(value.destinationPath, extension)) issue(`Use a new local ${extension} path starting with .\\ or a drive letter; no network paths, traversal, or wildcards.`)
  }
})

export function quotePowerShellLiteral(value: string): string {
  const parsed = text.safeParse(value)
  if (!parsed.success) throw new Error('Unsafe PowerShell literal: control characters, line breaks, typographic quotes, or excessive length.')
  return `'${parsed.data.replace(/'/g, "''")}'`
}

/** Include descriptive fields too: a refreshed version or URL invalidates a prior handoff. */
export function handoffScopeKey(scope: HandoffScope): string {
  return JSON.stringify([
    scope.tenantId,
    scope.source && [scope.source.id, scope.source.displayName, scope.source.instanceUrl],
    scope.target && [scope.target.id, scope.target.displayName, scope.target.instanceUrl],
    scope.solution && [scope.solution.id, scope.solution.uniqueName, scope.solution.displayName, scope.solution.version, scope.solution.isManaged],
  ])
}

export function getHandoffRequirements(input: unknown): readonly string[] {
  const parsed = requestSchema.safeParse(input)
  return parsed.success ? [] : [...new Set(parsed.error.issues.map(issue => issue.message))]
}

function pacCommand(argumentsText: string, failure: string): string[] {
  return [
    `& $Pac${argumentsText ? ` ${argumentsText}` : ''}`,
    `if ($LASTEXITCODE -ne 0) { throw ${quotePowerShellLiteral(failure)} }`,
  ]
}

const newDestination = [
  "if (Test-Path -LiteralPath $Destination) { throw 'Destination already exists. Choose a new file; no overwrite is allowed.' }",
  "if (-not (Test-Path -LiteralPath (Split-Path -Path $Destination -Parent) -PathType Container)) { throw 'Destination directory must already exist.' }",
]

export function prepareHandoff(input: unknown): PreparedHandoff {
  const parsed = requestSchema.safeParse(input)
  if (!parsed.success) throw new Error(getHandoffRequirements(input).join(' '))
  const request = parsed.data
  const command = {
    'deployment-settings': 'solution create-settings',
    'source-solution-export': 'solution export',
    'environment-settings': 'env list-settings',
    'pipeline-list': 'pipeline list',
  }[request.recipe]
  const capability = PAC_CAPABILITIES.find(item => item.id === request.recipe)
  if (!capability) throw new Error('This handoff recipe is not available.')
  const lines = [
    '# Review before running on your own workstation. Portal 360 does not execute this file.',
    `# Documentation reviewed ${capability.lastReviewed}: ${capability.documentationUrl}`,
    '# A successful command is not deployment approval or proof of downstream operation success.',
    "$ErrorActionPreference = 'Stop'",
    'Set-StrictMode -Version Latest',
    "$Pac = (Get-Command pac -CommandType Application -ErrorAction Stop).Source",
    ...pacCommand('', 'Unable to read the installed PAC version.'),
    ...pacCommand(`${command} --help`, 'This PAC version does not expose the required command help.'),
    "if ((Read-Host 'Review the installed PAC version and flags against the linked documentation. Type REVIEWED to continue') -cne 'REVIEWED') { throw 'Version and command review was not confirmed.' }",
  ]
  if (request.recipe === 'deployment-settings') {
    lines.push(
      '# Local-only: no PAC authentication, upload, or environment operation.',
      `$Artifact = ${quotePowerShellLiteral(request.artifactPath)}`,
      `$Destination = ${quotePowerShellLiteral(request.destinationPath)}`,
      "if (-not (Test-Path -LiteralPath $Artifact -PathType Leaf)) { throw 'The source ZIP does not exist.' }",
      ...newDestination,
      "Write-Host ('Source ZIP: ' + $Artifact)",
      "Write-Host ('New settings file: ' + $Destination)",
      "if ((Read-Host 'Confirm this local write by typing the exact destination path') -cne $Destination) { throw 'Local destination was not confirmed.' }",
      ...newDestination,
      ...pacCommand('solution create-settings --solution-zip $Artifact --settings-file $Destination', 'Settings generation failed. Inspect any partial file before retrying with a new destination.'),
    )
  } else {
    const selectedEnvironment = request.recipe === 'environment-settings' ? request.target : request.source
    if (!selectedEnvironment?.instanceUrl) throw new Error('A Dataverse environment is required.')
    lines.push(
      `# Authentication reference: ${PAC_DOCUMENTATION.auth}`,
      '# Public cloud only. Do not run another PAC process or switch profiles during this handoff.',
      '# Verify the displayed signed-in user and target manually; no undocumented identity-output parser is assumed.',
      `$TenantId = ${quotePowerShellLiteral(request.tenantId)}`,
      `$EnvironmentId = ${quotePowerShellLiteral(selectedEnvironment.id)}`,
      `$EnvironmentUrl = ${quotePowerShellLiteral(selectedEnvironment.instanceUrl)}`,
      "$ProfileName = 'p360-' + [Guid]::NewGuid().ToString('N').Substring(0, 20)",
      "Write-Host ('Expected tenant: ' + $TenantId + '; environment: ' + $EnvironmentId + '; URL: ' + $EnvironmentUrl)",
      "if ((Read-Host 'This creates a new local auth profile. Use your own delegated account on a private workstation. Type SIGN IN to continue') -cne 'SIGN IN') { throw 'Interactive sign-in was not confirmed.' }",
      ...pacCommand('auth create --name $ProfileName --tenant $TenantId --environment $EnvironmentUrl --cloud Public', 'Interactive sign-in failed. Do not fall back to another profile or identity.'),
      ...pacCommand('auth select --name $ProfileName', 'Unable to select the newly created profile.'),
      ...pacCommand('auth who', 'Unable to inspect the signed-in profile.'),
      ...pacCommand('env who', 'Unable to inspect the active Dataverse environment.'),
      "Write-Host ('Required tenant: ' + $TenantId + '; environment: ' + $EnvironmentId + '; URL: ' + $EnvironmentUrl)",
      "if ((Read-Host 'Compare the account, tenant, and environment above with the required target. If any are missing or different, STOP. Otherwise type tenantId/environmentId') -cne ($TenantId + '/' + $EnvironmentId)) { throw 'Delegated identity and environment verification was not confirmed.' }",
    )
    if (request.recipe === 'source-solution-export') {
      if (!request.solution) throw new Error('An unmanaged source solution is required.')
      lines.push(
        `$SolutionName = ${quotePowerShellLiteral(request.solution.uniqueName)}`,
        `$Destination = ${quotePowerShellLiteral(request.destinationPath)}`,
        "Write-Host ('Source solution: ' + $SolutionName + '; source environment: ' + $EnvironmentId + '; new local ZIP: ' + $Destination)",
        "if ((Read-Host 'Confirm this export by typing environmentId/solutionUniqueName') -cne ($EnvironmentId + '/' + $SolutionName)) { throw 'Source export target was not confirmed.' }",
        "if ((Read-Host 'Confirm the local write by typing the exact destination path') -cne $Destination) { throw 'Local destination was not confirmed.' }",
        ...newDestination,
        ...pacCommand('solution export --name $SolutionName --path $Destination --environment $EnvironmentUrl', 'Export failed. Inspect any partial ZIP before retrying with a new destination.'),
      )
    } else {
      lines.push(...pacCommand(`${command} --environment $EnvironmentUrl`, 'The scoped read failed. No successful result is established.'))
    }
    lines.push("Write-Host ('Local authentication profile retained: ' + $ProfileName + '. Manage this profile locally after review.')")
  }
  if (request.recipe === 'source-solution-export' || request.recipe === 'deployment-settings') {
    lines.push(
      "if (-not (Test-Path -LiteralPath $Destination -PathType Leaf)) { throw 'PAC returned without the expected local artifact.' }",
      "if ((Get-Item -LiteralPath $Destination).Length -eq 0) { throw 'The local artifact is empty; inspect the command outcome.' }",
      "Write-Host 'A nonempty local artifact exists. Inspect its contents and scope; no deployment or readiness pass is established. Keep it private.'",
    )
  } else {
    lines.push("Write-Host 'Review the returned evidence and its coverage. No deployment or configuration change was requested.'")
  }
  // A terminating error in a pasted block must prevent all later steps as well.
  return { filename: `portal360-${request.recipe}.ps1`, script: `& {\n${lines.map(line => `  ${line}`).join('\n')}\n}\n` }
}
