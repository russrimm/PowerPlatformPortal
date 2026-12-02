import { describe, expect, it } from 'vitest'

import {
  DRILLDOWN_LIMITS,
  kqlDrilldownSummary,
  kqlDrilldownTimeline,
  kqlExceptions,
  kqlFailingOperations,
  kqlOverviewHealth,
  kqlSlowOperations,
  type EnvironmentScope,
} from '@/lib/power-platform/environment-telemetry/kql'
import { TIME_RANGE_IDS, type TimeRangeId } from '@/lib/power-platform/environment-telemetry/types'
import {
  environmentKeys,
  isAppInsightsResourceId,
  isEnvironmentId,
  normalizeHost,
  sanitizeMessage,
  truncateLabel,
} from '@/lib/power-platform/environment-telemetry/validation'

const SCOPE: EnvironmentScope = {
  environmentKeys: ['11111111-2222-4333-8444-555555555555'],
  organizationId: '66666666-7777-4888-8999-000000000000',
  instanceHost: 'contoso.crm3.dynamics.com',
}

const builders: Record<string, (range: TimeRangeId, scope: EnvironmentScope) => string> = {
  summary: kqlDrilldownSummary,
  timeline: kqlDrilldownTimeline,
  failing: kqlFailingOperations,
  exceptions: kqlExceptions,
  slow: kqlSlowOperations,
}

describe('environment telemetry KQL catalog', () => {
  it('builds every template from a closed time range preset', () => {
    for (const range of TIME_RANGE_IDS) {
      const ago = { '24h': 'ago(24h)', '7d': 'ago(7d)', '30d': 'ago(30d)' }[range]
      expect(kqlOverviewHealth(range)).toContain(ago)
      for (const build of Object.values(builders)) expect(build(range, SCOPE)).toContain(ago)
    }
    expect(() => kqlOverviewHealth('90d' as TimeRangeId)).toThrow('Unsupported time range')
    expect(() => kqlDrilldownSummary('7d; drop' as TimeRangeId, SCOPE)).toThrow('Unsupported time range')
  })

  it('scopes drilldowns to the validated organization, host, and environment IDs only', () => {
    const summary = kqlDrilldownSummary('7d', SCOPE)
    expect(summary).toContain('"contoso.crm3.dynamics.com"')
    expect(summary).toContain('"66666666-7777-4888-8999-000000000000"')
    expect(summary).toContain('in~ ("11111111-2222-4333-8444-555555555555")')
  })

  it('rejects scopes that could break out of a KQL string', () => {
    const attempts: EnvironmentScope[] = [
      { ...SCOPE, environmentKeys: ['11111111-2222-4333-8444-555555555555", "x'] },
      { ...SCOPE, environmentKeys: [] },
      { ...SCOPE, organizationId: 'not-a-guid") | take 1 //' },
      { ...SCOPE, instanceHost: 'evil.com"; print 1; //' },
    ]
    for (const scope of attempts) {
      for (const build of Object.values(builders)) expect(() => build('7d', scope)).toThrow()
    }
  })

  it('never reads or projects end-user payloads', () => {
    const forbidden = [
      'user.email', 'user.name', 'user.id', 'user_Id', 'user_AuthenticatedId', 'user_AccountId', 'client_IP',
      'tool.call.arguments', 'tool.call.result', 'gen_ai.conversation.id', 'innermostMessage', 'stack', 'details',
    ]
    const queries = [kqlOverviewHealth('7d'), ...Object.values(builders).map((build) => build('7d', SCOPE))]
    for (const query of queries) {
      for (const token of forbidden) expect(query, token).not.toContain(token)
      // `url` is only parsed for its host and must never be projected.
      for (const line of query.split('\n').filter((entry) => entry.startsWith('| project'))) {
        expect(line).not.toMatch(/\burl\b/)
      }
    }
  })

  it('projects only a truncated sample of the exception message and caps every ranked result by one extra row', () => {
    const exceptions = kqlExceptions('7d', SCOPE)
    expect(exceptions).toContain('substring(tostring(take_any(outerMessage)), 0, 200)')
    expect(exceptions).toContain(`take ${DRILLDOWN_LIMITS.exceptions + 1}`)
    expect(kqlFailingOperations('7d', SCOPE)).toContain(`take ${DRILLDOWN_LIMITS.failingOperations + 1}`)
    expect(kqlDrilldownTimeline('7d', SCOPE)).toContain(`take ${DRILLDOWN_LIMITS.timeline + 1}`)
    expect(kqlOverviewHealth('7d')).toContain(`take ${DRILLDOWN_LIMITS.overviewRows + 1}`)
  })

  it('requires a Dataverse organization for exceptions and matches no rows without one', () => {
    const noDataverse = { ...SCOPE, organizationId: null, instanceHost: null }
    expect(() => kqlExceptions('7d', noDataverse)).toThrow('Dataverse organization')
    expect(kqlDrilldownSummary('7d', noDataverse)).toContain('| where false')
  })

  it('matches Web API calls on the .api. host variant', () => {
    expect(kqlOverviewHealth('7d')).toContain("replace_string(tolower(tostring(parse_url(url).Host)), '.api.crm', '.crm')")
  })
})

describe('environment telemetry validation', () => {
  it('accepts only Application Insights component resource IDs', () => {
    const ok = '/subscriptions/11111111-2222-4333-8444-555555555555/resourceGroups/rg-demo/providers/microsoft.insights/components/appi-demo'
    expect(isAppInsightsResourceId(ok)).toBe(true)
    expect(isAppInsightsResourceId(ok.replace('microsoft.insights/components', 'Microsoft.Storage/storageAccounts'))).toBe(false)
    expect(isAppInsightsResourceId(`${ok}/../../x`)).toBe(false)
    expect(isAppInsightsResourceId(`${ok}?api-version=1`)).toBe(false)
    expect(isAppInsightsResourceId('/subscriptions/x/resourceGroups/rg/providers/microsoft.insights/components/a')).toBe(false)
  })

  it('treats the default environment ID as an alias of its GUID', () => {
    const guid = '11111111-1111-4111-8111-111111111111'
    expect(isEnvironmentId(`Default-${guid}`)).toBe(true)
    expect(isEnvironmentId('Default-nope')).toBe(false)
    expect(environmentKeys(`Default-${guid}`)).toEqual([`default-${guid}`, guid])
  })

  it('normalizes instance URLs to plain hosts and rejects anything else', () => {
    expect(normalizeHost('https://Contoso.crm3.dynamics.com/')).toBe('contoso.crm3.dynamics.com')
    expect(normalizeHost('contoso.crm3.dynamics.com:443')).toBeNull()
    expect(normalizeHost('a b.example.com')).toBeNull()
    expect(normalizeHost(undefined)).toBeNull()
  })

  it('masks e-mail addresses and GUIDs in sampled messages and truncates them', () => {
    const message = sanitizeMessage('User jane.doe@contoso.com failed on 11111111-2222-4333-8444-555555555555\n  at   row')
    expect(message).toBe('User [email] failed on [id] at row')
    expect(sanitizeMessage('x'.repeat(500)).length).toBe(160)
    expect(truncateLabel('flow 11111111-2222-4333-8444-555555555555 by a@b.co')).toBe('flow 11111111-2222-4333-8444-555555555555 by [email]')
  })
})
