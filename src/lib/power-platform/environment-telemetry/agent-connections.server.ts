import 'server-only'

import type { Session } from 'next-auth'

import { requireAccountTenantId } from '@/lib/accountTenant'
import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'
import { readCachedValue, scopeCacheKey, writeCachedValue } from '@/lib/cache'
import {
  getCopilotStudioEnvInfo,
  getCopilotStudioPvaToken,
  parseAppInsightsConnectionString,
} from '@/lib/copilotStudioAppInsights'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { INVENTORY_QUERY_URL } from '@/lib/power-platform-inventory-api'
import { inventoryLiteral, inventoryWhere, type InventoryQuery } from '@/lib/power-platform/inventoryQuery'
import { mapWithConcurrency } from '@/lib/power-platform/drift/collectors/shared'

import {
  assembleAgentRows,
  isCompleteResult,
  type AgentSettingResult,
  type SettingRead,
} from './agent-connections'
import { CONSENT_DETAIL, withConsentDetail } from './consent.server'
import { createBudget, createFailureLog, requestJson, type Budget } from './http.server'
import { loadEnvironments, TelemetryRequestError } from './service.server'
import { resolveComponentsByKeys, TelemetrySourceError, type ComponentKeyMatch } from './sources.server'
import {
  MAX_AGENT_SETTING_READS,
  type AgentConnectionsPayload,
  type AgentSourceState,
} from './types'
import { asText, isGuid, normalizeEnvironmentId, normalizeHost, truncateLabel } from './validation'

/**
 * Read-only discovery of which Copilot Studio agents report to which Application
 * Insights component through their own connection string, as opposed to the
 * environment-level Data export.
 *
 * Sources and how far each can be trusted:
 *  - Agents in the environment: the Power Platform inventory (documented).
 *  - Each agent's own setting: the Copilot Studio `applicationinsightsconfiguration`
 *    endpoint the Copilot Studio pages already use. It is UNDOCUMENTED and its
 *    response carries the connection string, so it is parsed here and never
 *    returned or logged.
 *  - Matching a setting to a component you can read: Azure Resource Graph
 *    (documented), with the signed-in user's own Azure RBAC deciding visibility.
 */

export const AGENT_LIST_TIMEOUT_MS = 20_000
export const AGENT_SETTING_TIMEOUT_MS = 10_000
export const AGENT_SETTING_CONCURRENCY = 4
/** Total time one request may spend reading agent settings; no new read starts after it, and agents still waiting are reported as not read. */
export const AGENT_SETTING_BUDGET_MS = 35_000
const CACHE_TTL_SECONDS = 5 * 60
const CACHE_KEY = 'power-platform:environment-telemetry:agent-connections'

const AGENT_LIST_LIMIT_BYTES = 2 * 1024 * 1024
const AGENT_SETTING_LIMIT_BYTES = 256 * 1024

const SOURCE_NOTES = {
  agentsOk: 'Agents come from the Power Platform inventory.',
  settingsOk:
    "Each agent's own setting comes from the Copilot Studio endpoint the Copilot Studio pages use. It is undocumented, " +
    'so it can change without notice.',
  componentsOk: 'Settings are matched to resources you can read through Azure Resource Graph.',
} as const

function source(status: AgentSourceState['status'], confidence: AgentSourceState['confidence'], note: string): AgentSourceState {
  return { status, confidence, note }
}

// ── Agents in the environment ───────────────────────────────────────────────

interface AgentListing {
  state: AgentSourceState
  agents: Array<{ agentId: string; agentName: string }>
  truncated: boolean
}

interface InventoryPage {
  data?: Array<Record<string, unknown>>
  value?: Array<Record<string, unknown>>
}

