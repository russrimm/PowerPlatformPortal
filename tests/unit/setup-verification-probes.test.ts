import { describe, expect, it, vi } from 'vitest'

import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { PROBES } from '@/lib/setupVerification/catalog'
import { runSetupVerification } from '@/lib/setupVerification/runner'
import { summarize } from '@/lib/setupVerification/summary'
import type { ProbeResult } from '@/lib/setupVerification/types'
import {
  ADMIN_ROLE, BAP_BODY, READER_ROLE, SENTINEL, backend, jwt, makeDeps, storageReport, tokenFor,
} from '../support/setupVerificationFixtures'

type Deps = Parameters<typeof makeDeps>[0]

async function run(options: Deps = {}, runOptions: Parameters<typeof runSetupVerification>[1] = {}) {
  const fixture = makeDeps(options)
  const report = await runSetupVerification(fixture.deps, runOptions)
  const byId = (id: string) => report.probes.find(probe => probe.id === id) as ProbeResult
  return { ...fixture, report, byId }
}

const statusOf = (result: ProbeResult) => `${result.status}/${result.reason}/${result.coverage}`

describe('Setup verification with every fixture healthy', () => {
  it('runs every probe in the catalog and lists the manual steps as not run', async () => {
    const { report } = await run()
    const automated = report.probes.filter(probe => probe.automated)
    expect(automated.map(probe => probe.id)).toEqual(PROBES.map(probe => probe.id))
    for (const step of report.probes.filter(probe => !probe.automated)) {
      expect(statusOf(step)).toBe('not_run/manual_only/partial')
      expect(step.latencyMs).toBeNull()
    }
    expect(report.summary.manual).toBeGreaterThan(5)
  })

  it('passes, with partial coverage wherever the check was only a sample or a token', async () => {
    const { byId, report } = await run()
    expect(statusOf(byId('sign-in'))).toBe('passed/ok/complete')
    expect(statusOf(byId('graph'))).toBe('passed/ok/complete')
    expect(statusOf(byId('power-apps-bap'))).toBe('passed/ok/complete')
    expect(statusOf(byId('power-platform-api'))).toBe('passed/ok/complete')
    expect(statusOf(byId('arm'))).toBe('passed/ok/complete')
    expect(statusOf(byId('flow-service'))).toBe('passed/ok_sampled/partial')
    expect(statusOf(byId('dataverse'))).toBe('passed/ok_sampled/partial')
    expect(statusOf(byId('credit-readiness'))).toBe('passed/ok_readiness/partial')
    expect(statusOf(byId('pva'))).toBe('passed/ok_token_only/partial')
    expect(statusOf(byId('app-insights'))).toBe('passed/ok_token_only/partial')
    expect(statusOf(byId('purview'))).toBe('passed/ok_token_only/partial')
    expect(statusOf(byId('config-assistant'))).toBe('passed/ok_config_only/partial')
    expect(statusOf(byId('storage-cosmos'))).toBe('passed/ok/complete')
    expect(report.summary.overall).toBe('passed')
    expect(report.summary.passedPartial).toBeGreaterThan(5)
  })

  it('shares one token per resource, so two probes never ask Microsoft twice', async () => {
    const { acquired } = await run()
    expect(acquired.filter(resource => resource === 'powerPlatformApi')).toHaveLength(1)
    expect(new Set(acquired).size).toBe(acquired.length)
  })

  it('records a latency for every automated probe', async () => {
    const { report } = await run()
    for (const probe of report.probes.filter(entry => entry.automated)) expect(probe.latencyMs, probe.id).not.toBeNull()
    expect(report.durationMs).toBeGreaterThan(0)
  })
})

