import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SetupVerificationView } from '@/app/multi-tenant/admin/setup-verification/SetupVerificationClient'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { getSetupVerificationCatalog } from '@/lib/setupVerification/catalog'
import { describeRunFailure } from '@/lib/setupVerification/failure'
import { runSetupVerification } from '@/lib/setupVerification/runner'
import { buildPlainTextSummary } from '@/lib/setupVerification/summary'
import type { SetupVerificationReport } from '@/lib/setupVerification/types'
import {
  SENTINEL, backend, makeDeps, storageReport, tokenFor,
} from '../support/setupVerificationFixtures'

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/** Scenarios that feed hostile text, identifiers and secrets into every place a probe reads from. */
const scenarios: Array<[string, Parameters<typeof makeDeps>[0]]> = [
  ['healthy', {}],
  ['consent gap with raw Entra text', {
    tokens: {
      flowService: new DelegatedAuthRequiredError('consent_required', SENTINEL.rawError, ['https://sentinel.example/.default'], SENTINEL.rawError),
      dataverse: new Error(SENTINEL.rawError),
      arm: new Error(`AADSTS50076 ${SENTINEL.rawError}`),
    },
  }],
  ['upstream failures carrying hostnames', {
    responses: {
      'GET api.bap.microsoft.com': { status: 0, error: new TypeError(`connect ECONNREFUSED ${SENTINEL.dataverseHost} ${SENTINEL.upn}`) },
      'POST api.powerplatform.com': { status: 403 },
      'GET graph.microsoft.com': { status: 500 },
    },
  }],
  ['token for another organization', { tokens: { graph: tokenFor('graph', {}, SENTINEL.secondaryTenant) } }],
  ['secondary tenant selected', { identity: { selectedTenantId: SENTINEL.secondaryTenant } }],
  ['storage failing with connection detail', {
    storage: storageReport({ redis: backend('redis', 'unreachable', 'connect_failed'), cosmos: backend('cosmos', 'unauthorized', 'forbidden') }),
  }],
  ['storage health throwing a connection string', { storage: new Error(SENTINEL.redisUrl) }],
  ['no configuration', { env: {} }],
]

const SECRET_VALUES = [
  SENTINEL.tenant, SENTINEL.secondaryTenant, SENTINEL.upn, SENTINEL.oid, SENTINEL.dataverseHost, SENTINEL.environmentId,
  SENTINEL.secret, SENTINEL.rawError, SENTINEL.redisUrl, 'SENTINEL', 'sentinel', 'eyJ', 'Bearer', 'dynamics.com',
  'redis.cache.windows.net', 'trace-id', 'correlation-id',
]

afterEach(() => vi.restoreAllMocks())

describe('a report, its summary and the page leak nothing', () => {
  it.each(scenarios)('holds no token, identifier, user, host or setting value: %s', async (_name, options) => {
    const logs: unknown[] = []
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { logs.push(args) })
    }
    const { deps } = makeDeps(options)
    const report: SetupVerificationReport = await runSetupVerification(deps)
    const json = JSON.stringify(report)
    const text = buildPlainTextSummary(report)
    const html = renderToStaticMarkup(createElement(SetupVerificationView, { report, running: false, failure: null, onRun: () => undefined }))
    const logged = JSON.stringify(logs)

    for (const [label, output] of [['json', json], ['text', text], ['html', html], ['log', logged]] as const) {
      for (const secret of SECRET_VALUES) expect(output, `${label} must not contain ${secret}`).not.toContain(secret)
      expect(output, `${label} must not contain a GUID`).not.toMatch(GUID)
    }
    for (const [label, output] of [['json', json], ['text', text]] as const) {
      expect(output, `${label} must not contain a URL`).not.toMatch(/https?:\/\//)
      expect(output, `${label} must not contain an e-mail address or UPN`).not.toMatch(/\S+@\S+/)
    }
  })

  it('carries only closed vocabulary: every status, reason, coverage and fact value comes from a fixed list', async () => {
    const { PROBE_REASONS, PROBE_STATUSES, FACT_VALUES } = await import('@/lib/setupVerification/types')
    for (const [, options] of scenarios) {
      const report = await runSetupVerification(makeDeps(options).deps)
      for (const probe of report.probes) {
        expect(PROBE_STATUSES).toContain(probe.status)
        expect(PROBE_REASONS).toContain(probe.reason)
        expect(['complete', 'partial']).toContain(probe.coverage)
        for (const fact of probe.facts) expect(FACT_VALUES).toContain(fact.value)
        expect(Object.keys(probe).sort()).toEqual(
          ['area', 'automated', 'coverage', 'facts', 'id', 'label', 'latencyMs', 'reason', 'requirement', 'status', ...(probe.storageReason ? ['storageReason'] : [])].sort(),
        )
      }
      expect(Object.keys(report).sort()).toEqual(['durationMs', 'finishedAt', 'limits', 'probes', 'startedAt', 'summary', 'version'])
    }
  })

  it('writes nothing about a run to the log except counts, and never a failed probe\'s message', async () => {
    const logs: string[] = []
    for (const method of ['log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { logs.push(args.join(' ')) })
    }
    const fixture = makeDeps()
    fixture.deps.storageHealth = async () => { throw new Error(SENTINEL.redisUrl) }
    fixture.deps.identity = async () => { throw new Error(SENTINEL.rawError) }
    await runSetupVerification(fixture.deps)
    expect(logs.join('\n')).not.toContain('SENTINEL')
    expect(logs.join('\n')).not.toContain('AADSTS')
  })

  it('keeps the fixed catalog free of identifiers and values too', () => {
    const catalog = JSON.stringify(getSetupVerificationCatalog())
    expect(catalog).not.toMatch(GUID)
    expect(catalog).not.toMatch(/https?:\/\//)
    for (const secret of SECRET_VALUES) expect(catalog).not.toContain(secret)
  })

  it('shows only fixed wording for a failed request, never the server\'s own text', () => {
    for (const [status, body] of [
      [500, { error: SENTINEL.rawError, message: SENTINEL.redisUrl, details: SENTINEL.upn }],
      [403, { error: SENTINEL.rawError, code: 'tenant_not_authorized', details: SENTINEL.tenant }],
      [403, { error: SENTINEL.rawError, reason: 'origin-mismatch' }],
      [429, { error: SENTINEL.rawError, code: 'too_soon' }],
      [401, { error: SENTINEL.rawError }],
    ] as const) {
      const failure = describeRunFailure(status, body, 12)
      const shown = JSON.stringify(failure)
      for (const secret of SECRET_VALUES) expect(shown, `${status} ${secret}`).not.toContain(secret)
    }
  })
})