function agentQuery(tenantId: string, environmentId: string): InventoryQuery {
  return {
    TableName: 'PowerPlatformResources',
    Options: { Top: MAX_AGENT_SETTING_READS + 1 },
    Clauses: [
      inventoryWhere('tenantId', '=~', [inventoryLiteral(tenantId)]),
      inventoryWhere('type', '==', [inventoryLiteral('microsoft.copilotstudio/agents')]),
      { $type: 'extend', FieldName: 'environmentId', Expression: 'tostring(properties.environmentId)' },
      inventoryWhere('environmentId', '=~', [inventoryLiteral(environmentId)]),
      { $type: 'project', FieldList: ['tenantId', 'agentId = name', 'agentName = tostring(properties.displayName)'] },
      { $type: 'orderby', FieldNamesAscDesc: { agentName: 'asc' } },
    ],
  }
}

async function listAgents(environmentId: string): Promise<AgentListing> {
  const none = (state: AgentSourceState): AgentListing => ({ state, agents: [], truncated: false })
  let token: string
  try {
    token = await withConsentDetail('powerPlatformApi', () => getPowerPlatformTokenForUser())
  } catch (error) {
    if (isDelegatedAuthRequiredError(error) && error.consentRequired) {
      return none(source('consent_required', 'documented', error.clientDetail ?? CONSENT_DETAIL.powerPlatformApi))
    }
    if (isDelegatedAuthRequiredError(error)) throw error
    console.warn('[env-telemetry] agent list: Power Platform token unavailable')
    return none(source('unavailable', 'documented', 'A Power Platform API token could not be acquired, so agents were not listed.'))
  }

  const tenantId = await requireAccountTenantId()
  const result = await requestJson<InventoryPage>({
    url: INVENTORY_QUERY_URL,
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(agentQuery(tenantId, environmentId)),
    timeoutMs: AGENT_LIST_TIMEOUT_MS,
    maxBytes: AGENT_LIST_LIMIT_BYTES,
  })

  if (!result.ok) {
    console.warn(`[env-telemetry] agent list failed status=${result.status ?? result.failure} code=${result.code ?? '-'}`)
    if (result.code === 'AADSTS65001') return none(source('consent_required', 'documented', CONSENT_DETAIL.powerPlatformApi))
    if (result.code === 'AADSTS50076' || result.code === 'AADSTS50079') {
      return none(source('unavailable', 'documented', 'The Power Platform inventory needs an additional sign-in (multifactor authentication) before it can list agents.'))
    }
    if (result.status === 403) {
      return none(source('no_access', 'documented',
        'The Power Platform inventory did not accept this account. Confirm the account has an active Power Platform administrator role ' +
        'and that the portal has ResourceQuery.Resources.Read consent.'))
    }
    return none(source('unavailable', 'documented', 'The Power Platform inventory could not be queried right now, so agents were not listed.'))
  }

  const rows = result.data?.data ?? result.data?.value ?? []
  const agents: AgentListing['agents'] = []
  for (const row of rows) {
    // A row for another tenant would mean the query was not scoped; refuse the whole answer.
    if (typeof row.tenantId !== 'string' || row.tenantId.toLowerCase() !== tenantId.toLowerCase()) {
      return none(source('unavailable', 'documented', 'The Power Platform inventory returned an unexpected result, so agents were not listed.'))
    }
    const agentId = asText(row.agentId)
    if (!isGuid(agentId)) continue
    agents.push({ agentId: agentId.toLowerCase(), agentName: truncateLabel(asText(row.agentName) ?? '(unnamed agent)', 120) })
  }
  const truncated = agents.length > MAX_AGENT_SETTING_READS
  return {
    state: source('ok', 'documented', SOURCE_NOTES.agentsOk),
    agents: agents.slice(0, MAX_AGENT_SETTING_READS),
    truncated,
  }
}

// ── Each agent's own setting ────────────────────────────────────────────────

interface SettingsRead {
  state: AgentSourceState
  results: AgentSettingResult[]
}

function notRead(agents: AgentListing['agents']): AgentSettingResult[] {
  return agents.map((agent) => ({ ...agent, read: { kind: 'failed', status: 'not_read' } }))
}

/** The HTTP status in the message of the existing environment lookup, which throws plain errors. */
function envLookupStatus(error: unknown): number | null {
  const match = /BAP environment lookup failed \((\d{3})\)/.exec(error instanceof Error ? error.message : '')
  return match ? Number(match[1]) : null
}