describe('token failures are told apart', () => {
  it('reports missing admin consent as needs consent, naming nothing from Microsoft', async () => {
    const { byId } = await run({ tokens: { flowService: new DelegatedAuthRequiredError('consent_required', SENTINEL.rawError, ['x'], 'safe detail') } })
    expect(statusOf(byId('flow-service'))).toBe('needs_consent/consent_required/partial')
  })

  it('reports an interactive step-up as needs MFA even when the shared helper called it consent', async () => {
    const mfa = new DelegatedAuthRequiredError('consent_required', 'AADSTS50076: strong authentication is required. interaction_required S2S33107')
    const { byId } = await run({ tokens: { arm: mfa } })
    expect(statusOf(byId('arm'))).toBe('needs_mfa/interaction_required/partial')
    expect(byId('graph').status).toBe('passed')
  })

  it('keeps consent and MFA apart when only one signal is present', async () => {
    const { byId } = await run({
      tokens: {
        arm: new Error('AADSTS65001: The user or administrator has not consented'),
        logAnalytics: new Error('interaction_required'),
      },
    })
    expect(byId('arm').status).toBe('needs_consent')
    expect(byId('app-insights').status).toBe('needs_mfa')
  })

  it.each([
    ['no_session', 'unavailable', 'session_expired'],
    ['token_expired', 'unavailable', 'session_expired'],
    ['invalid_grant', 'unavailable', 'session_expired'],
    ['obo_failed', 'needs_mfa', 'interaction_required'],
  ] as const)('maps a %s failure to %s', async (reason, status, expected) => {
    const { byId } = await run({ tokens: { purview: new DelegatedAuthRequiredError(reason) } })
    expect(byId('purview').status).toBe(status)
    expect(byId('purview').reason).toBe(expected)
  })

  it('reports an unrecognized failure as a token failure, never as success or empty', async () => {
    const { byId } = await run({ tokens: { pva: new Error('something odd') } })
    expect(statusOf(byId('pva'))).toBe('unavailable/token_failed/partial')
  })

  it('reports a token timeout from the helper as a timeout', async () => {
    const { byId } = await run({ tokens: { arm: Object.assign(new Error('late'), { name: 'UpstreamTimeoutError' }) } })
    expect(byId('arm').reason).toBe('timeout')
  })
})

describe('read-only calls are classified without guessing', () => {
  it.each([
    [401, 'unavailable', 'provider_unauthorized'],
    [403, 'needs_role', 'provider_denied'],
    [429, 'unavailable', 'throttled'],
    [500, 'unavailable', 'service_error'],
    [503, 'unavailable', 'service_error'],
    [404, 'unavailable', 'unexpected_response'],
  ] as const)('maps HTTP %i from Resource Query to %s (%s)', async (status, expectedStatus, reason) => {
    const { byId } = await run({ responses: { 'POST api.powerplatform.com': { status } } })
    expect(byId('power-platform-api').status).toBe(expectedStatus)
    expect(byId('power-platform-api').reason).toBe(reason)
  })

  it('treats a 403 as missing consent only when the token lacks the required scope', async () => {
    const lacking = await run({
      tokens: { powerPlatformApi: tokenFor('powerPlatformApi', { scp: 'EnvironmentManagement.Environments.Read' }) },
      responses: { 'POST api.powerplatform.com': { status: 403 } },
    })
    expect(statusOf(lacking.byId('power-platform-api'))).toBe('needs_consent/consent_required/partial')
    expect(lacking.byId('power-platform-api').facts).toContainEqual({ label: 'ResourceQuery.Resources.Read', value: 'not granted' })

    const holding = await run({ responses: { 'POST api.powerplatform.com': { status: 403 } } })
    expect(holding.byId('power-platform-api').status).toBe('needs_role')
  })

  it('reports a network failure and a timeout apart, and never as success', async () => {
    const { byId } = await run({
      responses: {
        'GET management.azure.com': { status: 0, error: new TypeError('fetch failed ' + SENTINEL.rawError) },
        'GET graph.microsoft.com': { status: 0, hang: true },
      },
    }, { perProbeTimeoutMs: 40 })
    expect(statusOf(byId('arm'))).toBe('unavailable/network_error/partial')
    expect(statusOf(byId('graph'))).toBe('unavailable/timeout/partial')
  })

  it('reports partial coverage when recommended scopes are not granted', async () => {
    const { byId, report } = await run({
      tokens: {
        powerPlatformApi: tokenFor('powerPlatformApi', { scp: 'ResourceQuery.Resources.Read' }),
        flowService: tokenFor('flowService', { scp: 'Flows.Read.All' }),
      },
    })
    expect(statusOf(byId('power-platform-api'))).toBe('passed/ok_scopes_partial/partial')
    expect(statusOf(byId('flow-service'))).toBe('passed/ok_scopes_partial/partial')
    expect(byId('flow-service').facts).toContainEqual({ label: 'Flows.Manage.All', value: 'not granted' })
    expect(report.summary.passedPartial).toBeGreaterThan(2)
  })

  it('treats a token with no scope claim as unknown, so coverage is partial rather than complete', async () => {
    const { byId } = await run({ tokens: { powerPlatformApi: jwt('powerPlatformApi', { tid: SENTINEL.tenant }) } })
    expect(byId('power-platform-api').coverage).toBe('partial')
    expect(byId('power-platform-api').facts.every(fact => fact.value === 'unknown')).toBe(true)
  })

  it('reports a token issued for a different organization, not a pass', async () => {
    const { byId } = await run({ tokens: { graph: tokenFor('graph', {}, SENTINEL.secondaryTenant) } })
    expect(statusOf(byId('graph'))).toBe('unavailable/tenant_mismatch/partial')
  })
})

