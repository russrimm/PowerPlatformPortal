import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  state: {} as { data?: unknown; error?: unknown; isLoading?: boolean },
}))

vi.mock('@/lib/authClient', () => ({ forceSignout: vi.fn() }))
vi.mock('@/lib/apiClient', () => ({
  fetcher: vi.fn(),
  useApiData: () => ({
    data: mocks.state.data, error: mocks.state.error, isLoading: Boolean(mocks.state.isLoading),
    isValidating: false, mutate: vi.fn(),
  }),
}))

import { accessStateForCatalogError } from '@/app/power-platform/connectors/catalogFailure'
import ConnectorCatalogClient from '@/app/power-platform/connectors/ConnectorCatalogClient'
import { ConnectorCard, ConnectorIcon } from '@/app/power-platform/connectors/ConnectorCard'
import { GALLERY_PAGE_SIZE } from '@/app/power-platform/connectors/ConnectorGallery'
import {
  CATALOG_CSV_COLUMNS,
  ConnectorTable,
} from '@/app/power-platform/connectors/ConnectorTable'
import { buildDataTableCsv } from '@/lib/table/dataTableCsv'
import type { CatalogConnector, CatalogPayload } from '@/lib/power-platform/connectorCatalog'

const LONG = 'Connects to the service to create, read, update, and delete records, and to run searches across every table the signed-in account can reach, including tables shared with the account by other teams.'

function connector(n: number, overrides: Partial<CatalogConnector> = {}): CatalogConnector {
  return {
    id: `/providers/Microsoft.PowerApps/apis/shared_demo${n}`,
    name: `shared_demo${n}`,
    displayName: `Demo Connector ${n}`,
    iconUri: `https://icons.example.test/demo${n}/icon.png`,
    publisher: n % 3 === 0 ? 'Contoso Labs' : 'Microsoft',
    tier: n % 4 === 0 ? 'Premium' : 'Standard',
    capabilities: [],
    description: n % 5 === 0 ? LONG : `Short description ${n}.`,
    ...overrides,
  }
}

function payload(count: number, overrides: Partial<CatalogPayload> = {}): CatalogPayload {
  const value = Array.from({ length: count }, (_, i) => connector(i + 1))
  return { value, total: count, complete: true, pagesFetched: 4, source: 'admin', ...overrides }
}

const render = () => renderToStaticMarkup(createElement(ConnectorCatalogClient))
const cards = (markup: string) => markup.match(/<article /g)?.length ?? 0

beforeEach(() => { mocks.state = {} })

