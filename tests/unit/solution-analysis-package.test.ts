import AdmZip from 'adm-zip'
import { describe, expect, it, vi } from 'vitest'
import { buildMsapp, buildSolution, flowDefinition } from '../support/solutionFixtures'

vi.mock('server-only', () => ({}))

import { analyzeExtraction, analyzeSolution } from '@/lib/power-platform/solution-analysis/analyze'
import { emptyExtraction, extractSolution } from '@/lib/power-platform/solution-analysis/extract'
import { describePublish, publishFindings } from '@/lib/power-platform/solution-analysis/publish'
import { buildHealth, buildRecommendations } from '@/lib/power-platform/solution-analysis/recommendations'
import { finalizeFindings, makeFinding, MAX_FINDINGS_PER_RULE_PER_APP, RULES } from '@/lib/power-platform/solution-analysis/rules'
import { openSafeZip, SOLUTION_ZIP_LIMITS, ZipLimitError } from '@/lib/power-platform/solution-analysis/safe-zip'
import type { LiveMetadata } from '@/lib/power-platform/solution-analysis/types'
import type { LiveEnvironmentVariable } from '@/lib/power-platform/solution-analysis/envvars'

const SECRET_DEFAULT = 'FabrikamSecretDefault-9f8e7d6c5b4a39281706'
const FLOW_SECRET = 'FabrikamInlineFlowSecretValue-0a1b2c3d4e5f6071'

function ids(analysis: ReturnType<typeof analyzeSolution>): string[] {
  return analysis.findings.map((finding) => finding.ruleId)
}

const FABRIKAM_APP = buildMsapp({
  dataSources: ['Inspections'],
  screens: [{ name: 'Screen1', children: [{ name: 'Label1', rules: { Text: 'LookUp(Settings, Name = "fab_ApiUrl").Value' } }] }],
})

