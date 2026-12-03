import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ forceSignout: vi.fn() }))
vi.mock('@/lib/authClient', () => ({ forceSignout: mocks.forceSignout }))

import EnvironmentTelemetryPage from '@/app/power-platform/environment-telemetry/page'
import { toFailure } from '@/app/power-platform/environment-telemetry/failure'
import { statusMeta } from '@/app/power-platform/environment-telemetry/format'
import OverviewTable from '@/app/power-platform/environment-telemetry/OverviewTable'
import TelemetryDrilldown from '@/app/power-platform/environment-telemetry/TelemetryDrilldown'
import type { EnvironmentTelemetryRow } from '@/lib/power-platform/environment-telemetry/types'

const RESOURCE = '/subscriptions/11111111-2222-4333-8444-555555555555/resourceGroups/rg-demo/providers/microsoft.insights/components/appi-prod'
const row = (overrides: Partial<EnvironmentTelemetryRow>): EnvironmentTelemetryRow => ({
  environmentId: 'aaaaaaaa-0000-4000-8000-000000000001', displayName: 'Production', sku: 'Production', isManaged: true,
  status: 'healthy', reason: null, destinations: [{ resourceId: RESOURCE, name: 'appi-prod', origin: 'dataExport' }],
  exports: [{ provider: 'dataverse', label: 'Dataverse', scenarios: [{ name: 'Inbound API Requests', state: 'Connected', lastRunOn: null }] }],
  providers: ['dataverse'], operations: 1000, failed: 10, errorRatePct: 1, p95Ms: 240, lastSeen: '2026-12-02T10:00:00Z', ...overrides,
})
const empty = { destinations: [], exports: [], providers: [], operations: null, failed: null, errorRatePct: null, p95Ms: null, lastSeen: null }

beforeEach(() => mocks.forceSignout.mockReset().mockResolvedValue(undefined))

describe('environment telemetry page', () => {
  it('renders the header, the time-range control, and an accessible loading state on first paint', () => {
    const markup = renderToStaticMarkup(createElement(EnvironmentTelemetryPage))
    expect(markup).toContain('Environment telemetry')
    expect(markup).toContain('for="et-range"')
    expect(markup).toContain('Last 7 days')
    expect(markup).toContain('Loading environment telemetry')
    expect(markup).toContain('Signals depend on what each environment exports')
    // Theme comes from portal variables; no hard-coded colors.
    expect(markup).not.toMatch(/style="[^"]*#[0-9a-f]{3,8}/i)
  })

  it('shows every state in the overview without turning a missing value into zero or healthy', () => {
    const rows = [
      row({}),
      row({ environmentId: 'aaaaaaaa-0000-4000-8000-000000000002', displayName: 'Busy', status: 'degraded', errorRatePct: 12.5, failed: 125, reason: '12.5% of 1,000 operations failed.' }),
      row({ environmentId: 'aaaaaaaa-0000-4000-8000-000000000003', displayName: 'Quiet', status: 'no_data', reason: 'No telemetry from this environment in the last 7 days.', ...empty, destinations: [{ resourceId: RESOURCE, name: 'appi-prod', origin: 'observed' }] }),
      row({ environmentId: 'aaaaaaaa-0000-4000-8000-000000000004', displayName: 'Sandbox', status: 'not_configured', reason: 'No Data export package sends this environment to Application Insights.', ...empty }),
      row({ environmentId: 'aaaaaaaa-0000-4000-8000-000000000005', displayName: 'Locked', status: 'no_access', reason: 'Exports to appi-locked, which you cannot read.', ...empty }),
    ]
    const markup = renderToStaticMarkup(createElement(OverviewTable, { rows, basis: 'dataExport', selectedId: null, onSelect: () => undefined }))
    for (const text of ['Production', 'Healthy', 'Degraded', 'No telemetry', 'Not configured', 'No access', '12.5%', 'Data export', 'Observed']) {
      expect(markup, text).toContain(text)
    }
    expect(markup).toContain('Show telemetry details for Busy')
    expect(markup).toContain('—')

    const observed = renderToStaticMarkup(createElement(OverviewTable, { rows: [rows[3]], basis: 'observed', selectedId: null, onSelect: () => undefined }))
    expect(observed).toContain('Not detected')
    expect(observed).not.toContain('Not configured')
  })

  it('names the destination and where it came from in the drilldown, and explains a missing one', () => {
    const withDestination = renderToStaticMarkup(createElement(TelemetryDrilldown, { row: row({}), range: '7d' }))
    expect(withDestination).toContain('appi-prod')
    expect(withDestination).toContain('Data export')
    expect(withDestination).toContain('Choose a different resource')
    // Per-agent discovery is offered even before it runs, labeled as an undocumented source, and never needs a destination.
    expect(withDestination).toContain('Find agent connections')
    expect(withDestination).toContain('Undocumented API')
    expect(withDestination).not.toContain('InstrumentationKey')

    const none = renderToStaticMarkup(createElement(TelemetryDrilldown, {
      range: '7d', row: row({ status: 'not_configured', reason: 'No Data export package sends this environment to Application Insights.', ...empty }),
    }))
    expect(none).toContain('No Application Insights destination was found')
    expect(none).toContain('Choose a resource above to query it')
    expect(none).toContain('Find agent connections')
    expect(none).not.toContain('Querying Application Insights')
  })

  it('labels observed discovery as "Not detected" rather than claiming the environment is not configured', () => {
    expect(statusMeta('not_configured', 'observed').label).toBe('Not detected')
    expect(statusMeta('not_configured', 'dataExport').label).toBe('Not configured')
  })
})

describe('failure handling', () => {
  it('shows consent and MFA failures as such and never starts a sign-in', () => {
    const consent = toFailure(401, { error: 'reauth_required', consentRequired: true, details: 'Grant Data.Read.' }, 'environment telemetry')
    expect(consent).toEqual({ kind: 'consent', message: 'Grant Data.Read.' })
    const interaction = toFailure(401, { error: 'reauth_required', interactionRequired: true }, 'environment telemetry')
    expect(interaction.kind).toBe('interaction')
    expect(mocks.forceSignout).not.toHaveBeenCalled()
  })

  it('recovers the portal session only for a genuine expiry', () => {
    expect(toFailure(401, { error: 'Unauthorized' }, 'environment telemetry').kind).toBe('session')
    expect(mocks.forceSignout).toHaveBeenCalledTimes(1)
  })

  it('reports insufficient Application Insights access and ordinary failures separately', () => {
    expect(toFailure(403, { permissionError: true, error: 'x'.repeat(400) }, 'environment telemetry').kind).toBe('access')
    expect(toFailure(502, { error: 'The destination could not be queried right now.' }, 'environment telemetry'))
      .toEqual({ kind: 'failed', message: 'The destination could not be queried right now.' })
  })
})