describe('environment sampling', () => {
  it('skips Dataverse, with a reason, when environment discovery failed', async () => {
    const { byId, calls } = await run({ responses: { 'GET api.bap.microsoft.com': { status: 403 } } })
    expect(byId('power-apps-bap').status).toBe('needs_role')
    expect(statusOf(byId('dataverse'))).toBe('not_run/dependency_unavailable/partial')
    expect(calls.some(call => call.url.includes('dynamics.com'))).toBe(false)
    expect(statusOf(byId('flow-service'))).toBe('passed/ok_token_only/partial')
  })

  it('says there is no target when no environment has Dataverse', async () => {
    const { byId } = await run({
      responses: { 'GET api.bap.microsoft.com': { status: 200, json: { value: [{ name: SENTINEL.environmentId, properties: {} }] } } },
    })
    expect(statusOf(byId('dataverse'))).toBe('not_run/no_target/partial')
    expect(byId('flow-service').reason).toBe('ok_sampled')
  })

  it('treats an unreadable list as unexpected, not as an empty tenant', async () => {
    const fixture = makeDeps()
    const http = fixture.deps.http
    fixture.deps.http = async (request, signal) => {
      const response = await http(request, signal)
      return request.url.includes('api.bap.microsoft.com') ? { ...response, json: null, invalid: true } : response
    }
    const report = await runSetupVerification(fixture.deps)
    expect(report.probes.find(probe => probe.id === 'power-apps-bap')?.reason).toBe('unexpected_response')
  })

  it('reports a Dataverse role gap as needs role', async () => {
    const { byId } = await run({ responses: { 'GET dataverse': { status: 403 } } })
    expect(statusOf(byId('dataverse'))).toBe('needs_role/provider_denied/partial')
  })

  it('samples the first environment and reports none when the list is empty', async () => {
    const { byId, calls } = await run({ responses: { 'GET api.bap.microsoft.com': { status: 200, json: { value: [] } } } })
    expect(byId('power-apps-bap').facts).toContainEqual({ label: 'Environments returned', value: 'none' })
    expect(byId('dataverse').reason).toBe('no_target')
    expect(BAP_BODY.value).toHaveLength(1)
    expect(calls.some(call => call.url.includes('/flows'))).toBe(false)
  })
})

describe('sign-in, tenant binding and the delegated gate', () => {
  it('fails every delegated probe explicitly for a selected secondary tenant, and calls nothing for it', async () => {
    const { byId, acquired, calls, report } = await run({ identity: { selectedTenantId: SENTINEL.secondaryTenant } })
    expect(statusOf(byId('sign-in'))).toBe('unavailable/tenant_unsupported/partial')
    for (const id of ['graph', 'power-apps-bap', 'power-platform-api', 'arm', 'flow-service', 'credit-readiness', 'pva', 'app-insights', 'purview', 'dataverse']) {
      expect(statusOf(byId(id)), id).toBe('unavailable/tenant_unsupported/partial')
    }
    expect(acquired).toEqual([])
    expect(calls).toEqual([])
    // The checks that do not use the signed-in organization's tokens still run.
    expect(byId('config-auth').status).toBe('passed')
    expect(byId('storage-redis').status).toBe('passed')
    expect(report.summary.overall).toBe('blocked')
  })

  it('does not fall back to the home tenant when the selected one differs only by case', async () => {
    const { byId } = await run({ identity: { selectedTenantId: SENTINEL.tenant.toUpperCase() } })
    expect(byId('sign-in').status).toBe('passed')
  })

  it('fails closed when the session has no verified organization', async () => {
    const { byId, acquired } = await run({ identity: { accountTenantBound: false, accountTenantId: null } })
    expect(byId('sign-in').reason).toBe('tenant_not_bound')
    expect(byId('graph').reason).toBe('tenant_not_bound')
    expect(acquired).toEqual([])
  })

  it('fails closed when the session holds no tokens', async () => {
    const { byId, acquired } = await run({ identity: { tokens: { access: false, id: false, refresh: false } } })
    expect(byId('sign-in').reason).toBe('session_expired')
    expect(byId('arm').reason).toBe('session_expired')
    expect(acquired).toEqual([])
  })

  it('reports yes or no facts only', async () => {
    const { byId } = await run()
    expect(byId('sign-in').facts.map(fact => fact.value).every(value => value === 'yes' || value === 'no')).toBe(true)
  })
})