describe('package analysis', () => {
  it('reads engine fields from the package metadata and the msapp, and the manifest', () => {
    const buffer = buildSolution({
      version: '2.3.0.1', publisher: 'Fabrikam Labs',
      apps: { fab_inspections_a1b2c: { msapp: FABRIKAM_APP, meta: { createdByClientVersion: '3.25011.7', minClientVersion: '3.24101.2', appVersion: '2026-02-01T08:00:00Z', displayName: 'Inspections' } } },
    })
    const analysis = analyzeSolution(buffer, { source: 'upload', fileName: 'fab.zip' })
    expect(analysis.manifest).toMatchObject({ uniqueName: 'FabrikamInspections', version: '2.3.0.1', publisher: 'Fabrikam Labs', publisherPrefix: 'fab', managed: false })
    const app = analysis.canvasApps[0]
    expect(app.engine).toMatchObject({ docVersion: '1.338', createdByClientVersion: '3.25011.7', minClientVersion: '3.24101.2', appVersion: '2026-02-01T08:00:00Z' })
    expect(app.engine.sources).toEqual(expect.arrayContaining(['Header.json', 'solution package canvas app metadata']))
    expect(app.displayName).toBe('Inspections')
    expect(analysis.analyzer.ruleSetVersion).toMatch(/^\d{4}\.\d{2}\.\d+$/)
    expect(analysis.coverage.find((entry) => entry.area === 'Power Apps version')!.detail).toContain('does not publish a "current"')
  })

  it('lists environment variables, never exposes secret defaults, and flags them', () => {
    const buffer = buildSolution({
      environmentVariables: [
        { schemaName: 'fab_ApiUrl', displayName: 'API URL', defaultValue: 'https://api.fabrikam.example/v1' },
        { schemaName: 'fab_Vault', displayName: 'Vault secret', type: '100000005', defaultValue: SECRET_DEFAULT, extraFiles: { 'environmentvariablevalues.json': JSON.stringify({ value: SECRET_DEFAULT }) } },
        { schemaName: 'fab_ApiToken', displayName: 'Token text', defaultValue: SECRET_DEFAULT },
        { schemaName: 'fab_Unused', displayName: 'Never used' },
        { schemaName: 'fab_Count', displayName: 'Retry count', type: '100000001', defaultValue: '3' },
      ],
      apps: { fab_inspections_a1b2c: FABRIKAM_APP },
    })
    const analysis = analyzeSolution(buffer, { source: 'upload', fileName: 'fab.zip' })
    const variables = Object.fromEntries(analysis.inventory.environmentVariables.map((variable) => [variable.schemaName, variable]))
    expect(variables.fab_Vault).toMatchObject({ isSecret: true, type: 'Secret', hasDefaultValue: true })
    expect(variables.fab_Vault.defaultValue).toBeUndefined()
    expect(variables.fab_Count.type).toBe('Number')
    expect(variables.fab_ApiUrl.defaultValue).toBe('https://api.fabrikam.example/v1')
    expect(variables.fab_ApiToken.defaultValue).toBe('[secret value not shown]')
    expect(variables.fab_ApiUrl.referencedBy).toEqual(['App: Fabrikam Inspections'])
    expect(variables.fab_Unused.referencedBy).toEqual([])
    const byRule = (rule: string) => analysis.findings.filter((finding) => finding.ruleId === rule).map((finding) => finding.location.component)
    expect(byRule('ENV-004')).toEqual(['Environment variable fab_Vault'])
    expect(byRule('ENV-005')).toEqual(expect.arrayContaining(['Environment variable fab_ApiToken']))
    expect(byRule('ENV-003')).toContain('Environment variable fab_Unused')
    expect(byRule('ENV-001').length).toBeGreaterThan(0)
    expect(JSON.stringify(analysis)).not.toContain(SECRET_DEFAULT)
  })

  it('merges live values: missing, differing and secret variables', () => {
    const live: LiveEnvironmentVariable[] = [
      { schemaName: 'fab_ApiUrl', isSecret: false, hasDefaultValue: true, defaultValue: 'https://api.fabrikam.example/v1', hasCurrentValue: true, currentValue: 'https://api.test.fabrikam.example/v1' },
      { schemaName: 'fab_Vault', isSecret: true, hasDefaultValue: false, hasCurrentValue: false },
      { schemaName: 'fab_Count', isSecret: false, hasDefaultValue: false, hasCurrentValue: false, typeCode: 100000001 },
    ]
    const buffer = buildSolution({
      environmentVariables: [
        { schemaName: 'fab_ApiUrl', defaultValue: 'https://api.fabrikam.example/v1' },
        { schemaName: 'fab_Vault', type: '100000005' },
        { schemaName: 'fab_Count', type: '100000001' },
      ],
    })
    const analysis = analyzeSolution(buffer, { source: 'dataverse-export', fileName: 'fab.zip', liveEnvironmentVariables: live })
    const variables = Object.fromEntries(analysis.inventory.environmentVariables.map((variable) => [variable.schemaName, variable]))
    expect(variables.fab_ApiUrl).toMatchObject({ hasCurrentValue: true, currentDiffersFromDefault: true, currentValue: 'https://api.test.fabrikam.example/v1' })
    expect(variables.fab_Vault).toMatchObject({ hasCurrentValue: false })
    expect(variables.fab_Vault.currentValue).toBeUndefined()
    expect(variables.fab_Vault.defaultValue).toBeUndefined()
    const missing = analysis.findings.filter((finding) => finding.ruleId === 'ENV-001')
    expect(missing.map((finding) => finding.location.component).sort()).toEqual(['Environment variable fab_Count', 'Environment variable fab_Vault'])
    expect(missing.every((finding) => finding.severity === 'high' && finding.confidence === 'high')).toBe(true)
    expect(analysis.findings.some((finding) => finding.ruleId === 'ENV-002')).toBe(true)
  })

  it('analyzes flows: lint mapping, loops, sequential calls, filters, literals and connections', () => {
    const flow = flowDefinition({
      displayName: 'Sync inspections',
      connectionReferences: { shared_dv: { api: { name: 'shared_commondataserviceforapps' }, connection: { connectionReferenceLogicalName: 'fab_dv' } } },
      triggers: { When_a_row_changes: { type: 'OpenApiConnectionNotification', inputs: { host: { operationId: 'SubscribeWebhookTrigger' }, parameters: { 'subscriptionRequest/entityname': 'fab_inspection' } } } },
      actions: {
        List_rows: { type: 'OpenApiConnection', runAfter: {}, inputs: { host: { operationId: 'ListRecords' }, parameters: { entityName: 'fab_inspections' } } },
        Apply_to_each: { type: 'Foreach', foreach: "@body('List_rows')?['value']", runAfter: { List_rows: ['Succeeded'] }, actions: {} },
        Call_a: { type: 'Http', runAfter: { Apply_to_each: ['Succeeded'] }, inputs: { method: 'GET', uri: 'https://svc.fabrikam.example/a', headers: { 'x-owner': 'alex@fabrikam.example', 'x-site': '00000000-0000-0000-0000-000000000042' } } },
        Call_b: { type: 'Http', runAfter: { Call_a: ['Succeeded'] }, inputs: { method: 'GET', uri: 'https://svc.fabrikam.example/b' } },
        Call_c: { type: 'Http', runAfter: { Call_b: ['Succeeded'] }, inputs: { method: 'GET', uri: 'https://svc.fabrikam.example/c' } },
      },
    })
    const buffer = buildSolution({
      flows: { SyncInspections: flow },
      workflows: [{ name: 'Sync inspections', jsonFileName: '/Workflows/SyncInspections-00000000-0000-0000-0000-000000000001.json', stateCode: '0' }],
      connectionReferences: [{ logicalName: 'fab_dv' }],
    })
    const analysis = analyzeSolution(buffer, { source: 'upload', fileName: 'fab.zip' })
    const rules = ids(analysis)
    expect(rules).toEqual(expect.arrayContaining(['FLW-PERF-002', 'FLW-PERF-003', 'FLW-PERF-004', 'ENV-006', 'CONN-003']))
    const summary = analysis.flows[0]
    expect(summary).toMatchObject({ name: 'Sync inspections', state: 'Draft', hasHttpAction: true, connectors: ['commondataserviceforapps'] })
    expect(summary.triggerTypes).toEqual(['OpenApiConnectionNotification'])
    expect(analysis.connectionReferences[0]).toMatchObject({ logicalName: 'fab_dv', connector: 'commondataserviceforapps', usedBy: ['Sync inspections'] })
    expect(JSON.stringify(analysis)).not.toMatch(/alex@fabrikam|svc\.fabrikam|00000000-0000-0000-0000-000000000042/)
    expect(analysis.flowLint[0].flowName).toBe('Sync inspections')
  })

  it('keeps secret values out of every field of the analysis', () => {
    const flow = flowDefinition({
      displayName: 'Call vendor',
      actions: { Call: { type: 'Http', runAfter: {}, inputs: { method: 'POST', uri: 'http://vendor.fabrikam.example/x', headers: { Authorization: `Bearer ${FLOW_SECRET}` }, body: { password: FLOW_SECRET } } } },
    })
    const buffer = buildSolution({
      flows: { CallVendor: flow },
      webResources: { 'fab_/app.js': `const apiKey = "${FLOW_SECRET}"; const t = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJmYWIifQ.abc123def456";` },
    })
    const analysis = analyzeSolution(buffer, { source: 'upload', fileName: 'fab.zip' })
    expect(analysis.security.some((finding) => finding.category === 'exposed-secret')).toBe(true)
    expect(ids(analysis)).toEqual(expect.arrayContaining(['SEC-001', 'SEC-002']))
    const text = JSON.stringify(analysis)
    expect(text).not.toContain(FLOW_SECRET)
    expect(text).not.toContain('eyJhbGciOi')
    expect(text).not.toContain('vendor.fabrikam.example')
    for (const finding of analysis.security) expect(finding.preview === undefined || finding.preview === '[value present, not shown]' || finding.preview === '[GUID not shown]').toBe(true)
  })

  it('labels partial coverage when an app or the package cannot be read fully', () => {
    const buffer = buildSolution({ apps: { fab_bad: Buffer.from('PK-not-a-real-msapp'), fab_ok: FABRIKAM_APP } })
    const analysis = analyzeSolution(buffer, { source: 'upload', fileName: 'fab.zip' })
    expect(analysis.canvasApps.find((app) => app.path.includes('fab_bad'))!.error).toBeDefined()
    expect(analysis.coverage.find((entry) => entry.area.startsWith('Canvas app formulas'))!.status).toBe('partial')
    expect(analysis.warnings.some((warning) => warning.includes('could not be analyzed'))).toBe(true)
    expect(analysis.coverage.find((entry) => entry.area === 'Dataverse metadata')!.status).toBe('skipped')
  })
})

