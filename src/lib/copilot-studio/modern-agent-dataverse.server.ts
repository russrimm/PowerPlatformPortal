import 'server-only'

import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { escapeODataLiteral, normalizeDataverseUrl } from '@/lib/validators'
import { buildNativePortalLink } from '@/lib/nativePortalLinks'
import type { ModernAgentRequest } from '@/lib/schemas/modern-agent-request'
import {
  buildImportSolutionAsyncBody, buildModernAgentSolutionFiles, MODERN_AGENT_TEMPLATE,
  verifyModernAgentSolution, zipModernAgentSolution, type SolutionPublisher,
} from './modern-agent-solution'
import { buildModernAgentComponents } from './modern-agent-package'
import {
  POLL_DEFAULT_SECONDS, POLL_MAX_SECONDS, POLL_MIN_SECONDS,
  type ImportStatusResponse, type ModernAgentCheck, type ModernAgentOperation, type ValidateResponse,
} from './modern-agent-create-contracts'

/**
 * Dataverse side of "Create automatically". The agent is created by importing
 * an unmanaged solution with the documented ImportSolutionAsync action and
 * following its asyncoperation, the same route as `pac solution import`.
 * Nothing here calls PvaPublish, PvaProvision, or PvaCreateBotComponents,
 * which Microsoft documents as internal.
 *
 * Every request goes to one validated Dataverse origin with redirects refused;
 * the caller's delegated token is attached to no other host. Upstream error
 * bodies are never read or returned.
 */

export type DataverseFailureKind =
  | 'unauthorized' | 'forbidden' | 'not_found' | 'throttled' | 'timeout' | 'unavailable' | 'rejected' | 'redirect'

export class DataverseError extends Error {
  constructor(
    readonly kind: DataverseFailureKind,
    readonly status: number,
    readonly retryAfterSeconds?: number,
    /** True when the request may have reached Dataverse, so a write's outcome is unknown. */
    readonly outcomeUnknown = false,
  ) {
    super(`Dataverse request failed (${kind})`)
    this.name = 'DataverseError'
  }
}

const API = '/api/data/v9.2/'
const REQUEST_TIMEOUT_MS = 30_000
const IMPORT_TIMEOUT_MS = 120_000

function retryAfter(response: Response): number | undefined {
  const raw = response.headers.get('Retry-After')
  const seconds = raw && /^\d{1,5}$/.test(raw) ? Number(raw) : NaN
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined
}

function kindForStatus(status: number): DataverseFailureKind {
  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 429) return 'throttled'
  if (status === 408 || status === 504) return 'timeout'
  if (status >= 500) return 'unavailable'
  return 'rejected'
}

interface DataverseRequest {
  method?: 'GET' | 'POST'
  body?: unknown
  timeoutMs?: number
}

