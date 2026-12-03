import type { ResourceId } from '@/lib/setupVerification/catalog'
import type { IdentitySnapshot, SetupVerificationDeps } from '@/lib/setupVerification/probes'
import { assertReadOnlyRequest, type ReadOnlyHttp, type ReadOnlyRequest, type ReadOnlyResponse } from '@/lib/setupVerification/readOnlyHttp'
import type { BackendHealth, BackendId, StorageHealthReport } from '@/lib/storageHealth/types'

/**
 * Distinctive values that must never appear in a report, a summary or a log.
 * Every fixture below carries them, so a leak anywhere shows up as a failed
 * `not.toContain`.
 */
export const SENTINEL = {
  tenant: '11111111-2222-4333-8444-555555555555',
  secondaryTenant: '99999999-8888-4777-8666-555555555555',
  upn: 'sentinel.admin@sentinel-corp.example',
  oid: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  dataverseHost: 'sentinelorg.crm.dynamics.com',
  environmentId: 'Default-11111111-2222-4333-8444-555555555555',
  secret: 'SENTINEL-SECRET-VALUE-d41d8cd98f00',
  rawError: 'AADSTS65001 SENTINEL-RAW-ERROR trace-id 0a1b2c3d correlation-id sentinel-corr',
  redisUrl: 'rediss://:SENTINEL-REDIS-PASSWORD@sentinel-cache.redis.cache.windows.net:6380',
} as const

export const ADMIN_ROLE = '62e90394-69f5-4237-9190-012177145e10'
export const READER_ROLE = 'f2ef992c-3afb-46b9-b7cf-a126ee74c451'

export interface TokenClaimsFixture {
  tid?: string
  scp?: string
  wids?: string[]
}

/** An unsigned JWT: Setup verification reads claims only, never verifies. */
export function jwt(resource: string, claims: TokenClaimsFixture): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const payload = { ...claims, upn: SENTINEL.upn, oid: SENTINEL.oid }
  return `${encode({ alg: 'none' })}.${encode(payload)}.SENTINEL-TOKEN-SIGNATURE-${resource}`
}

export const ALL_SCOPES: Record<string, string> = {
  graph: 'User.Read User.Read.All',
  powerAppsService: 'user_impersonation',
  powerPlatformApi: [
    'ResourceQuery.Resources.Read', 'EnvironmentManagement.Environments.Read', 'EnvironmentManagement.Settings.Read',
    'Licensing.Allocations.Read', 'Licensing.BillingPolicies.Read', 'Connectivity.Connectors.Read',
  ].join(' '),
  flowService: 'Flows.Read.All Flows.Manage.All',
  dataverse: 'user_impersonation',
  arm: 'user_impersonation',
  logAnalytics: 'Data.Read',
  pva: 'user_impersonation',
  purview: 'Purview.DelegatedAccess',
}

export function tokenFor(resource: ResourceId, overrides: TokenClaimsFixture = {}, tenant: string = SENTINEL.tenant): string {
  return jwt(resource, {
    tid: tenant,
    scp: ALL_SCOPES[resource],
    ...(resource === 'powerPlatformApi' ? { wids: [ADMIN_ROLE] } : {}),
    ...overrides,
  })
}

export const IDENTITY: IdentitySnapshot = {
  accountTenantBound: true,
  accountTenantId: SENTINEL.tenant,
  selectedTenantId: SENTINEL.tenant,
  tokens: { access: true, id: true, refresh: true },
}

export const FULL_ENV: Record<string, string> = {
  AUTH_URL: 'https://portal.example.test',
  AUTH_SECRET: SENTINEL.secret,
  AZURE_CLIENT_ID: SENTINEL.oid,
  AZURE_CLIENT_SECRET: SENTINEL.secret,
  PORTAL360_HITL_CONNECTOR_SECRET: SENTINEL.secret,
  PORTAL360_ALERT_WEBHOOK_URL: `https://${SENTINEL.dataverseHost}/hook?sig=${SENTINEL.secret}`,
  PORTAL360_CRON_SECRET: SENTINEL.secret,
  AZURE_ENDPOINT: `https://${SENTINEL.dataverseHost}`,
  AZURE_AI_DEPLOYMENT: 'sentinel-deployment',
  MANAGED_APPS_WORKER_URL: `https://${SENTINEL.dataverseHost}`,
  MANAGED_APPS_WORKER_SECRET: SENTINEL.secret,
  MANAGED_APPS_TENANT_ID: SENTINEL.tenant,
  MANAGED_APPS_USER_ID: SENTINEL.oid,
  MANAGED_APPS_ENVIRONMENT_ID: SENTINEL.environmentId,
  MANAGED_APPS_PLAYER_ORIGIN: `https://${SENTINEL.dataverseHost}`,
}