describe('Dataverse metadata and publish dates', () => {
  const live: LiveMetadata = {
    readAt: '2026-03-01T00:00:00Z',
    solution: { solutionId: '00000000-0000-0000-0000-000000000001', uniqueName: 'FabrikamInspections', displayName: 'Fabrikam Inspections', version: '1.2.0.0', isManaged: false, publisher: 'Fabrikam Labs', publisherPrefix: 'fab', installedOn: '2026-01-10T00:00:00Z', modifiedOn: '2026-02-20T00:00:00Z', createdOn: '2026-01-01T00:00:00Z', isPatch: false, patchCount: 2, hasStagedUpgrade: true },
    componentCounts: [{ label: 'Canvas app', count: 2 }],
    totalComponents: 9,
    dependencies: [{ requiredComponent: 'Table 0a1b2c3d', requiredType: 'Table', dependentComponent: 'Cloud flow 99999999' }],
    timestamps: [
      { kind: 'canvas-app', id: '1', name: 'Inspections', publish: describePublish({ lastPublished: '2026-02-01T10:00:00Z', lastModified: '2026-02-10T10:00:00Z', publishedSource: 'canvasapp.lastpublishtime', modifiedSource: 'canvasapp.lastmodifiedtime' }) },
      { kind: 'canvas-app', id: '2', name: 'Clean app', publish: describePublish({ lastPublished: '2026-02-01T10:00:30Z', lastModified: '2026-02-01T10:00:00Z', publishedSource: 'canvasapp.lastpublishtime', modifiedSource: 'canvasapp.lastmodifiedtime' }) },
      { kind: 'canvas-app', id: '3', name: 'Never published', publish: describePublish({ lastModified: '2026-02-01T10:00:00Z', publishedSource: 'canvasapp.lastpublishtime', modifiedSource: 'canvasapp.lastmodifiedtime' }) },
      { kind: 'model-driven-app', id: '4', name: 'Inspector hub', publish: describePublish({ lastPublished: '2026-01-01T00:00:00Z', lastModified: '2026-01-05T00:00:00Z', publishedSource: 'appmodule.publishedon', modifiedSource: 'appmodule.modifiedon' }) },
      { kind: 'agent', id: '5', name: 'Helper agent', publish: describePublish({ lastPublished: '2026-01-01T00:00:00Z', lastModified: '2026-01-02T00:00:00Z', publishedSource: 'bot.publishedon', modifiedSource: 'bot.modifiedon' }) },
      { kind: 'cloud-flow', id: '6', name: 'Sync inspections', state: 'Draft', publish: describePublish({ lastModified: '2026-01-02T00:00:00Z', modifiedSource: 'workflow.modifiedon' }) },
      { kind: 'cloud-flow', id: '7', name: 'Nightly', state: 'Activated', publish: describePublish({ lastModified: '2026-01-02T00:00:00Z', modifiedSource: 'workflow.modifiedon' }) },
      { kind: 'web-resource', id: '8', name: 'fab_/app.js', publish: describePublish({ lastModified: '2026-01-02T00:00:00Z', modifiedSource: 'webresource.modifiedon' }) },
    ],
    canvasApps: [{ id: '1', name: 'fab_inspections_a1b2c', displayName: 'Inspections', status: 'Ready', engine: { createdByClientVersion: '3.25011.7', minClientVersion: '3.24101.2', appVersion: '2026-02-01', sources: ['canvasapp.createdbyclientversion'] }, publish: describePublish({ lastPublished: '2026-02-01T10:00:00Z', lastModified: '2026-02-10T10:00:00Z', publishedSource: 'canvasapp.lastpublishtime', modifiedSource: 'canvasapp.lastmodifiedtime' }) }],
    sections: [{ name: 'Solution record', status: 'ok' }, { name: 'Missing dependencies', status: 'failed', detail: 'Missing dependencies could not be read.' }],
  }

  it('distinguishes published from modified and never guesses when a time is missing', () => {
    expect(describePublish({ lastPublished: '2026-02-01T10:00:00Z', lastModified: '2026-02-10T10:00:00Z' }).modifiedAfterPublish).toBe(true)
    expect(describePublish({ lastPublished: '2026-02-01T10:00:30Z', lastModified: '2026-02-01T10:00:00Z' }).modifiedAfterPublish).toBe(false)
    expect(describePublish({ lastModified: '2026-02-01T10:00:00Z' }).modifiedAfterPublish).toBeUndefined()
    expect(describePublish({ lastPublished: 'not a date', lastModified: '' }).modifiedAfterPublish).toBeUndefined()
    expect(describePublish({}).note).toBe('No timestamps were returned.')
  })

  it('flags unpublished changes, never-published components and flows that are off', () => {
    const findings = publishFindings(live)
    expect(findings.map((finding) => `${finding.ruleId}:${finding.location.component}`).sort()).toEqual([
      'FLW-STATE-001:Sync inspections', 'PUB-001:Inspections', 'PUB-002:Inspector hub', 'PUB-003:Helper agent', 'PUB-004:Never published',
    ])
    // Web resources and flows have no published time, so no publish comparison is made.
    expect(findings.some((finding) => finding.location.component === 'fab_/app.js')).toBe(false)
  })

  it('merges live engine and publish data and Dataverse-only facts into the analysis', () => {
    const buffer = buildSolution({ apps: { fab_inspections_a1b2c: FABRIKAM_APP } })
    const analysis = analyzeSolution(buffer, { source: 'dataverse-export', fileName: 'fab.zip', live })
    const app = analysis.canvasApps[0]
    expect(app.engine).toMatchObject({ createdByClientVersion: '3.25011.7', minClientVersion: '3.24101.2', docVersion: '1.338' })
    expect(app.publish).toMatchObject({ lastPublished: '2026-02-01T10:00:00Z', modifiedAfterPublish: true })
    const rules = ids(analysis)
    expect(rules).toEqual(expect.arrayContaining(['PUB-001', 'PUB-002', 'PUB-003', 'PUB-004', 'FLW-STATE-001', 'ALM-001', 'ALM-002', 'ALM-003']))
    expect(analysis.coverage.find((entry) => entry.area === 'Dataverse: Missing dependencies')).toMatchObject({ status: 'unavailable' })
    expect(analysis.health.categories.find((category) => category.category === 'publishing')!.score).not.toBeNull()
  })

  it('produces an honest metadata-only report with no package categories scored', () => {
    const analysis = analyzeExtraction(emptyExtraction(), { source: 'dataverse-metadata', fileName: 'fab.zip', live, packageSkippedReason: 'Installed managed solution.' })
    expect(analysis.canvasApps).toEqual([])
    expect(analysis.coverage.find((entry) => entry.area === 'Solution package')).toMatchObject({ status: 'skipped', detail: 'Installed managed solution.' })
    const formulas = analysis.health.categories.find((category) => category.category === 'formula')
    expect(formulas === undefined || formulas.score === null).toBe(true)
    expect(analysis.health.categories.find((category) => category.category === 'publishing')!.score).toBeLessThan(100)
  })
})

