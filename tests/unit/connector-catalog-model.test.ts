import { describe, expect, it } from 'vitest'

import {
  DEFAULT_QUERY,
  buildCatalogIndex,
  capabilityFacets,
  connectorInitials,
  connectorLearnUrl,
  isQueryFiltered,
  publisherFacets,
  queryCatalog,
  safeIconUri,
  shapeAndDedupe,
  shapeConnector,
  tierCounts,
  tierKind,
  tierLabel,
  type CatalogConnector,
  type CatalogQuery,
} from '@/lib/power-platform/connectorCatalog'

function connector(overrides: Partial<CatalogConnector> & { name: string }): CatalogConnector {
  return {
    id: `/providers/Microsoft.PowerApps/apis/${overrides.name}`,
    displayName: overrides.name,
    publisher: 'Microsoft',
    tier: 'Standard',
    capabilities: [],
    ...overrides,
  }
}

const CATALOG: CatalogConnector[] = [
  connector({ name: 'shared_mail', displayName: 'Contoso Mail', publisher: 'Contoso Labs', tier: 'Standard', description: 'Send and read messages.' }),
  connector({ name: 'shared_sqlserver', displayName: 'SQL Server', publisher: 'Microsoft', tier: 'Premium', description: 'Connect to a database.', capabilities: ['actions', 'triggers'] }),
  connector({ name: 'shared_files', displayName: 'File Share', publisher: 'Microsoft', tier: 'Standard', description: 'Works with SQL exports and folders.', capabilities: ['actions'] }),
  connector({ name: 'shared_crm', displayName: 'Customer Records', publisher: 'Fabrikam', tier: 'Premium', description: 'Manage customer data.' }),
  connector({ name: 'shared_odd', displayName: 'Odd Tier Connector', publisher: 'Fabrikam', tier: 'Enterprise', description: undefined }),
]
const index = buildCatalogIndex(CATALOG)
const names = (query: Partial<CatalogQuery>) =>
  queryCatalog(index, { ...DEFAULT_QUERY, ...query }).map(entry => entry.name)

describe('connector catalog model: shaping', () => {
  it('keeps unknown publisher and tier unknown instead of guessing Microsoft or Standard', () => {
    const shaped = shapeConnector({ name: 'shared_demo', properties: { displayName: 'Demo' } })!
    expect(shaped.publisher).toBe('Unknown publisher')
    expect(shaped.tier).toBe('Unknown')
    expect(tierLabel(shaped.tier)).toBe('Tier not reported')
    expect(shaped.id).toBe('shared_demo')
  })

  it('accepts only https icon URLs and falls back to iconUrl', () => {
    expect(safeIconUri('https://icons.example.test/a.png')).toBe('https://icons.example.test/a.png')
    for (const bad of ['javascript:alert(1)', 'data:image/png;base64,AAAA', 'http://icons.example.test/a.png', '//icons.example.test/a.png', 'https://user:pw@icons.example.test/a.png', '', undefined, 4]) {
      expect(safeIconUri(bad), String(bad)).toBeUndefined()
    }
    const shaped = shapeConnector({ name: 'shared_demo', properties: { iconUri: 'data:image/png;base64,AAAA', iconUrl: 'https://icons.example.test/b.png' } })!
    expect(shaped.iconUri).toBe('https://icons.example.test/b.png')
  })

  it('drops records with neither id nor name and de-duplicates by resource id ignoring case', () => {
    const { connectors, duplicates } = shapeAndDedupe([
      { id: '/providers/Microsoft.PowerApps/apis/shared_a', name: 'shared_a' },
      { id: '/PROVIDERS/Microsoft.PowerApps/apis/SHARED_A', name: 'SHARED_A' },
      { properties: { displayName: 'No identity' } },
      { name: 'shared_b', properties: { capabilities: ['actions', 4, ''] } },
    ])
    expect(connectors.map(item => item.name)).toEqual(['shared_a', 'shared_b'])
    expect(connectors[1]!.capabilities).toEqual(['actions'])
    expect(duplicates).toBe(1)
  })

  it('links to Microsoft Learn only for connectors that have a published page', () => {
    expect(connectorLearnUrl({ name: 'shared_office365' })).toBe('https://learn.microsoft.com/en-us/connectors/office365/')
    expect(connectorLearnUrl({ name: 'shared_customapi2.5f0629412a7d1fe83e.5f6f049093c9b7a698' })).toBeNull()
    expect(connectorLearnUrl({ name: 'shared_office365', isCustom: true })).toBeNull()
  })

  it('shows tier text for every tier, including values the portal does not know yet', () => {
    expect([tierLabel('premium'), tierLabel('STANDARD'), tierLabel('Enterprise')]).toEqual(['Premium', 'Standard', 'Enterprise'])
    expect(tierKind('Enterprise')).toBe('other')
    expect(tierCounts(CATALOG)).toEqual({ standard: 2, premium: 2, other: 1 })
  })

  it('builds initials for the icon fallback from the display name', () => {
    expect(connectorInitials('Office 365 Outlook')).toBe('O3')
    expect(connectorInitials('Dataverse')).toBe('DA')
    expect(connectorInitials('  (Preview) -- ')).toBe('PR')
    expect(connectorInitials('***')).toBe('?')
  })
})

