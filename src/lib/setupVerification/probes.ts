/**
 * The automated, read-only probes.
 *
 * Each probe takes a context and returns an outcome: a status, a closed reason
 * code, a coverage level and a few facts. Probes never see the report that is
 * built from them, never throw their detail into it, and reach Microsoft only
 * through `ctx.token` (the shared delegated-token helpers) and `ctx.deps.http`
 * (the allowlisted read-only client).
 */

import { resolveEntraCredentials } from '@/lib/authConfig'
import { INVENTORY_QUERY_URL } from '@/lib/power-platform-inventory-api'
import { normalizeDataverseUrl } from '@/lib/validators'
import type { BackendHealth, StorageHealthReport, StorageStatus } from '@/lib/storageHealth/types'
import { CREDIT_REPORT_ADMIN_ROLES, SCOPE_EXPECTATIONS, type ResourceId } from './catalog'
import {
  classifyHttpStatus, classifyTokenError, classifyTransportError, outcome, readTokenClaims, scopeFacts,
  type ProbeOutcome, type TokenClaims,
} from './classify'
import type { ReadOnlyHttp, ReadOnlyResponse } from './readOnlyHttp'
import type { ProbeCoverage, ProbeFact, ProbeReason } from './types'

export interface IdentitySnapshot {
  /** The session carries a verified issuing organization. */
  accountTenantBound: boolean
  /** Compared with token claims. Never emitted. */
  accountTenantId: string | null
  /** The tenant the portal authorized for this request. */
  selectedTenantId: string
  tokens: { access: boolean; id: boolean; refresh: boolean }
}

export interface SetupVerificationDeps {
  now(): number
  identity(): Promise<IdentitySnapshot>
  /** The shared delegated-token helpers. Throws what they throw. */
  acquireToken(resource: ResourceId, options?: { instanceUrl?: string }): Promise<string>
  http: ReadOnlyHttp
  storageHealth(): Promise<StorageHealthReport>
  env: Readonly<Record<string, string | undefined>>
}

export interface SampledEnvironment {
  /** Used only to build the flow request path. Never emitted. */
  id: string | null
  /** A validated Dataverse origin. Never emitted. */
  dataverseUrl: string | null
}

type TokenResult = { ok: true; token: string } | { ok: false; outcome: ProbeOutcome }

export interface ProbeState {
  identity: IdentitySnapshot | null
  /** Opened by the sign-in probe. Delegated probes fail explicitly while it is closed. */
  gate: { open: boolean; outcome: ProbeOutcome }
  environment: SampledEnvironment | undefined
}

export interface ProbeContext {
  deps: SetupVerificationDeps
  signal: AbortSignal
  /** Shared by every probe in a run, so a scoped copy of the context (with its own signal) still sees it. */
  state: ProbeState
  token(resource: ResourceId, options?: { instanceUrl?: string }): Promise<TokenResult>
  storage(): Promise<StorageHealthReport | null>
}

export function createProbeContext(deps: SetupVerificationDeps, signal: AbortSignal): ProbeContext {
  const tokens = new Map<ResourceId, Promise<TokenResult>>()
  let storage: Promise<StorageHealthReport | null> | null = null
  return {
    deps,
    signal,
    state: { identity: null, gate: { open: false, outcome: outcome('not_run', 'dependency_unavailable') }, environment: undefined },
    // One token per resource per run, shared by the probes that need it.
    token(resource, options) {
      let pending = tokens.get(resource)
      if (!pending) {
        pending = deps.acquireToken(resource, options).then(
          (token): TokenResult => ({ ok: true, token }),
          (error: unknown): TokenResult => ({ ok: false, outcome: classifyTokenError(error) }),
        )
        tokens.set(resource, pending)
      }
      return pending
    },
    storage() {
      storage ??= deps.storageHealth().then(report => report, () => null)
      return storage
    },
  }
}

const present = (env: SetupVerificationDeps['env'], name: string) => Boolean(env[name]?.trim())
const presence = (value: boolean): ProbeFact['value'] => (value ? 'present' : 'missing')

async function withToken(
  ctx: ProbeContext,
  resource: ResourceId,
  run: (token: string, claims: TokenClaims) => Promise<ProbeOutcome>,
  options?: { instanceUrl?: string },
): Promise<ProbeOutcome> {
  if (!ctx.state.gate.open) return ctx.state.gate.outcome
  const result = await ctx.token(resource, options)
  if (!result.ok) return result.outcome
  return run(result.token, readTokenClaims(result.token))
}