describe('health, recommendations and finding limits', () => {
  it('scores transparently and does not score areas that were not analyzed', () => {
    const findings = [makeFinding('FX-PERF-001', { app: 'A' }), makeFinding('FX-DELEG-001', { app: 'A' }), makeFinding('ENV-001', { component: 'v' })]
    const health = buildHealth(findings, new Set(['performance', 'environment', 'flows']))
    const performance = health.categories.find((category) => category.category === 'performance')!
    expect(performance.score).toBe(Math.round(100 - 4 * 1))
    expect(health.categories.find((category) => category.category === 'flows')!.score).toBe(100)
    expect(health.categories.find((category) => category.category === 'delegation')!.score).toBeNull()
    expect(health.scoring.formula).toContain('severity weight')
  })

  it('ranks recommendations by impact, confidence, reach and effort', () => {
    const findings = [
      makeFinding('FX-PERF-002', { app: 'A' }),
      makeFinding('FX-READ-002', { app: 'A' }, { occurrences: 30 }),
      makeFinding('ENV-004', { component: 'v' }),
    ]
    const recommendations = buildRecommendations(findings)
    expect(recommendations[0].id).toBe('ENV-004')
    expect(recommendations.map((entry) => entry.priority)).toEqual([...recommendations.map((entry) => entry.priority)].sort((a, b) => b - a))
    expect(recommendations.find((entry) => entry.id === 'FX-READ-002')!.affected).toBe(30)
    expect(recommendations.every((entry) => entry.docUrl.startsWith('https://learn.microsoft.com/'))).toBe(true)
  })

  it('de-duplicates identical findings and caps per-rule volume and total output', () => {
    const duplicates = Array.from({ length: 5 }, () => makeFinding('FX-READ-001', { app: 'A', screen: 'S', control: 'C', property: 'Text' }, { evidence: 'same' }))
    const merged = finalizeFindings(duplicates)
    expect(merged.findings).toHaveLength(1)
    expect(merged.findings[0].occurrences).toBe(5)

    const many = Array.from({ length: MAX_FINDINGS_PER_RULE_PER_APP + 10 }, (_, i) => makeFinding('FX-READ-001', { app: 'A', control: `C${i}` }))
    const capped = finalizeFindings(many)
    expect(capped.findings).toHaveLength(MAX_FINDINGS_PER_RULE_PER_APP)
    expect(capped.omitted).toBe(10)
  })

  it('orders findings by severity, then confidence, then rule and location', () => {
    const ordered = finalizeFindings([
      makeFinding('FX-READ-001', { app: 'A' }),
      makeFinding('FX-SEC-002', { app: 'A' }),
      makeFinding('FX-SEC-001', { app: 'A' }),
      makeFinding('FX-DELEG-001', { app: 'A' }),
    ]).findings
    expect(ordered.map((finding) => finding.ruleId)).toEqual(['FX-SEC-001', 'FX-SEC-002', 'FX-DELEG-001', 'FX-READ-001'])
  })

  it('keeps the rule catalog complete: unique IDs, documented, heuristics never high confidence', () => {
    const idsSeen = new Set<string>()
    for (const rule of RULES) {
      expect(idsSeen.has(rule.id), rule.id).toBe(false)
      idsSeen.add(rule.id)
      expect(rule.docUrl, rule.id).toMatch(/^https:\/\/learn\.microsoft\.com\/[a-z0-9\-/#.]+$/i)
      expect(rule.title.length).toBeGreaterThan(5)
      expect(rule.why.length).toBeGreaterThan(20)
      expect(rule.recommendation.length).toBeGreaterThan(10)
      if (rule.heuristic) expect(makeFinding(rule.id, {}, { confidence: 'high' }).confidence).not.toBe('high')
    }
    expect(RULES.length).toBeGreaterThanOrEqual(50)
  })
})

describe('hostile packages', () => {
  it('skips traversal, absolute and symlink entries without reading them', () => {
    const zip = new AdmZip()
    zip.addFile('solution.xml', Buffer.from('<ImportExportXml><SolutionManifest><UniqueName>Safe</UniqueName></SolutionManifest></ImportExportXml>'))
    // addFile normalizes names, so hostile names are set directly, as a hand-built archive would carry them.
    const hostileNames = ['..\\..\\evil.json', '/abs/evil.json', 'C:\\windows\\evil.json', 'ok/../../up.json']
    hostileNames.forEach((name, index) => {
      zip.addFile(`placeholder${index}.json`, Buffer.from('{"evil":true}'))
      zip.getEntry(`placeholder${index}.json`)!.entryName = name
    })
    zip.addFile('link.json', Buffer.from('/etc/passwd'))
    zip.getEntry('link.json')!.attr = (0o120777 << 16) >>> 0
    const extraction = extractSolution(zip.toBuffer())
    expect(Object.keys(extraction.json.contents)).toEqual([])
    expect(Object.keys(extraction.xml.contents)).toEqual(['solution.xml'])
    expect(extraction.warnings.join(' ')).toMatch(/unsafe or duplicate path/)
    expect(extraction.warnings.join(' ')).toMatch(/symbolic link/)
    expect(extraction.partial).toBe(true)
  })

  it('refuses a zip bomb by size and by compression ratio, and reports partial coverage', () => {
    const zip = new AdmZip()
    zip.addFile('solution.xml', Buffer.from('<ImportExportXml />'))
    zip.addFile('customizations.xml', Buffer.alloc(12 * 1024 * 1024, 0x20))
    zip.addFile('big/huge.json', Buffer.alloc(40 * 1024 * 1024, 0x20))
    const buffer = zip.toBuffer()
    expect(buffer.length).toBeLessThan(500_000)
    const opened = openSafeZip(buffer, SOLUTION_ZIP_LIMITS)
    expect(opened.partial).toBe(true)
    expect(() => opened.entries.find((entry) => entry.name === 'customizations.xml')!.read()).toThrow(ZipLimitError)
    expect(() => opened.entries.find((entry) => entry.name === 'big/huge.json')!.read()).toThrow(ZipLimitError)
    const extraction = extractSolution(buffer)
    expect(extraction.partial).toBe(true)
    expect(Object.keys(extraction.xml.contents)).toEqual(['solution.xml'])
  })

  it('enforces the total decompressed budget on bytes actually read', () => {
    const zip = new AdmZip()
    for (let i = 0; i < 4; i += 1) {
      const data = Buffer.alloc(300 * 1024)
      let seed = i + 1
      for (let j = 0; j < data.length; j += 1) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; data[j] = seed & 0xff }
      zip.addFile(`part${i}.bin`, data)
    }
    const opened = openSafeZip(zip.toBuffer(), { ...SOLUTION_ZIP_LIMITS, maxTotalBytes: 700 * 1024 })
    opened.entries[0].read()
    opened.entries[1].read()
    expect(() => opened.entries[2].read()).toThrow(ZipLimitError)
  })

  it('rejects non-zip input, oversized archives and archives with too many entries', () => {
    expect(() => openSafeZip(Buffer.from('hello world'), SOLUTION_ZIP_LIMITS)).toThrow('not a ZIP')
    expect(() => extractSolution(Buffer.from('hello world'))).toThrow(/not a ZIP archive/)
    expect(() => openSafeZip(Buffer.alloc(10), { ...SOLUTION_ZIP_LIMITS, maxCompressedBytes: 5 })).toThrow(/size/)
    const zip = new AdmZip()
    for (let i = 0; i < 30; i += 1) zip.addFile(`f${i}.txt`, Buffer.from('x'))
    const limited = openSafeZip(zip.toBuffer(), { ...SOLUTION_ZIP_LIMITS, maxEntries: 10 })
    expect(limited.entries).toHaveLength(10)
    expect(limited.partial).toBe(true)
  })

  it('does not parse XML with a DTD or entities (XXE and entity expansion)', () => {
    const xxe = `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><ImportExportXml><SolutionManifest><UniqueName>&xxe;</UniqueName></SolutionManifest></ImportExportXml>`
    const bomb = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><ImportExportXml><SolutionManifest><UniqueName>&b;</UniqueName></SolutionManifest></ImportExportXml>`
    for (const payload of [xxe, bomb]) {
      const zip = new AdmZip()
      zip.addFile('solution.xml', Buffer.from(payload))
      zip.addFile('customizations.xml', Buffer.from(payload))
      const analysis = analyzeSolution(zip.toBuffer(), { source: 'upload', fileName: 'x.zip' })
      expect(analysis.manifest).toEqual({})
      expect(JSON.stringify(analysis)).not.toMatch(/root:|passwd|aaaaaaaaaa/)
    }
  })

  it('survives a huge formula, deeply nested JSON and pathological secret patterns within a time bound', () => {
    let seed = 7
    const digits = Array.from({ length: 160_000 }, () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return String(seed % 100_000) })
    const huge = `Set(x, ${digits.join('+')})`
    expect(huge.length).toBeGreaterThan(900_000)
    const msapp = buildMsapp({ screens: [{ name: 'Screen1', children: [{ name: 'Button1', rules: { OnSelect: huge } }] }], extra: { 'Controls/99.json': `${'['.repeat(200_000)}`, 'Src/deep.json': `{"a":${'['.repeat(50_000)}` } })
    const buffer = buildSolution({
      apps: { fab_huge: msapp },
      webResources: { 'fab_/a.js': 'eyJ'.repeat(600_000), 'fab_/b.js': `Bearer ${'A'.repeat(600_000)}`, 'fab_/c.js': 'a="'.repeat(500_000) },
      extra: { 'Other/deep.json': `${'['.repeat(100_000)}` },
    })
    const started = Date.now()
    const analysis = analyzeSolution(buffer, { source: 'upload', fileName: 'x.zip' })
    expect(Date.now() - started).toBeLessThan(15_000)
    expect(analysis.canvasApps[0].formulaStats.formulaCount).toBe(1)
    expect(analysis.canvasApps[0].formulasAnalyzed).toBe(1)
  })
})