describe('connector catalog model: search, filter, sort', () => {
  it('returns everything A to Z when nothing is entered', () => {
    expect(names({})).toEqual(['shared_mail', 'shared_crm', 'shared_files', 'shared_odd', 'shared_sqlserver'])
    expect(isQueryFiltered(DEFAULT_QUERY)).toBe(false)
  })

  it('searches name, publisher, description and the short connector name, requiring every word', () => {
    expect(names({ search: 'contoso' }).sort()).toEqual(['shared_mail'])
    expect(names({ search: 'fabrikam' }).sort()).toEqual(['shared_crm', 'shared_odd'])
    expect(names({ search: 'database' })).toEqual(['shared_sqlserver'])
    expect(names({ search: 'shared_files' })).toEqual(['shared_files'])
    expect(names({ search: 'sql exports' })).toEqual(['shared_files'])
    expect(names({ search: 'sql zebra' })).toEqual([])
    expect(names({ search: '   ' })).toHaveLength(5)
  })

  it('ranks a name match above a description mention when sorted by best match', () => {
    expect(names({ search: 'sql' })).toEqual(['shared_sqlserver', 'shared_files'])
  })

  it('filters by tier, publisher and capability, and combines filters', () => {
    expect(names({ tier: 'premium' })).toEqual(['shared_crm', 'shared_sqlserver'])
    expect(names({ tier: 'standard' })).toEqual(['shared_mail', 'shared_files'])
    expect(names({ publisher: 'Fabrikam' })).toEqual(['shared_crm', 'shared_odd'])
    expect(names({ capability: 'actions' })).toEqual(['shared_files', 'shared_sqlserver'])
    expect(names({ tier: 'premium', publisher: 'Microsoft', capability: 'triggers' })).toEqual(['shared_sqlserver'])
    expect(names({ tier: 'premium', publisher: 'Contoso Labs' })).toEqual([])
  })

  it('sorts by name, publisher and tier in both directions with a stable name tie-break', () => {
    const sorted = (key: 'displayName' | 'publisher' | 'tier', direction: 'asc' | 'desc') =>
      names({ sort: { key, direction } })
    expect(sorted('displayName', 'desc')).toEqual(['shared_sqlserver', 'shared_odd', 'shared_files', 'shared_crm', 'shared_mail'])
    expect(sorted('publisher', 'asc')).toEqual(['shared_mail', 'shared_crm', 'shared_odd', 'shared_files', 'shared_sqlserver'])
    expect(sorted('tier', 'asc')).toEqual(['shared_crm', 'shared_sqlserver', 'shared_mail', 'shared_files', 'shared_odd'])
    expect(sorted('tier', 'desc')).toEqual(['shared_mail', 'shared_files', 'shared_crm', 'shared_sqlserver', 'shared_odd'])
  })

  it('does not change the loaded list when a query is applied', () => {
    const before = CATALOG.map(item => item.name)
    names({ search: 'sql', sort: { key: 'publisher', direction: 'desc' } })
    expect(CATALOG.map(item => item.name)).toEqual(before)
  })
})

describe('connector catalog model: facets', () => {
  it('lists publishers by connector count, then name', () => {
    expect(publisherFacets(CATALOG)).toEqual([
      { value: 'Fabrikam', count: 2 },
      { value: 'Microsoft', count: 2 },
      { value: 'Contoso Labs', count: 1 },
    ])
  })

  it('offers capability values only when the catalog reported some', () => {
    expect(capabilityFacets(CATALOG)).toEqual([{ value: 'actions', count: 2 }, { value: 'triggers', count: 1 }])
    expect(capabilityFacets([CATALOG[0]!, CATALOG[3]!])).toEqual([])
  })
})