describe('connector catalog page: loaded catalog', () => {
  it('renders one page of cards from a 2,000-connector catalog instead of all of them', () => {
    mocks.state = { data: payload(2_000) }
    const markup = render()

    expect(cards(markup)).toBe(GALLERY_PAGE_SIZE)
    expect(markup).toContain('2,000 connectors')
    expect(markup).toContain('Showing 1 to 48 of 2,000')
    expect(markup).toContain('Page 1 of 42')
    expect(markup).toContain('Export 2,000 to CSV')
  })

  it('shows icon, name, publisher, tier as text, and the full description on each card', () => {
    mocks.state = { data: payload(8) }
    const markup = render()

    expect(markup).toContain('Demo Connector 4')
    expect(markup).toContain('Contoso Labs')
    // Tier is words, with a star icon for Premium, never color alone.
    expect(markup).toMatch(/portal-standard-status-warning[^>]*>(?:<svg.*?<\/svg>)?Premium</)
    expect(markup).toMatch(/portal-standard-status-info[^>]*>Standard</)
    // The whole description is in the page even when the card clamps it.
    expect(markup).toContain(LONG)
    expect(markup).toContain('shared_demo4')
  })

  it('loads icons lazily, marks them decorative, and falls back to initials without one', () => {
    mocks.state = { data: { ...payload(3), value: [connector(1), connector(2, { iconUri: undefined })] } }
    const markup = render()

    const images = markup.match(/<img [^>]*>/g) ?? []
    expect(images).toHaveLength(1)
    expect(images[0]).toContain('alt=""')
    expect(images[0]).toContain('loading="lazy"')
    expect(images[0]).toContain('decoding="async"')
    expect(images[0]).toContain('referrerPolicy="no-referrer"')
    expect(markup).toContain('data-connector-icon="initials"')
    expect(markup).toContain('>DC<')
  })

  it('gives long descriptions an expandable control and leaves short ones alone', () => {
    const long = renderToStaticMarkup(createElement(ConnectorCard, { connector: connector(5) }))
    expect(long).toContain('aria-expanded="false"')
    expect(long).toContain('Read full description')
    expect(long).toMatch(/aria-controls="([^"]+)-description"/)
    expect(long).toContain('line-clamp-3')

    const short = renderToStaticMarkup(createElement(ConnectorCard, { connector: connector(1) }))
    expect(short).not.toContain('aria-expanded')
  })

  it('says so when a connector has no description, no icon, or no published docs page', () => {
    const card = renderToStaticMarkup(createElement(ConnectorCard, {
      connector: connector(7, { description: undefined, iconUri: undefined, isCustom: true, publisher: 'Unknown publisher', tier: 'Unknown' }),
    }))
    expect(card).toContain('No description reported.')
    expect(card).toContain('Tier not reported')
    expect(card).toContain('Custom')
    expect(card).not.toContain('learn.microsoft.com')
  })

  it('labels every control, announces the count, and starts in the gallery view', () => {
    mocks.state = { data: payload(60) }
    const markup = render()

    for (const label of ['Search connectors', 'Tier', 'Publisher', 'Sort by']) {
      expect(markup, label).toContain(`>${label}</label>`)
    }
    expect(markup).toContain('role="search"')
    expect(markup).toMatch(/<button[^>]*aria-pressed="true"[^>]*>(?:<svg.*?<\/svg>)?Gallery<\/button>/)
    expect(markup).toMatch(/<button[^>]*aria-pressed="false"[^>]*>(?:<svg.*?<\/svg>)?Table<\/button>/)
    expect(markup).toContain('role="status"')
    expect(markup).toContain('60 of 60 connectors shown.')
    expect(markup).toContain('<h2')
    expect(markup).toContain('<h3')
    expect(markup).toContain('aria-label="Connector catalog pages"')
  })

  it('offers a capability filter only when the catalog reported capabilities', () => {
    mocks.state = { data: payload(6) }
    expect(render()).not.toContain('>Capability</label>')
    mocks.state = { data: { ...payload(6), value: [connector(1, { capabilities: ['actions'] }), connector(2)] } }
    expect(render()).toContain('>Capability</label>')
  })
})

describe('connector catalog page: partial, empty and failed states', () => {
  it('names the reason when the catalog stopped early and still shows what loaded', () => {
    mocks.state = { data: payload(30, { complete: false, partialReason: 'page_failed' }) }
    const markup = render()
    expect(markup).toContain('Partial results.')
    expect(markup).toContain('Microsoft stopped answering partway through the catalog, so only the first 30 connectors were retrieved.')
    expect(markup).toContain('Use Refresh to read the catalog again.')
    expect(cards(markup)).toBe(30)

    mocks.state = { data: payload(30) }
    expect(render()).not.toContain('Partial results.')
  })

  it('uses the shared "nothing to show" state for a catalog that loaded with no connectors', () => {
    mocks.state = { data: payload(0) }
    const markup = render()
    expect(markup).toContain('data-access-cause="no_data"')
    expect(cards(markup)).toBe(0)
    expect(markup).not.toContain('role="search"')
  })

  it('shows a loading state with placeholders and no results', () => {
    mocks.state = { isLoading: true }
    const markup = render()
    expect(markup).toContain('Loading the connector catalog.')
    expect(markup).toContain('animate-pulse')
    expect(cards(markup)).toBe(0)
  })

  it('shows the shared access state instead of ad hoc text when the catalog cannot be read', () => {
    mocks.state = { error: Object.assign(new Error('API request failed'), { status: 502, info: JSON.stringify({ code: 'inventory_unavailable', error: 'x' }) }) }
    const markup = render()
    expect(markup).toContain('data-access-cause="service_unavailable"')
    expect(markup).toContain('Try again')
    expect(markup).not.toContain('role="search"')
    expect(markup).not.toMatch(/Catalog error|Failed to load connector catalog/)
  })

  it('keeps the last loaded catalog visible when a refresh fails', () => {
    mocks.state = {
      data: payload(10),
      error: Object.assign(new Error('API request failed'), { status: 502, info: '{}' }),
    }
    const markup = render()
    expect(markup).toContain('data-access-cause="service_unavailable"')
    expect(cards(markup)).toBe(10)
  })
})