function readSetting(data: unknown): SettingRead {
  const config = data as { appInsightsConnectionString?: unknown; errors?: unknown } | null | undefined
  // The service can answer 200 with an error in the body; that is a failed read, not "no setting".
  if (config?.errors) return { kind: 'failed', status: 'unavailable' }
  const raw = config?.appInsightsConnectionString
  const connectionString = typeof raw === 'string' ? raw.trim() : ''
  if (!connectionString) return { kind: 'not_set' }
  const { instrumentationKey, applicationId } = parseAppInsightsConnectionString(connectionString)
  return {
    kind: 'connection',
    instrumentationKey: isGuid(instrumentationKey) ? instrumentationKey.toLowerCase() : null,
    applicationId: isGuid(applicationId) ? applicationId.toLowerCase() : null,
  }
}

async function readSettings(environmentId: string, agents: AgentListing['agents'], budget: Budget): Promise<SettingsRead> {
  if (!agents.length) return { state: source('ok', 'undocumented', SOURCE_NOTES.settingsOk), results: [] }

  let info: { tenantId: string; pvaHost: string }
  try {
    info = await withConsentDetail('powerApps', () => getCopilotStudioEnvInfo(environmentId))
  } catch (error) {
    if (isDelegatedAuthRequiredError(error) && error.consentRequired) {
      return { state: source('consent_required', 'undocumented', error.clientDetail ?? CONSENT_DETAIL.powerApps), results: notRead(agents) }
    }
    if (isDelegatedAuthRequiredError(error)) throw error
    const status = envLookupStatus(error)
    console.warn(`[env-telemetry] agent settings: environment endpoint lookup failed status=${status ?? 'error'}`)
    const note = 'The regional Copilot Studio endpoint for this environment could not be determined, so agent settings were not read.'
    return {
      state: source(status === 401 || status === 403 ? 'no_access' : 'unavailable', 'undocumented', note),
      results: notRead(agents),
    }
  }

  const host = normalizeHost(info.pvaHost)
  if (!host) {
    return {
      state: source('unavailable', 'undocumented', 'Power Platform returned an unexpected Copilot Studio endpoint, so agent settings were not read.'),
      results: notRead(agents),
    }
  }

  let token: string
  try {
    token = await withConsentDetail('pva', () => getCopilotStudioPvaToken())
  } catch (error) {
    if (isDelegatedAuthRequiredError(error) && error.consentRequired) {
      return { state: source('consent_required', 'undocumented', error.clientDetail ?? CONSENT_DETAIL.pva), results: notRead(agents) }
    }
    if (isDelegatedAuthRequiredError(error)) throw error
    console.warn('[env-telemetry] agent settings: Copilot Studio token unavailable')
    return {
      state: source('unavailable', 'undocumented', 'A Copilot Studio token could not be acquired for your account, so agent settings were not read.'),
      results: notRead(agents),
    }
  }

  const failures = createFailureLog('[env-telemetry] agent setting read failed')
  const results = await mapWithConcurrency(agents, AGENT_SETTING_CONCURRENCY, async (agent): Promise<AgentSettingResult> => {
    if (budget.expired()) return { ...agent, read: { kind: 'failed', status: 'not_read' } }
    const response = await requestJson<unknown>({
      url: `https://${host}/api/botmanagement/2022-01-15/environments/${encodeURIComponent(environmentId)}/bots/${agent.agentId}/applicationinsightsconfiguration`,
      // The regional gateway routes by tenant through this header, as the Copilot Studio pages send it.
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'x-cci-tenantid': info.tenantId },
      timeoutMs: AGENT_SETTING_TIMEOUT_MS,
      maxBytes: AGENT_SETTING_LIMIT_BYTES,
    })
    if (response.ok) {
      const read = readSetting(response.data)
      if (read.kind === 'failed') failures.record({ status: response.status, code: 'config_errors' })
      return { ...agent, read }
    }
    failures.record(response)
    // A 401 means the token was rejected, not that the agent hides its setting, so it is not cached as "no access".
    const status = response.status === 403 ? 'no_access' : response.status === 404 ? 'not_found' : 'unavailable'
    return { ...agent, read: { kind: 'failed', status } }
  })
  failures.flush()
  return { state: source('ok', 'undocumented', SOURCE_NOTES.settingsOk), results }
}