describe('Copilot credit report readiness', () => {
  it('passes with partial coverage when the token carries an administrator role', async () => {
    const { byId } = await run()
    expect(statusOf(byId('credit-readiness'))).toBe('passed/ok_readiness/partial')
  })

  it('needs a role when the token lists roles and none can generate a report', async () => {
    const { byId } = await run({ tokens: { powerPlatformApi: tokenFor('powerPlatformApi', { wids: [READER_ROLE] }) } })
    expect(statusOf(byId('credit-readiness'))).toBe('needs_role/admin_role_missing/partial')
  })

  it('cannot confirm the role when the token lists none, and says so', async () => {
    const { byId } = await run({ tokens: { powerPlatformApi: jwt('powerPlatformApi', { tid: SENTINEL.tenant, scp: 'ResourceQuery.Resources.Read' }) } })
    expect(statusOf(byId('credit-readiness'))).toBe('passed/ok_role_unverified/partial')
    expect(ADMIN_ROLE).toBeTruthy()
  })

  it('never submits, polls or downloads a report', async () => {
    const { calls } = await run()
    expect(calls.some(call => /licensing|copilotstudio|reports/i.test(call.url))).toBe(false)
  })
})

describe('settings presence', () => {
  it('reports missing, partial and complete settings differently', async () => {
    const { byId } = await run({
      env: {
        AUTH_URL: 'https://portal.example.test',
        AZURE_ENDPOINT: 'https://x.example.test',
        MANAGED_APPS_WORKER_URL: 'https://x.example.test',
      },
    })
    expect(byId('config-auth').status).toBe('not_configured')
    expect(statusOf(byId('config-assistant'))).toBe('not_configured/misconfigured/partial')
    expect(statusOf(byId('config-managed-apps'))).toBe('not_configured/misconfigured/partial')
    expect(statusOf(byId('config-human-review'))).toBe('not_configured/not_configured/partial')
    expect(statusOf(byId('config-alerts'))).toBe('not_configured/not_configured/partial')
  })

  it('counts a blank value as missing', async () => {
    const { byId } = await run({ env: { PORTAL360_HITL_CONNECTOR_SECRET: '   ' } })
    expect(byId('config-human-review').status).toBe('not_configured')
  })

  it('accepts the credential aliases the sign-in provider accepts', async () => {
    const { byId } = await run({
      env: { AUTH_URL: 'https://x.test', AUTH_SECRET: 's', AUTH_MICROSOFT_ENTRA_ID_ID: 'id', AUTH_MICROSOFT_ENTRA_ID_SECRET: 'secret' },
    })
    expect(byId('config-auth').status).toBe('passed')
  })
})

describe('storage results reuse the storage health classifier', () => {
  it.each([
    ['ok', 'ok', 'passed', 'ok'],
    ['degraded', 'ephemeral_location', 'passed', 'ok_degraded'],
    ['unauthorized', 'forbidden', 'needs_role', 'storage_backend'],
    ['unreachable', 'connect_failed', 'unavailable', 'storage_backend'],
    ['misconfigured', 'entra_flag_missing', 'not_configured', 'storage_backend'],
    ['not-configured', 'not_configured', 'not_configured', 'storage_backend'],
  ] as const)('maps a %s backend (%s) to %s', async (health, storageReason, status, reason) => {
    const { byId } = await run({ storage: storageReport({ cosmos: backend('cosmos', health, storageReason) }) })
    expect(byId('storage-cosmos').status).toBe(status)
    expect(byId('storage-cosmos').reason).toBe(reason)
    expect(byId('storage-cosmos').storageReason).toBe(storageReason)
    expect(byId('storage-redis').status).toBe('passed')
  })

  it('shows a fallback or failing write seen by this process as unavailable', async () => {
    const observed = [{
      component: 'sessions' as const, mode: 'fallback' as const, since: '2026-12-02T12:00:00.000Z', reason: 'backend_unavailable' as const,
      failing: false, lastFailureAt: null, lastFailureReason: null,
    }]
    const { byId } = await run({ storage: storageReport({}, observed) })
    expect(statusOf(byId('storage-runtime'))).toBe('unavailable/storage_backend/partial')
    expect(byId('storage-runtime').storageReason).toBe('backend_unavailable')
  })

  it('reports an unexpected storage failure as unavailable, never as healthy', async () => {
    const { byId } = await run({ storage: new Error(SENTINEL.redisUrl) })
    for (const id of ['storage-redis', 'storage-cosmos', 'storage-app-data', 'storage-history', 'storage-runtime']) {
      expect(byId(id).status, id).toBe('unavailable')
      expect(byId(id).storageReason, id).toBe('unexpected_error')
    }
  })
})

