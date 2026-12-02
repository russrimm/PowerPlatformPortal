import { describe, expect, it } from 'vitest'

import { layoutLineage } from '@/lib/power-platform/purview/lineageLayout'
import {
  assetFacetRows,
  collectionRows,
  dataProductRows,
  dataSourceRows,
  domainRows,
  parseDataSources,
  parseDomains,
  parseLineage,
  okrRows,
  policyRows,
  scanRows,
  scanningRows,
  searchResultRows,
  typedefRows,
  when,
  workflowRows,
} from '@/lib/power-platform/purview/parsers'

const G1 = '11111111-1111-4111-8111-111111111111'
const G2 = '22222222-2222-4222-8222-222222222222'
const G3 = '33333333-3333-4333-8333-333333333333'
const G4 = '44444444-4444-4444-8444-444444444444'

describe('collections', () => {
  it('builds each collection path from its parent chain and survives a cycle', () => {
    const rows = collectionRows([
      { name: 'root', friendlyName: 'Contoso', collectionProvisioningState: 'Succeeded' },
      { name: 'fin', friendlyName: 'Finance', parentCollection: { referenceName: 'root' }, description: '<b>Money</b>' },
      { name: 'ap', parentCollection: { referenceName: 'fin' } },
      { name: 'loopa', parentCollection: { referenceName: 'loopb' } },
      { name: 'loopb', parentCollection: { referenceName: 'loopa' } },
      { friendlyName: 'no name' },
    ])
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]))
    expect(byId.root.path).toBe('Contoso')
    expect(byId.fin.path).toBe('Contoso / Finance')
    expect(byId.fin.description).toBe('Money')
    expect(byId.ap.path).toBe('Contoso / Finance / ap')
    expect(String(byId.loopa.path).split(' / ').length).toBeLessThanOrEqual(2)
    expect(rows).toHaveLength(5)
  })
})

describe('data sources and scans', () => {
  it('flags the Dataverse, Power BI, and Fabric source kinds and nothing else', () => {
    const sources = parseDataSources({
      value: [
        { name: 'dv', kind: 'Dataverse', properties: { collection: { referenceName: 'root' } } },
        { name: 'pbi', kind: 'PowerBI' },
        { name: 'legacy', kind: 'Trident' },
        { name: 'sql', kind: 'AzureSqlDatabase', creationType: 'Manual' },
        { kind: 'Fabric' },
      ],
    })
    const flagged = Object.fromEntries(dataSourceRows(sources).map((row) => [row.id, row.powerPlatform]))
    expect(flagged).toEqual({ dv: 'Dataverse', pbi: 'Power BI', legacy: 'Fabric', sql: null })
  })

  it('shows the last run of each scan and says so when a scan never ran', () => {
    const rows = scanRows('src', {
      value: [
        { name: 'weekly', properties: { scanRulesetName: 'AzureSqlDatabase' }, lastRunResult: { status: 'Failed', runType: 'Manual', scanLevelType: 'Full', startTime: '2026-11-01T10:00:00Z', endTime: '2026-11-01T10:05:00Z', error: { code: 'Auth_Fail', message: 'secret' } } },
        { name: 'new' },
      ],
    })
    expect(rows[0]).toMatchObject({ scan: 'weekly', status: 'Failed', error: 'Auth_Fail', ruleset: 'AzureSqlDatabase', startedAt: '2026-11-01T10:00:00.000Z' })
    expect(JSON.stringify(rows)).not.toContain('secret')
    expect(rows[1]).toMatchObject({ scan: 'new', status: 'Never run' })
  })

  it('lists names and kinds of scan configuration, never credential or key vault properties', () => {
    const credentials = scanningRows('credential', { value: [{ name: 'sp-cred', properties: { type: 'ServicePrincipal', typeProperties: { servicePrincipalKey: { secretName: 'topsecret' } } } }] })
    expect(credentials.rows[0]).toMatchObject({ type: 'Credential', name: 'sp-cred', detail: 'ServicePrincipal' })
    expect(JSON.stringify(credentials.rows)).not.toContain('topsecret')

    const rules = scanningRows('classificationRule', { value: [{ name: 'MICROSOFT.X', kind: 'System' }, { name: 'My.Rule', kind: 'Custom' }] })
    expect(rules.systemCount).toBe(1)
    expect(rules.rows.map((row) => row.name)).toEqual(['My.Rule'])
  })
})