async function readCall(ctx: ProbeContext, request: Parameters<ReadOnlyHttp>[0]): Promise<ReadOnlyResponse | ProbeOutcome> {
  try {
    return await ctx.deps.http(request, ctx.signal)
  } catch (error) {
    return classifyTransportError(error)
  }
}

const isOutcome = (value: ReadOnlyResponse | ProbeOutcome): value is ProbeOutcome => 'reason' in value

interface PassShape {
  reason?: ProbeReason
  coverage?: ProbeCoverage
}

/**
 * Turns an HTTP status into an outcome. A 2xx passes, partially when a
 * recommended scope is absent. A 401 or 403 with a required scope missing from
 * the token is consent, which a bare 403 could not tell apart from a role gap.
 */
function finishRead(
  status: number,
  resource: ResourceId,
  claims: TokenClaims,
  facts: ProbeFact[],
  pass: PassShape = {},
): ProbeOutcome {
  const expectation = SCOPE_EXPECTATIONS[resource]
  if (status >= 200 && status < 300) {
    const missing = expectation?.recommended.some(scope => claims.scopes === null || !claims.scopes.includes(scope)) ?? false
    if (missing) return outcome('passed', 'ok_scopes_partial', { coverage: 'partial', facts })
    return outcome('passed', pass.reason ?? 'ok', { coverage: pass.coverage ?? 'complete', facts })
  }
  const scopeMissing = expectation && claims.scopes !== null && expectation.required.some(scope => !claims.scopes?.includes(scope))
  if ((status === 401 || status === 403) && scopeMissing) return outcome('needs_consent', 'consent_required', { facts })
  return { ...classifyHttpStatus(status), facts }
}

function scopeFactsFor(resource: ResourceId, claims: TokenClaims): ProbeFact[] {
  const expectation = SCOPE_EXPECTATIONS[resource]
  return expectation ? scopeFacts(claims, [...expectation.required, ...expectation.recommended]) : []
}

const sameTenant = (claim: string | null, expected: string | null): ProbeFact['value'] =>
  claim === null || expected === null ? 'unknown' : claim === expected.toLowerCase() ? 'yes' : 'no'

export async function probeSignIn(ctx: ProbeContext): Promise<ProbeOutcome> {
  const identity = await ctx.deps.identity()
  ctx.state.identity = identity
  const anyToken = identity.tokens.access || identity.tokens.id || identity.tokens.refresh
  const isAccountTenant = identity.accountTenantId !== null &&
    identity.accountTenantId.toLowerCase() === identity.selectedTenantId.toLowerCase()
  const facts: ProbeFact[] = [
    { label: 'Signed in', value: 'yes' },
    { label: 'Verified organization bound to the session', value: identity.accountTenantBound ? 'yes' : 'no' },
    { label: 'Selected tenant is the organization you signed in to', value: isAccountTenant ? 'yes' : 'no' },
    { label: 'Session tokens available', value: anyToken ? 'yes' : 'no' },
    { label: 'Refresh token available', value: identity.tokens.refresh ? 'yes' : 'no' },
  ]
  const fail = (reason: ProbeReason): ProbeOutcome => {
    const failed = outcome('unavailable', reason, { facts })
    ctx.state.gate = { open: false, outcome: outcome('unavailable', reason) }
    return failed
  }
  if (!identity.accountTenantBound) return fail('tenant_not_bound')
  if (!anyToken) return fail('session_expired')
  if (!isAccountTenant) return fail('tenant_unsupported')
  ctx.state.gate = { open: true, outcome: outcome('passed', 'ok') }
  return outcome('passed', 'ok', { facts })
}

export async function probeAuthConfig(ctx: ProbeContext): Promise<ProbeOutcome> {
  const env = ctx.deps.env
  const credentials = resolveEntraCredentials(env as NodeJS.ProcessEnv)
  const facts: ProbeFact[] = [
    { label: 'AUTH_URL', value: presence(present(env, 'AUTH_URL') || present(env, 'NEXTAUTH_URL')) },
    { label: 'AUTH_SECRET', value: presence(present(env, 'AUTH_SECRET') || present(env, 'NEXTAUTH_SECRET')) },
    { label: 'Client ID', value: presence(Boolean(credentials.clientId?.trim())) },
    { label: 'Client secret', value: presence(Boolean(credentials.clientSecret?.trim())) },
  ]
  return facts.every(fact => fact.value === 'present')
    ? outcome('passed', 'ok', { facts })
    : outcome('not_configured', 'not_configured', { facts })
}