async function dataverse(instanceUrl: string, token: string, path: string, init: DataverseRequest = {}): Promise<unknown> {
  const base = normalizeDataverseUrl(instanceUrl)
  if (!base) throw new DataverseError('rejected', 400)
  const method = init.method ?? 'GET'
  let response: Response
  try {
    response = await fetch(`${base}${API}${path}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(init.timeoutMs ?? REQUEST_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    })
  } catch (error) {
    const name = error instanceof Error ? error.name : ''
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : ''
    const redirected = error instanceof TypeError && /redirect/i.test(`${error.message} ${cause}`)
    if (redirected) throw new DataverseError('redirect', 502, undefined, method === 'POST')
    throw new DataverseError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unavailable', 504, undefined, method === 'POST')
  }
  if (!response.ok) {
    const wait = retryAfter(response)
    await response.body?.cancel().catch(() => undefined)
    throw new DataverseError(kindForStatus(response.status), response.status, wait, method === 'POST' && response.status >= 500)
  }
  if (response.status === 204) return null
  return response.json().catch(() => null)
}

const rows = <T extends z.ZodType>(schema: T) => z.object({ value: z.array(schema) })
const eq = (column: string, value: string) => `$filter=${encodeURIComponent(`${column} eq '${escapeODataLiteral(value)}'`)}`

const whoAmI = z.object({ UserId: z.string().regex(/^[0-9a-f-]{36}$/i) })
const roleRows = z.object({ systemuserroles_association: z.array(z.object({ name: z.string() })).optional() })
const publisherRow = z.object({
  uniquename: z.string(), friendlyname: z.string().nullable().optional(),
  customizationprefix: z.string(), customizationoptionvalueprefix: z.number(),
})
const defaultSolutionRow = z.object({ publisherid: z.object({ customizationprefix: z.string().nullable().optional() }).nullable().optional() })

const ROLE_NAMES = ['system administrator', 'system customizer']

/** Stable identity of a reviewed request, so a confirmation applies only to the content that was checked. */
export function fingerprintRequest(request: ModernAgentRequest): string {
  return createHash('sha256').update(JSON.stringify(request)).digest('hex')
}

const check = (id: ModernAgentCheck['id'], status: ModernAgentCheck['status'], title: string, detail: string): ModernAgentCheck =>
  ({ id, status, title, detail })

export interface CheckOutcome extends ValidateResponse {
  publisher: SolutionPublisher | null
}

/**
 * Read-only dry run. It issues GET requests only: nothing is staged, imported,
 * or modified, and no content from the request leaves the portal except the
 * agent's name and schema names, used as lookup filters inside this one
 * environment.
 */
export async function runModernAgentChecks(instanceUrl: string, token: string, request: ModernAgentRequest): Promise<CheckOutcome> {
  const checks: ModernAgentCheck[] = []
  const schema = request.schemaName

  const identity = whoAmI.safeParse(await dataverse(instanceUrl, token, 'WhoAmI'))
  if (!identity.success) throw new DataverseError('unavailable', 502)
  checks.push(check('access', 'pass', 'Signed in to the environment', 'Dataverse accepted your delegated sign-in for this environment.'))

  try {
    const roles = roleRows.safeParse(await dataverse(instanceUrl, token,
      `systemusers(${identity.data.UserId})?$select=systemuserid&$expand=systemuserroles_association($select=name)`))
    const names = roles.success ? (roles.data.systemuserroles_association ?? []).map(role => role.name.toLowerCase()) : []
    checks.push(names.some(name => ROLE_NAMES.includes(name))
      ? check('roles', 'pass', 'Security role found', 'Your account has the System Customizer or System Administrator role, which can import solutions.')
      : check('roles', 'warn', 'Security role not confirmed',
        'The portal could not confirm the System Customizer or System Administrator role. A custom role with solution import privileges also works; Dataverse enforces the final decision.'))
  } catch (error) {
    if (error instanceof DataverseError && error.kind === 'throttled') throw error
    checks.push(check('roles', 'warn', 'Security role not confirmed', 'Your roles could not be read. Dataverse enforces the final decision when the agent is created.'))
  }

  let copilotStudioReady = true
  let schemaExists = false
  let nameExists = false
  try {
    const bySchema = rows(z.object({ botid: z.string() })).safeParse(await dataverse(instanceUrl, token, `bots?$select=botid&${eq('schemaname', schema)}&$top=1`))
    schemaExists = bySchema.success && bySchema.data.value.length > 0
    const byName = rows(z.object({ botid: z.string() })).safeParse(await dataverse(instanceUrl, token, `bots?$select=botid&${eq('name', request.displayName)}&$top=1`))
    nameExists = byName.success && byName.data.value.length > 0
  } catch (error) {
    if (!(error instanceof DataverseError && (error.kind === 'not_found' || error.kind === 'rejected'))) throw error
    copilotStudioReady = false
  }
  checks.push(copilotStudioReady
    ? check('copilot_studio', 'pass', 'Copilot Studio is available', 'The environment has the agent table that Copilot Studio uses.')
    : check('copilot_studio', 'block', 'Copilot Studio is not available', 'The environment does not expose the agent table. Open it in Copilot Studio once, then check again.'))
  checks.push(schemaExists
    ? check('agent_schema', 'block', 'The schema name is already used', 'An agent with this schema name exists. Nothing will be overwritten. Choose a different schema name under Advanced options.')
    : check('agent_schema', 'pass', 'The schema name is free', 'No existing agent uses this schema name.'))
  checks.push(nameExists
    ? check('agent_name', 'warn', 'An agent has the same name', 'Another agent already has this display name. Both will work, but people may confuse them.')
    : check('agent_name', 'pass', 'The agent name is unique', 'No existing agent has this display name.'))

  const solutions = rows(z.object({ uniquename: z.string() })).safeParse(await dataverse(instanceUrl, token, `solutions?$select=uniquename&${eq('uniquename', schema)}&$top=1`))
  checks.push(solutions.success && solutions.data.value.length > 0
    ? check('solution_name', 'block', 'The solution name is already used', 'A solution with this name exists, and importing would update it. Choose a different schema name.')
    : check('solution_name', 'pass', 'The solution name is free', 'A new solution with the agent schema name will be created.'))

  let componentsFree = true
  if (copilotStudioReady) {
    const found = rows(z.object({ schemaname: z.string() })).safeParse(await dataverse(instanceUrl, token,
      `botcomponents?$select=schemaname&$filter=${encodeURIComponent(`startswith(schemaname,'${escapeODataLiteral(schema)}.')`)}&$top=1`))
    componentsFree = !(found.success && found.data.value.length > 0)
  }
  checks.push(componentsFree
    ? check('component_names', 'pass', 'Component names are free', 'No leftover agent components use this schema name.')
    : check('component_names', 'block', 'Components already use this schema name', 'Existing agent components start with this schema name, and importing could update them. Choose a different schema name.'))

  let defaultPublisherPrefix: string | null = null
  try {
    const found = rows(defaultSolutionRow).safeParse(await dataverse(instanceUrl, token,
      `solutions?$select=uniquename&${eq('uniquename', 'Default')}&$expand=publisherid($select=customizationprefix)&$top=1`))
    const prefix = found.success ? found.data.value[0]?.publisherid?.customizationprefix : null
    if (typeof prefix === 'string' && /^[a-z][a-z0-9]{1,7}$/i.test(prefix)) defaultPublisherPrefix = prefix.toLowerCase()
  } catch (error) {
    if (error instanceof DataverseError && error.kind === 'throttled') throw error
  }

  let publisher: SolutionPublisher | null = null
  if (request.publisherPrefix === request.publisherPrefix.toLowerCase()) {
    const matches = rows(publisherRow).safeParse(await dataverse(instanceUrl, token,
      `publishers?$select=uniquename,friendlyname,customizationprefix,customizationoptionvalueprefix&${eq('customizationprefix', request.publisherPrefix)}&$top=2`))
    const only = matches.success && matches.data.value.length === 1 ? matches.data.value[0] : undefined
    if (only && only.customizationprefix === request.publisherPrefix) {
      publisher = {
        uniqueName: only.uniquename,
        friendlyName: only.friendlyname?.trim() || only.uniquename,
        customizationPrefix: only.customizationprefix,
        optionValuePrefix: only.customizationoptionvalueprefix,
      }
    }
  }
  checks.push(publisher
    ? check('publisher', 'pass', 'Publisher found', `The agent will use the existing publisher with prefix "${publisher.customizationPrefix}". No publisher is created.`)
    : check('publisher', 'block', 'No publisher uses this prefix',
      defaultPublisherPrefix
        ? `No publisher in this environment uses "${request.publisherPrefix}". This environment's default publisher uses "${defaultPublisherPrefix}".`
        : `No publisher in this environment uses "${request.publisherPrefix}". Use the prefix of an existing publisher under Advanced options.`))

  checks.push(check('solution_layer', 'pass', 'Creates a new unmanaged solution',
    `Creates the unmanaged solution "${schema}" version 1.0.0.0. Existing solutions and components are not modified, and the agent is not published.`))

  return {
    ok: !checks.some(item => item.status === 'block'),
    fingerprint: fingerprintRequest(request),
    checks,
    defaultPublisherPrefix,
    publisher,
  }
}