describe('Data Map', () => {
  it('turns facets into rows and flags the Power Platform families', () => {
    const rows = assetFacetRows({
      '@search.facets': {
        assetType: [{ count: 12, value: 'Dataverse' }, { count: 3, value: 'Azure SQL' }],
        entityType: [{ count: 5, value: 'powerbi_dataset' }],
        classification: [{ count: 2, value: 'MICROSOFT.PERSONAL.EMAIL' }, { count: 'x', value: 'bad' }],
      },
    })
    expect(rows.map((row) => [row.id, row.count, row.powerPlatform])).toEqual([
      ['assetType:Dataverse', 12, 'Yes'], ['assetType:Azure SQL', 3, null],
      ['entityType:powerbi_dataset', 5, 'Yes'], ['classification:MICROSOFT.PERSONAL.EMAIL', 2, null],
    ])
  })

  it('summarizes type definitions without listing the built-in classifications', () => {
    const parsed = typedefRows([
      { guid: G1, name: 'MICROSOFT.PERSONAL.EMAIL', category: 'CLASSIFICATION' },
      { guid: G2, name: 'Contoso.Custom', category: 'CLASSIFICATION' },
      { guid: G3, name: 'dataverse_table', category: 'ENTITY' },
      { guid: G4, name: 'azure_sql_table', category: 'ENTITY' },
    ])
    expect(parsed).toMatchObject({ total: 4, custom: 1, powerPlatform: 1 })
    expect(parsed.rows.map((row) => `${row.group}:${row.name}`)).toEqual([
      'Definitions by category:CLASSIFICATION', 'Definitions by category:ENTITY',
      'Custom classification:Contoso.Custom',
      'Dataverse, Power BI, and Fabric entity type:dataverse_table',
    ])
  })

  it('keeps search results that have a valid id and drops the rest', () => {
    const rows = searchResultRows({
      value: [
        { id: G1, name: 'Orders', entityType: 'dataverse_table', assetType: ['Dataverse'], qualifiedName: 'q', classification: ['A'], term: [{ name: 'Revenue' }], owner: 'x', updateTime: 1790000000000, description: '<i>d</i>' },
        { id: 'not-a-guid', name: 'bad' },
        { name: 'missing id' },
      ],
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ guid: G1, name: 'Orders', powerPlatformRelated: true, terms: ['Revenue'], classifications: ['A'], description: 'd' })
    expect(rows[0].updated).toBe(new Date(1790000000000).toISOString())
  })

  it('parses lineage, ignores relations to unknown nodes, and caps the graph', () => {
    const parsed = parseLineage({
      baseEntityGuid: G2,
      guidEntityMap: {
        [G1]: { typeName: 'azure_sql_table', attributes: { name: 'src', qualifiedName: 'q1' } },
        [G2]: { typeName: 'adf_copy_activity', displayText: 'Copy', classificationNames: ['A'] },
        [G3]: { typeName: 'azure_sql_table', attributes: { name: 'dst' } },
        'not-a-guid': { typeName: 'x' },
      },
      relations: [{ fromEntityId: G1, toEntityId: G2 }, { fromEntityId: G2, toEntityId: G3 }, { fromEntityId: G2, toEntityId: G4 }],
    }, G2)
    expect(parsed.nodes.map((node) => [node.name, node.isBase])).toEqual([['src', false], ['Copy', true], ['dst', false]])
    expect(parsed.edges).toEqual([{ from: G1, to: G2 }, { from: G2, to: G3 }])

    const many = Object.fromEntries(Array.from({ length: 250 }, (_, index) => [`00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, { typeName: 't' }]))
    const big = parseLineage({ guidEntityMap: many }, G1)
    expect(big.nodes).toHaveLength(200)
    expect(big.truncated).toBe(true)
  })

  it('places lineage nodes upstream and downstream of the chosen asset', () => {
    const node = (guid: string, name: string) => ({ guid, name, typeName: null, qualifiedName: null, status: null, classifications: [], isBase: false })
    const layers = layoutLineage(
      [node(G1, 'src'), node(G2, 'proc'), node(G3, 'dst'), node(G4, 'orphan')],
      [{ from: G1, to: G2 }, { from: G2, to: G3 }],
      G2,
    )
    expect(layers.map((layer) => [layer.distance, layer.nodes.map((n) => n.name)])).toEqual([
      [-1, ['src']], [0, ['proc']], [1, ['dst']], [null, ['orphan']],
    ])
  })
})

describe('policies, workflows, and timestamps', () => {
  it('counts principals per role per collection and never copies their identifiers', () => {
    const rows = policyRows({
      values: [{
        name: 'policy', properties: {
          collection: { referenceName: 'root' },
          attributeRules: [
            { id: 'purviewmetadatarole_builtin_collection-administrator:root', dnfCondition: [[{ attributeName: 'principal.microsoft.id', attributeValueIncludedIn: ['oid-1', 'oid-2'] }], [{ attributeName: 'principal.microsoft.aad.approles', attributeValueIncludedIn: ['role-1'] }]] },
            { id: 'purviewmetadatarole_builtin_purview-reader:root', dnfCondition: [] },
            { id: 'purviewmetadatarole_builtin_new-role:root', dnfCondition: [] },
            { id: 'permission:root', dnfCondition: [] },
          ],
        },
      }],
    })
    expect(rows.map((row) => [row.role, row.principals, row.entraRoles])).toEqual([
      ['Collection admin', 2, 1], ['Data reader', 0, 0], ['New role', 0, 0],
    ])
    expect(JSON.stringify(rows)).not.toContain('oid-1')
  })

  it('lists workflows with their triggers', () => {
    const rows = workflowRows({ value: [{ id: 'w1', name: 'Approve access', type: 'Custom', isEnabled: false, triggers: [{ type: 'when_x' }], lastUpdateTime: '2026-10-01T00:00:00Z' }] })
    expect(rows[0]).toMatchObject({ name: 'Approve access', enabled: false, triggers: ['when_x'], updatedAt: '2026-10-01T00:00:00.000Z' })
  })

  it('accepts ISO strings and epoch milliseconds and rejects everything else', () => {
    expect(when('2026-01-02T03:04:05Z')).toBe('2026-01-02T03:04:05.000Z')
    expect(when(1790000000000)).toBe(new Date(1790000000000).toISOString())
    for (const value of [12, 'not a date', '', null, undefined, {}]) expect(when(value), String(value)).toBeNull()
  })
})

describe('Unified Catalog', () => {
  it('joins domain names onto data products and computes objective progress', () => {
    const domains = parseDomains([{ id: 'd1', name: 'Finance', status: 'PUBLISHED' }, { id: 'd2', name: 'Sub', parentId: 'd1' }])
    const names = new Map(domains.map((domain) => [domain.id, domain.name]))
    expect(domainRows(domains).find((row) => row.id === 'd2')?.parent).toBe('Finance')

    const products = dataProductRows(
      [{ id: 'p1', name: 'Revenue', domain: 'd1', status: 'PUBLISHED', endorsed: true, dataQualityScore: 87.5, activeSubscriberCount: 4, additionalProperties: { assetCount: 12 }, contacts: { owner: [{ id: 'oid-9' }, { id: 'oid-8' }] } }],
      names,
    )
    expect(products[0]).toMatchObject({ domain: 'Finance', qualityScore: 87.5, subscribers: 4, assets: 12, owners: 2, endorsed: true })
    expect(JSON.stringify(products)).not.toContain('oid-9')

    const okrs = okrRows([{ id: 'o1', definition: 'Raise quality', domain: 'd1', additionalProperties: { overallProgress: 3, overallGoal: 8, keyResultsCount: 2, overallStatus: 'OnTrack' } }, { id: 'o2', definition: 'No goal', additionalProperties: { overallProgress: 1, overallGoal: 0 } }], names)
    expect(okrs[0]).toMatchObject({ progressPct: 37.5, keyResults: 2, domain: 'Finance' })
    expect(okrs[1].progressPct).toBeNull()
  })
})