export async function probeGraph(ctx: ProbeContext): Promise<ProbeOutcome> {
  return withToken(ctx, 'graph', async (token, claims) => {
    const facts = scopeFactsFor('graph', claims)
    const binding = sameTenant(claims.tenantId, ctx.state.identity?.accountTenantId ?? null)
    facts.push({ label: 'Token issued for the organization you signed in to', value: binding })
    if (binding === 'no') return outcome('unavailable', 'tenant_mismatch', { facts })
    const response = await readCall(ctx, { method: 'GET', url: 'https://graph.microsoft.com/v1.0/me?$select=id', token })
    if (isOutcome(response)) return { ...response, facts }
    return finishRead(response.status, 'graph', claims, facts)
  })
}

const ENVIRONMENT_NAME = /^[A-Za-z0-9-]{1,64}$/
const ENVIRONMENT_LIST_MAX_BYTES = 4 * 1024 * 1024

function sampleEnvironment(json: unknown): { sample: SampledEnvironment; count: number } {
  const list = json && typeof json === 'object' && Array.isArray((json as { value?: unknown }).value)
    ? (json as { value: unknown[] }).value : []
  let id: string | null = null
  let dataverseUrl: string | null = null
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as { name?: unknown; properties?: { linkedEnvironmentMetadata?: { instanceUrl?: unknown } } }
    if (id === null && typeof record.name === 'string' && ENVIRONMENT_NAME.test(record.name)) id = record.name
    const instanceUrl = record.properties?.linkedEnvironmentMetadata?.instanceUrl
    if (dataverseUrl === null && typeof instanceUrl === 'string') dataverseUrl = normalizeDataverseUrl(instanceUrl)
    if (id !== null && dataverseUrl !== null) break
  }
  return { sample: { id, dataverseUrl }, count: list.length }
}

export async function probePowerApps(ctx: ProbeContext): Promise<ProbeOutcome> {
  return withToken(ctx, 'powerAppsService', async (token, claims) => {
    const facts = scopeFactsFor('powerAppsService', claims)
    const response = await readCall(ctx, {
      method: 'GET',
      url: 'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=2021-04-01&$expand=properties.linkedEnvironmentMetadata',
      token,
      readBody: true,
      maxBytes: ENVIRONMENT_LIST_MAX_BYTES,
    })
    if (isOutcome(response)) return { ...response, facts }
    if (response.status >= 200 && response.status < 300) {
      if (response.invalid) return outcome('unavailable', 'unexpected_response', { facts })
      const { sample, count } = sampleEnvironment(response.json)
      ctx.state.environment = sample
      if (!response.truncated) facts.push({ label: 'Environments returned', value: count > 0 ? 'at least one' : 'none' })
    }
    return finishRead(response.status, 'powerAppsService', claims, facts)
  })
}

export async function probePowerPlatformApi(ctx: ProbeContext): Promise<ProbeOutcome> {
  return withToken(ctx, 'powerPlatformApi', async (token, claims) => {
    const facts = scopeFactsFor('powerPlatformApi', claims)
    const response = await readCall(ctx, {
      method: 'POST',
      url: INVENTORY_QUERY_URL,
      token,
      body: {
        TableName: 'PowerPlatformResources',
        Clauses: [{ $type: 'project', FieldList: ['name'] }, { $type: 'take', TakeCount: 1 }],
      },
    })
    if (isOutcome(response)) return { ...response, facts }
    return finishRead(response.status, 'powerPlatformApi', claims, facts)
  })
}

export async function probeArm(ctx: ProbeContext): Promise<ProbeOutcome> {
  return withToken(ctx, 'arm', async (token, claims) => {
    const facts = scopeFactsFor('arm', claims)
    const response = await readCall(ctx, { method: 'GET', url: 'https://management.azure.com/subscriptions?api-version=2020-01-01', token })
    if (isOutcome(response)) return { ...response, facts }
    return finishRead(response.status, 'arm', claims, facts)
  })
}

