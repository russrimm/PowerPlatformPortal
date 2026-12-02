import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ forceSignout: vi.fn() }))
vi.mock('@/lib/authClient', () => ({ forceSignout: mocks.forceSignout }))

import AssetsPanel from '@/app/power-platform/purview/AssetsPanel'
import { toFailure } from '@/app/power-platform/purview/failure'
import { formatCell, statusMeta } from '@/app/power-platform/purview/format'
import OverviewPanel from '@/app/power-platform/purview/OverviewPanel'
import PurviewPage from '@/app/power-platform/purview/page'
import { SectionCard } from '@/app/power-platform/purview/SectionTable'
import { getSection } from '@/lib/power-platform/purview/registry'
import type { SectionPayload } from '@/lib/power-platform/purview/types'

const payload = (overrides: Partial<SectionPayload>): SectionPayload => ({
  section: 'datasources', status: 'available', generatedAt: '2026-12-02T10:00:00Z', columns: [], rows: [],
  total: null, truncated: false, note: null, errorCode: null, httpStatus: null, summary: [], ...overrides,
})

beforeEach(() => mocks.forceSignout.mockReset().mockResolvedValue(undefined))

describe('Purview page', () => {
  it('renders the header, the retirement notice, the account picker, and the tabs on first paint', () => {
    const markup = renderToStaticMarkup(createElement(PurviewPage))
    for (const text of [
      'Microsoft Purview', 'November 12, 2027', 'for="purview-account"', 'Tenant endpoint', 'Nothing you enter here is saved',
      'Overview', 'Data Map', 'Assets and lineage', 'Glossary and classifications', 'Unified Catalog', 'Access and governance',
      'Loading',
    ]) expect(markup, text).toContain(text)
    expect(markup).not.toContain('/api/auth/signin')
    expect(markup).not.toContain('/api/auth/signout')
    expect(markup).not.toMatch(/style="[^"]*#[0-9a-f]{3,8}/i)
  })
})

describe('Purview sections on screen', () => {
  const def = getSection('datasources')

  it('names the role, version, maturity, and error code when Purview refuses a section', () => {
    const markup = renderToStaticMarkup(createElement(SectionCard, {
      def,
      state: { loading: false, failure: null, payload: payload({ status: 'no_access', errorCode: 'Unauthorized', httpStatus: 403, note: 'Role needed: Data Source Administrator.' }) },
    }))
    for (const text of ['No access', 'Data Source Administrator', 'Unauthorized', '2023-09-01', 'GA', 'Scanning data plane', 'Selected account']) {
      expect(markup, text).toContain(text)
    }
  })

  it('labels preview APIs and tenant-level sections, and shows rows with an export-ready table', () => {
    const catalog = getSection('dataProducts')
    const markup = renderToStaticMarkup(createElement(SectionCard, {
      def: catalog,
      state: {
        loading: false, failure: null,
        payload: payload({
          section: 'dataProducts',
          columns: [{ key: 'name', label: 'Data product', primary: true }, { key: 'qualityScore', label: 'Data quality score', type: 'number' }],
          rows: [{ id: 'p1', name: 'Revenue', qualityScore: 87.5 }],
          truncated: true, summary: [{ label: 'Data products', value: '1' }],
        }),
      },
    }))
    for (const text of ['Preview', 'Tenant endpoint', '2026-03-20-preview', 'Revenue', '87.5', 'Data products:', 'Export']) {
      expect(markup, text).toContain(text)
    }
  })

  it('shows every status in the overview without turning a gap into zero', () => {
    const states = {
      collections: { loading: false, failure: null, payload: payload({ section: 'collections', status: 'available', rows: [{ id: 'a' }] }) },
      datasources: { loading: false, failure: null, payload: payload({ status: 'no_access', note: 'Role needed: Data Source Administrator.' }) },
      domains: { loading: false, failure: null, payload: payload({ section: 'domains', status: 'not_provisioned', note: 'Purview reports no governance domains service.' }) },
      health: { loading: false, failure: null, payload: payload({ section: 'health', status: 'unavailable', note: 'could not be loaded' }) },
      workflows: { loading: false, failure: null, payload: payload({ section: 'workflows', status: 'empty' }) },
    }
    const markup = renderToStaticMarkup(createElement(OverviewPanel, {
      sections: states, accounts: null, selectedAccount: 'tenant', onOpenTab: () => undefined,
    }))
    for (const text of ['Available', 'No access', 'Not provisioned', 'Unavailable', 'Available, none found', 'Loading', 'Preview', 'GA', 'Purview role needed', 'Purview accounts']) {
      expect(markup, text).toContain(text)
    }
    expect(statusMeta('no_access').rank).toBeLessThan(statusMeta('available').rank)
    expect(markup).toContain('Open Data sources in Data Map')
  })

  it('offers Dataverse, Power BI, and Fabric asset filters taken from the facets, and a search form', () => {
    const markup = renderToStaticMarkup(createElement(AssetsPanel, {
      account: 'tenant',
      state: {
        loading: false, failure: null,
        payload: payload({
          section: 'assets',
          columns: [{ key: 'facet', label: 'Grouped by' }, { key: 'value', label: 'Value', primary: true }, { key: 'count', label: 'Assets', type: 'number' }],
          rows: [
            { id: 'assetType:Dataverse', facet: 'Asset type', value: 'Dataverse', count: 12, powerPlatform: 'Yes' },
            { id: 'assetType:Azure SQL', facet: 'Asset type', value: 'Azure SQL', count: 3, powerPlatform: null },
          ],
        }),
      },
    }))
    expect(markup).toContain('Dataverse, Power BI, and Fabric assets')
    expect(markup).toContain('Dataverse (12)')
    expect(markup).not.toContain('Azure SQL (3)')
    expect(markup).toContain('for="purview-keywords"')
    expect(markup).toContain('Find assets with asset type Dataverse')
    expect(markup).toContain('select its name to see its lineage')
  })

  it('formats cells for display and export without hiding a missing value', () => {
    expect(formatCell(null)).toBe('—')
    expect(formatCell(true)).toBe('Yes')
    expect(formatCell(['a', 'b'])).toBe('a, b')
    expect(formatCell(1234.5, 'number')).toBe('1,234.5')
    expect(formatCell(37.5, 'percent')).toBe('37.5%')
    expect(formatCell('not a date', 'date')).toBe('—')
  })
})

describe('failure handling', () => {
  it('shows consent and MFA failures as such and never starts a sign-in', () => {
    const consent = toFailure(401, { error: 'reauth_required', consentRequired: true, details: 'Grant the Azure Purview permission.' }, 'Microsoft Purview')
    expect(consent).toEqual({ kind: 'consent', message: 'Grant the Azure Purview permission.' })
    expect(toFailure(401, { error: 'reauth_required', interactionRequired: true }, 'Microsoft Purview').kind).toBe('interaction')
    expect(mocks.forceSignout).not.toHaveBeenCalled()
  })

  it('recovers the portal session only for a genuine expiry', () => {
    expect(toFailure(401, { error: 'Unauthorized' }, 'Microsoft Purview').kind).toBe('session')
    expect(mocks.forceSignout).toHaveBeenCalledTimes(1)
  })

  it('keeps ordinary failures as plain messages', () => {
    expect(toFailure(502, { error: 'Purview did not answer.' }, 'Microsoft Purview')).toEqual({ kind: 'failed', message: 'Purview did not answer.' })
  })
})