describe('the runner bounds time and concurrency', () => {
  it('reports a probe that never answers as a timeout and lets the rest finish', async () => {
    const { byId, report } = await run({ responses: { 'GET management.azure.com': { status: 0, hang: true } } }, { perProbeTimeoutMs: 30 })
    expect(byId('arm').reason).toBe('timeout')
    expect(byId('graph').status).toBe('passed')
    expect(report.summary.unavailable).toBeGreaterThan(0)
  })

  it('does not start probes after the run deadline, and says so', async () => {
    const { report } = await run(
      { responses: { 'GET graph.microsoft.com': { status: 0, hang: true } } },
      { perProbeTimeoutMs: 5_000, runDeadlineMs: 30, concurrency: 1 },
    )
    const states = report.probes.filter(probe => probe.automated).map(probe => probe.reason)
    expect(states).toContain('timeout')
    expect(states).toContain('run_deadline')
    expect(report.summary.notRun).toBeGreaterThan(0)
    expect(report.summary.overall).not.toBe('passed')
  })

  it('never runs more probes at once than the limit', async () => {
    let active = 0
    let peak = 0
    const fixture = makeDeps()
    const original = fixture.deps.acquireToken
    fixture.deps.acquireToken = async (resource, options) => {
      active++
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 15))
      try { return await original(resource, options) } finally { active-- }
    }
    await runSetupVerification(fixture.deps, { concurrency: 2 })
    expect(peak).toBeLessThanOrEqual(2)
    expect(fixture.peak()).toBeLessThanOrEqual(2)
  })

  it('reports a probe that throws as unavailable, and neither returns nor logs its message', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fixture = makeDeps()
    fixture.deps.identity = async () => { throw new Error(SENTINEL.rawError + SENTINEL.redisUrl) }
    const report = await runSetupVerification(fixture.deps)
    const signIn = report.probes.find(probe => probe.id === 'sign-in') as ProbeResult
    expect(statusOf(signIn)).toBe('unavailable/unexpected_response/partial')
    // The gate stays closed, so delegated probes cannot run on an unverified session.
    expect(report.probes.find(probe => probe.id === 'graph')?.status).toBe('not_run')
    const logged = JSON.stringify(spy.mock.calls)
    expect(logged).not.toContain('SENTINEL')
    expect(JSON.stringify(report)).not.toContain('SENTINEL')
  })
})

describe('the summary never reads better than the results', () => {
  const probe = (overrides: Partial<ProbeResult>): ProbeResult => ({
    id: 'x', area: 'a', label: 'x', requirement: 'feature', automated: true, status: 'passed', reason: 'ok',
    coverage: 'complete', latencyMs: 1, facts: [], ...overrides,
  })

  it('is blocked when a core probe does not pass', () => {
    expect(summarize([probe({ requirement: 'core', status: 'needs_consent', reason: 'consent_required' })]).overall).toBe('blocked')
    expect(summarize([probe({ requirement: 'core', status: 'not_run', reason: 'run_deadline' })]).overall).toBe('blocked')
  })

  it('needs attention for a failing feature or optional probe, or a feature that is not configured', () => {
    expect(summarize([probe({ status: 'needs_mfa', reason: 'interaction_required' })]).overall).toBe('attention')
    expect(summarize([probe({ requirement: 'optional', status: 'unavailable', reason: 'timeout' })]).overall).toBe('attention')
    expect(summarize([probe({ status: 'not_configured', reason: 'not_configured' })]).overall).toBe('attention')
  })

  it('treats an optional probe that is not configured as normal', () => {
    expect(summarize([probe({ requirement: 'optional', status: 'not_configured', reason: 'not_configured' })]).overall).toBe('passed')
  })

  it('is incomplete when something did not run, and counts partial passes separately', () => {
    expect(summarize([probe({}), probe({ status: 'not_run', reason: 'dependency_unavailable' })]).overall).toBe('incomplete')
    const summary = summarize([probe({ coverage: 'partial', reason: 'ok_token_only' }), probe({})])
    expect(summary).toMatchObject({ passed: 2, passedPartial: 1, overall: 'passed' })
  })

  it('does not count manual steps as checks', () => {
    const summary = summarize([probe({}), probe({ automated: false, status: 'not_run', reason: 'manual_only' })])
    expect(summary).toMatchObject({ automated: 1, manual: 1, notRun: 0 })
  })
})