/** A token is the whole check: the service needs a resource or role that only the person can choose. */
async function tokenOnly(ctx: ProbeContext, resource: ResourceId): Promise<ProbeOutcome> {
  return withToken(ctx, resource, async (_token, claims) => {
    const facts = scopeFactsFor(resource, claims)
    const expectation = SCOPE_EXPECTATIONS[resource]
    const missing = claims.scopes !== null && (expectation?.required.some(scope => !claims.scopes?.includes(scope)) ?? false)
    if (missing) return outcome('needs_consent', 'consent_required', { facts })
    return outcome('passed', 'ok_token_only', { coverage: 'partial', facts })
  })
}

export const probePva = (ctx: ProbeContext) => tokenOnly(ctx, 'pva')
export const probeAppInsights = (ctx: ProbeContext) => tokenOnly(ctx, 'logAnalytics')
export const probePurview = (ctx: ProbeContext) => tokenOnly(ctx, 'purview')

export async function probeFlowService(ctx: ProbeContext): Promise<ProbeOutcome> {
  return withToken(ctx, 'flowService', async (token, claims) => {
    const facts = scopeFactsFor('flowService', claims)
    const environmentId = ctx.state.environment?.id
    if (!environmentId) return outcome('passed', 'ok_token_only', { coverage: 'partial', facts })
    const response = await readCall(ctx, {
      method: 'GET',
      url: `https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/${environmentId}/flows?api-version=2016-11-01&$top=1`,
      token,
    })
    if (isOutcome(response)) return { ...response, facts }
    return finishRead(response.status, 'flowService', claims, facts, { reason: 'ok_sampled', coverage: 'partial' })
  })
}

export async function probeDataverse(ctx: ProbeContext): Promise<ProbeOutcome> {
  if (!ctx.state.gate.open) return ctx.state.gate.outcome
  const environment = ctx.state.environment
  if (environment === undefined) return outcome('not_run', 'dependency_unavailable')
  if (!environment.dataverseUrl) return outcome('not_run', 'no_target')
  const instanceUrl = environment.dataverseUrl
  return withToken(ctx, 'dataverse', async (token, claims) => {
    const response = await readCall(ctx, { method: 'GET', url: `${instanceUrl}/api/data/v9.2/WhoAmI`, token })
    if (isOutcome(response)) return response
    return finishRead(response.status, 'dataverse', claims, [], { reason: 'ok_sampled', coverage: 'partial' })
  }, { instanceUrl })
}

export async function probeCreditReadiness(ctx: ProbeContext): Promise<ProbeOutcome> {
  return withToken(ctx, 'powerPlatformApi', async (_token, claims) => {
    if (claims.directoryRoles === null) return outcome('passed', 'ok_role_unverified', { coverage: 'partial' })
    const roles = new Set(claims.directoryRoles.map(role => role.toLowerCase()))
    const hasRole = Object.keys(CREDIT_REPORT_ADMIN_ROLES).some(role => roles.has(role))
    const facts: ProbeFact[] = [{ label: 'Administrator role the report API accepts', value: hasRole ? 'yes' : 'no' }]
    return hasRole
      ? outcome('passed', 'ok_readiness', { coverage: 'partial', facts })
      : outcome('needs_role', 'admin_role_missing', { facts })
  })
}

/** Presence only: all required settings present, none, or some of them (which is a misconfiguration). */
function configOutcome(settings: ProbeFact[], requiredNames: readonly string[]): ProbeOutcome {
  const required = settings.filter(fact => requiredNames.includes(fact.label))
  const set = required.filter(fact => fact.value === 'present').length
  if (set === required.length) return outcome('passed', 'ok_config_only', { coverage: 'partial', facts: settings })
  return outcome('not_configured', set === 0 ? 'not_configured' : 'misconfigured', { facts: settings })
}

const settingFacts = (env: SetupVerificationDeps['env'], names: readonly string[]): ProbeFact[] =>
  names.map(label => ({ label, value: presence(present(env, label)) }))

export async function probeHumanReviewConfig(ctx: ProbeContext): Promise<ProbeOutcome> {
  const names = ['PORTAL360_HITL_CONNECTOR_SECRET'] as const
  return configOutcome(settingFacts(ctx.deps.env, names), names)
}