// ── Matching settings to components ─────────────────────────────────────────

interface ComponentsRead {
  state: AgentSourceState
  components: ComponentKeyMatch[] | null
}

async function matchComponents(results: readonly AgentSettingResult[]): Promise<ComponentsRead> {
  const connections = results.flatMap((result) => (result.read.kind === 'connection' ? [result.read] : []))
  if (!connections.length) return { state: source('ok', 'documented', SOURCE_NOTES.componentsOk), components: [] }
  try {
    const components = await resolveComponentsByKeys({
      instrumentationKeys: connections.flatMap((read) => (read.instrumentationKey ? [read.instrumentationKey] : [])),
      applicationIds: connections.flatMap((read) => (read.applicationId ? [read.applicationId] : [])),
    })
    return { state: source('ok', 'documented', SOURCE_NOTES.componentsOk), components }
  } catch (error) {
    if (isDelegatedAuthRequiredError(error) && error.consentRequired) {
      return { state: source('consent_required', 'documented', error.clientDetail ?? CONSENT_DETAIL.arm), components: null }
    }
    if (isDelegatedAuthRequiredError(error)) throw error
    if (error instanceof TelemetrySourceError) {
      console.warn(`[env-telemetry] agent component match failed kind=${error.kind}`)
      return {
        state: source(error.kind === 'forbidden' ? 'no_access' : 'unavailable', 'documented', error.message),
        components: null,
      }
    }
    console.warn('[env-telemetry] agent component match failed')
    return { state: source('unavailable', 'documented', 'Azure Resource Graph could not be queried right now.'), components: null }
  }
}

// ── Public entry ────────────────────────────────────────────────────────────

export interface AgentConnectionsInput {
  environmentId: string
  /** Skip the five-minute per-user cache. */
  refresh?: boolean
}

export interface AgentConnectionsOptions {
  budgetMs?: number
}

export async function buildAgentConnections(
  session: Session | null,
  input: AgentConnectionsInput,
  options: AgentConnectionsOptions = {},
): Promise<AgentConnectionsPayload> {
  const environments = await loadEnvironments(session)
  const wanted = normalizeEnvironmentId(input.environmentId)
  const env = environments.find((candidate) => normalizeEnvironmentId(candidate.environmentId) === wanted)
  if (!env) throw new TelemetryRequestError(404, 'Environment not found.')

  const key = scopeCacheKey(CACHE_KEY, session, { environmentId: wanted })
  if (!input.refresh) {
    const cached = await readCachedValue<AgentConnectionsPayload>(key)
    if (cached) return cached
  }

  const listing = await listAgents(env.environmentId)
  const settings = listing.state.status === 'ok'
    ? await readSettings(env.environmentId, listing.agents, createBudget(options.budgetMs ?? AGENT_SETTING_BUDGET_MS))
    : { state: source('unavailable', 'undocumented', 'Not read, because the agents could not be listed.'), results: [] as AgentSettingResult[] }
  const matched = settings.results.length
    ? await matchComponents(settings.results)
    : { state: source('ok', 'documented', SOURCE_NOTES.componentsOk), components: [] as ComponentKeyMatch[] }

  const agents = assembleAgentRows(settings.results, matched.components)
  const payload: AgentConnectionsPayload = {
    generatedAt: new Date().toISOString(),
    environment: { environmentId: env.environmentId, displayName: env.displayName },
    agents,
    agentsFound: listing.agents.length + (listing.truncated ? 1 : 0),
    truncated: listing.truncated,
    sources: { agents: listing.state, settings: settings.state, components: matched.state },
  }
  // A partial answer is shown but never cached, so the next request retries what failed.
  if (isCompleteResult([listing.state, settings.state, matched.state], agents)) {
    await writeCachedValue(key, payload, CACHE_TTL_SECONDS)
  }
  return payload
}