/** Builds, verifies, and submits the package. The caller has already run the checks and holds the create lock. */
export async function startModernAgentImport(
  instanceUrl: string,
  token: string,
  request: ModernAgentRequest,
  publisher: SolutionPublisher,
): Promise<{ asyncOperationId: string; importJobId: string }> {
  const files = buildModernAgentSolutionFiles(request, publisher)
  const zip = await zipModernAgentSolution(files)
  await verifyModernAgentSolution(zip, request, publisher)
  const importJobId = randomUUID()
  const result = z.object({ AsyncOperationId: z.string().regex(/^[0-9a-f-]{36}$/i) }).safeParse(
    await dataverse(instanceUrl, token, 'ImportSolutionAsync', {
      method: 'POST', body: buildImportSolutionAsyncBody(zip, importJobId), timeoutMs: IMPORT_TIMEOUT_MS,
    }),
  )
  // An accepted request without an operation id cannot be followed, so it is reported as unconfirmed.
  if (!result.success) throw new DataverseError('unavailable', 502, undefined, true)
  return { asyncOperationId: result.data.AsyncOperationId, importJobId }
}

const asyncOperationRow = z.object({ statecode: z.number(), statuscode: z.number() })
const importJobRow = z.object({ progress: z.number().nullable().optional() })
const createdBotRow = z.object({
  botid: z.string(), template: z.string().nullable().optional(), accesscontrolpolicy: z.number().nullable().optional(),
  authenticationmode: z.number().nullable().optional(), authenticationtrigger: z.number().nullable().optional(),
  publishedon: z.string().nullable().optional(),
})