export async function probeAlertsConfig(ctx: ProbeContext): Promise<ProbeOutcome> {
  const settings = settingFacts(ctx.deps.env, ['PORTAL360_ALERT_WEBHOOK_URL', 'PORTAL360_CRON_SECRET'])
  return configOutcome(settings, ['PORTAL360_ALERT_WEBHOOK_URL'])
}

export async function probeAssistantConfig(ctx: ProbeContext): Promise<ProbeOutcome> {
  const names = ['AZURE_ENDPOINT', 'AZURE_AI_DEPLOYMENT'] as const
  return configOutcome(settingFacts(ctx.deps.env, names), names)
}

export async function probeManagedAppsConfig(ctx: ProbeContext): Promise<ProbeOutcome> {
  const worker = [
    'MANAGED_APPS_WORKER_URL', 'MANAGED_APPS_WORKER_SECRET', 'MANAGED_APPS_TENANT_ID',
    'MANAGED_APPS_USER_ID', 'MANAGED_APPS_ENVIRONMENT_ID', 'MANAGED_APPS_PLAYER_ORIGIN',
  ] as const
  const settings = settingFacts(ctx.deps.env, [...worker, 'MANAGED_APPS_AI_ENDPOINT', 'MANAGED_APPS_AI_MODEL'])
  return configOutcome(settings, worker)
}

const STORAGE_PROBE_BACKEND = {
  'storage-redis': 'redis',
  'storage-cosmos': 'cosmos',
  'storage-app-data': 'app-data',
  'storage-history': 'storage-history',
} as const

function fromBackend(backend: BackendHealth): ProbeOutcome {
  const status: StorageStatus = backend.status
  const extra = { storageReason: backend.reason }
  switch (status) {
    case 'ok': return outcome('passed', 'ok', extra)
    case 'degraded': return outcome('passed', 'ok_degraded', { ...extra, coverage: 'partial' })
    case 'unauthorized': return outcome('needs_role', 'storage_backend', extra)
    case 'unreachable': return outcome('unavailable', 'storage_backend', extra)
    case 'misconfigured':
    case 'not-configured': return outcome('not_configured', 'storage_backend', extra)
  }
}

export function storageProbe(id: keyof typeof STORAGE_PROBE_BACKEND) {
  return async (ctx: ProbeContext): Promise<ProbeOutcome> => {
    const report = await ctx.storage()
    if (!report) return outcome('unavailable', 'storage_backend', { storageReason: 'unexpected_error' })
    const backend = report.backends.find(entry => entry.id === STORAGE_PROBE_BACKEND[id])
    return backend ? fromBackend(backend) : outcome('unavailable', 'storage_backend', { storageReason: 'unexpected_error' })
  }
}

export async function probeStorageRuntime(ctx: ProbeContext): Promise<ProbeOutcome> {
  const report = await ctx.storage()
  if (!report) return outcome('unavailable', 'storage_backend', { storageReason: 'unexpected_error' })
  const troubled = report.observed.find(entry => entry.failing || entry.mode === 'fallback')
  if (!troubled) return outcome('passed', 'ok')
  return outcome('unavailable', 'storage_backend', {
    storageReason: troubled.failing ? (troubled.lastFailureReason ?? troubled.reason) : troubled.reason,
  })
}

export const PROBE_IMPLEMENTATIONS: Readonly<Record<string, (ctx: ProbeContext) => Promise<ProbeOutcome>>> = {
  'sign-in': probeSignIn,
  'config-auth': probeAuthConfig,
  graph: probeGraph,
  'power-apps-bap': probePowerApps,
  'power-platform-api': probePowerPlatformApi,
  arm: probeArm,
  pva: probePva,
  'flow-service': probeFlowService,
  dataverse: probeDataverse,
  'credit-readiness': probeCreditReadiness,
  'config-human-review': probeHumanReviewConfig,
  'config-alerts': probeAlertsConfig,
  'config-assistant': probeAssistantConfig,
  'config-managed-apps': probeManagedAppsConfig,
  'storage-redis': storageProbe('storage-redis'),
  'storage-cosmos': storageProbe('storage-cosmos'),
  'storage-app-data': storageProbe('storage-app-data'),
  'storage-history': storageProbe('storage-history'),
  'storage-runtime': probeStorageRuntime,
  'app-insights': probeAppInsights,
  purview: probePurview,
}