const checkedAt = '2026-12-02T12:00:00.000Z'
export const backend = (id: BackendId, status: BackendHealth['status'] = 'ok', reason: BackendHealth['reason'] = status === 'ok' ? 'ok' : 'unexpected_error'): BackendHealth => ({
  id, label: id, status, reason, latencyMs: 5, checkedAt,
})

export function storageReport(overrides: Partial<Record<BackendId, BackendHealth>> = {}, observed: StorageHealthReport['observed'] = []): StorageHealthReport {
  const backends = (['redis', 'cosmos', 'app-data', 'storage-history'] as const).map(id => overrides[id] ?? backend(id))
  return { checkedAt, cached: false, ageSeconds: 0, overall: { status: 'ok', summary: '' }, backends, stores: [], observed, limits: [] }
}

export interface FixtureResponse { status: number; json?: unknown; error?: Error; hang?: boolean }

export const BAP_BODY = {
  value: [
    { name: SENTINEL.environmentId, properties: { linkedEnvironmentMetadata: { instanceUrl: `https://${SENTINEL.dataverseHost}/` } } },
  ],
}

/** Default answers, keyed `METHOD host`. The Dataverse host is matched by suffix. */
export function defaultResponses(): Record<string, FixtureResponse> {
  return {
    'GET graph.microsoft.com': { status: 200 },
    'POST api.powerplatform.com': { status: 200 },
    'GET api.bap.microsoft.com': { status: 200, json: BAP_BODY },
    'GET api.flow.microsoft.com': { status: 200 },
    'GET management.azure.com': { status: 200 },
    'GET dataverse': { status: 200 },
  }
}

/**
 * A fixture for the read-only client. Requests still pass through the real
 * allowlist, so a probe that tried a mutating call would throw here too.
 */
export function fixtureHttp(responses: Record<string, FixtureResponse> = {}) {
  const table = { ...defaultResponses(), ...responses }
  const calls: ReadOnlyRequest[] = []
  let inFlight = 0
  let peak = 0
  const http: ReadOnlyHttp = async (request, signal) => {
    const url = assertReadOnlyRequest(request)
    calls.push(request)
    const key = url.hostname.endsWith('.dynamics.com') ? 'GET dataverse' : `${request.method} ${url.hostname}`
    const answer = table[key]
    if (!answer) throw new Error(`No fixture for ${key}`)
    inFlight++
    peak = Math.max(peak, inFlight)
    try {
      if (answer.hang) {
        await new Promise<never>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })), { once: true })
        })
      }
      if (answer.error) throw answer.error
      const response: ReadOnlyResponse = { status: answer.status, json: answer.json ?? null, truncated: false, invalid: false }
      return response
    } finally {
      inFlight--
    }
  }
  return { http, calls, peak: () => peak }
}

export function makeDeps(
  options: {
    identity?: Partial<IdentitySnapshot>
    env?: Record<string, string | undefined>
    responses?: Record<string, FixtureResponse>
    tokens?: Partial<Record<ResourceId, string | Error>>
    storage?: StorageHealthReport | Error
    now?: () => number
  } = {},
) {
  const fixture = fixtureHttp(options.responses)
  const acquired: ResourceId[] = []
  let clock = 1_700_000_000_000
  const deps: SetupVerificationDeps = {
    now: options.now ?? (() => (clock += 7)),
    identity: async () => ({ ...IDENTITY, ...options.identity }),
    acquireToken: async resource => {
      acquired.push(resource)
      const configured = options.tokens?.[resource]
      if (configured instanceof Error) throw configured
      return configured ?? tokenFor(resource)
    },
    http: fixture.http,
    storageHealth: async () => {
      if (options.storage instanceof Error) throw options.storage
      return options.storage ?? storageReport()
    },
    env: options.env ?? FULL_ENV,
  }
  return { deps, acquired, ...fixture }
}