const clamp = (seconds: number) => Math.min(POLL_MAX_SECONDS, Math.max(POLL_MIN_SECONDS, seconds))

/**
 * Reads the import's state once. Success is reported only when the asyncoperation
 * completed with status 30 and the agent can be read back from the environment.
 */
export async function readModernAgentImport(token: string, operation: ModernAgentOperation): Promise<ImportStatusResponse> {
  const { instanceUrl } = operation
  let job: z.infer<typeof asyncOperationRow>
  try {
    const parsed = asyncOperationRow.safeParse(await dataverse(instanceUrl, token,
      `asyncoperations(${operation.asyncOperationId})?$select=statecode,statuscode`))
    if (!parsed.success) throw new DataverseError('unavailable', 502)
    job = parsed.data
  } catch (error) {
    // A throttled poll is not a failure: honor the provider's hint and ask again.
    if (error instanceof DataverseError && error.kind === 'throttled') {
      return { state: 'running', retryAfterSeconds: clamp(error.retryAfterSeconds ?? POLL_DEFAULT_SECONDS), progress: null }
    }
    throw error
  }

  if (job.statecode !== 3) {
    let progress: number | null = null
    try {
      const parsed = importJobRow.safeParse(await dataverse(instanceUrl, token, `importjobs(${operation.importJobId})?$select=progress`))
      if (parsed.success && typeof parsed.data.progress === 'number') progress = Math.min(100, Math.max(0, Math.round(parsed.data.progress)))
    } catch {
      progress = null
    }
    return { state: 'running', retryAfterSeconds: POLL_DEFAULT_SECONDS, progress }
  }
  if (job.statuscode === 32) {
    return { state: 'failed', reason: 'canceled', message: 'The import was canceled. Nothing was created.' }
  }
  if (job.statuscode !== 30) {
    return { state: 'failed', reason: 'import_failed', message: 'Dataverse reported that the import failed. Open Solutions > History in the environment and download the log. Nothing was created that the portal could confirm.' }
  }

  const found = rows(createdBotRow).safeParse(await dataverse(instanceUrl, token,
    `bots?$select=botid,template,accesscontrolpolicy,authenticationmode,authenticationtrigger,publishedon&${eq('schemaname', operation.schemaName)}&$top=1`))
  const bot = found.success ? found.data.value[0] : undefined
  if (!bot || bot.template !== MODERN_AGENT_TEMPLATE) {
    return { state: 'failed', reason: 'agent_not_found', message: 'The import finished, but the agent could not be found in the environment. Check Solutions in the environment before trying again.' }
  }
  return {
    state: 'succeeded',
    agent: {
      botId: bot.botid,
      schemaName: operation.schemaName,
      studioUrl: buildNativePortalLink('copilotStudio.agentRoot', { environmentId: operation.environmentId, botId: bot.botid }).href,
      readerPolicyApplied: bot.accesscontrolpolicy === 1 && bot.authenticationmode === 2 && bot.authenticationtrigger === 1,
      published: Boolean(bot.publishedon),
    },
  }
}

/** Component identities of a request, for tests and the audit trail. */
export function componentCount(request: ModernAgentRequest): number {
  return buildModernAgentComponents(request).length
}