describe('connector catalog failures map to the shared access states', () => {
  const failure = (fields: Record<string, unknown>) => accessStateForCatalogError(Object.assign(new Error('API request failed'), fields))

  it('classifies by the server signal, never by a bare status', () => {
    expect(failure({ status: 403, consentRequired: true, requiredScopes: ['https://service.powerapps.com/.default'] }).cause).toBe('consent_required')
    expect(failure({ status: 401, interactionRequired: true }).cause).toBe('interaction_required')
    expect(failure({ status: 403, info: JSON.stringify({ code: 'inventory_forbidden' }) }).cause).toBe('service_denied')
    expect(failure({ status: 502, info: JSON.stringify({ code: 'inventory_unavailable' }) }).cause).toBe('service_unavailable')
    expect(failure({ status: 401 }).cause).toBe('session_expired')
  })

  it('does not call a bare 403 or a network failure a missing role', () => {
    for (const fields of [{ status: 403 }, { status: 0, info: 'socket hang up' }, { status: 500, info: 'not json' }]) {
      const state = failure(fields)
      expect(state.cause).toBe('service_unavailable')
      expect(state.fixer).toBe('you')
    }
  })

  it('tells the reader an expired session is fixed by signing in again, through the shared action', () => {
    expect(failure({ status: 401 }).action.kind).toBe('sign-in')
  })
})

describe('connector catalog table view and export', () => {
  const rows = [connector(1), connector(4), connector(7, { isCustom: true, description: undefined })]

  it('keeps the table with connector, publisher, tier and docs columns', () => {
    const markup = renderToStaticMarkup(createElement(ConnectorTable, {
      rows, totalMatches: 3, page: 1, onPageChange: () => undefined,
      sort: { key: 'relevance', direction: 'asc' }, onSortChange: () => undefined, filtered: false,
    }))
    expect(markup).toContain('<table')
    for (const header of ['Connector', 'Publisher', 'Tier', 'Docs']) expect(markup, header).toContain(header)
    expect(markup).toContain('Premium')
    expect(markup).toContain('https://learn.microsoft.com/en-us/connectors/demo1/')
    expect(markup).toContain('No published page')
  })

  it('exports every matching connector, not only the visible page, and keeps spreadsheet cells inert', () => {
    const matches = Array.from({ length: 150 }, (_, i) => connector(i + 1))
    matches[1] = connector(2, { description: '=HYPERLINK("https://example.test")' })
    const lines = buildDataTableCsv(matches, CATALOG_CSV_COLUMNS).split('\r\n')

    expect(lines).toHaveLength(151)
    expect(lines[0]).toBe('"Connector","Connector name","Publisher","Tier","Release stage","Capabilities","Description","Learn docs"')
    expect(lines[1]).toContain('"Demo Connector 1","shared_demo1","Microsoft","Standard"')
    expect(lines[2]).toContain(`"'=HYPERLINK`)
  })
})

describe('connector icon', () => {
  it('renders the image with a lazy, async, decorative attribute set and a stable box to avoid layout shift', () => {
    const markup = renderToStaticMarkup(createElement(ConnectorIcon, { connector: connector(1) }))
    expect(markup).toContain('width="48"')
    expect(markup).toContain('height="48"')
    expect(markup).toContain('alt=""')
  })
})
