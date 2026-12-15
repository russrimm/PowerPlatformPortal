import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import FlowReadinessDetails from '@/app/power-platform/flows/migration-readiness/FlowReadinessDetails'
import FlowReadinessTable, { readinessColumns } from '@/app/power-platform/flows/migration-readiness/FlowReadinessTable'
import ReadinessStatusBadge from '@/app/power-platform/flows/migration-readiness/ReadinessStatusBadge'
import { DEFAULT_FILTERS, filterFlows, findingsSummary } from '@/app/power-platform/flows/migration-readiness/helpers'
import { normalizeGranularRules, normalizePolicy, type RawDlpPolicy } from '@/lib/power-platform/dlp-impact'
import {
  analyzeFlow,
  composeReadinessResponse,
  normalizeTier,
  summarizeReadiness,
  type FlowConnectorFact,
  type FlowFacts,
  type TargetDlpContext,
  type TargetFacts,
} from '@/lib/power-platform/flow-migration-readiness'
import { buildDataTableCsv } from '@/lib/table/dataTableCsv'

const TARGET_ID = '33333333-3333-4333-8333-333333333333'

const cleanDlp: TargetDlpContext = { state: 'complete', note: null, policies: [], acp: null, certifiedKeys: new Set() }

function policy(raw: Partial<RawDlpPolicy>) {
  return {
    policy: normalizePolicy({
      name: 'policy-1',
      displayName: 'Contoso baseline',
      environmentType: 'AllEnvironments',
      defaultConnectorsClassification: 'General',
      connectorGroups: [],
      ...raw,
    }),
    granular: normalizeGranularRules(null),
  }
}

function target(overrides: Partial<TargetFacts> = {}): TargetFacts {
  return { environmentId: TARGET_ID, hasDataverse: true, dlp: cleanDlp, ...overrides }
}

const standard = (id: string, displayName = id.replace('shared_', '')): FlowConnectorFact => ({
  id: `/providers/Microsoft.PowerApps/apis/${id}`,
  displayName,
  tier: 'Standard',
})

function flow(overrides: Partial<FlowFacts> = {}): FlowFacts {
  return {
    id: 'flow-1',
    displayName: 'Synthetic flow',
    kind: 'cloud',
    state: 'Started',
    suspensionReason: null,
    owner: 'owner@example.test',
    lastModified: '2026-10-01T00:00:00Z',
    isManaged: false,
    solutionAware: true,
    solutions: [{ uniqueName: 'Staging', displayName: 'Staging', isManaged: false }],
    detailFailure: null,
    connectors: [],
    triggers: [{ category: 'scheduled', label: 'Recurrence: every day' }],
    childFlows: { state: 'none-detected', count: 0 },
    ...overrides,
  }
}

const source = { hasDataverse: true }

describe('analyzeFlow statuses and reasons', () => {
  it('is Ready only when nothing needs a person', () => {
    const result = analyzeFlow(flow(), source, target())
    expect(result.status).toBe('ready')
    expect(result.manualSteps).toEqual([])
  })

  it('needs manual steps for any connector because connections never travel', () => {
    const result = analyzeFlow(flow({ connectors: [standard('shared_office365', 'Office 365 Outlook')] }), source, target())
    expect(result.status).toBe('ready-with-manual-steps')
    expect(result.manualSteps.join(' ')).toContain('Create and authorize a connection in the target for: Office 365 Outlook')
    expect(result.manualSteps.at(-1)).toContain('Re-share')
    expect(result.reasons.map((reason) => reason.code)).toContain('connections-do-not-travel')
  })

  it('detects premium connectors from the reported tier and asks for a license check', () => {
    const premium: FlowConnectorFact = { ...standard('shared_sql', 'SQL Server'), tier: 'Premium' }
    const result = analyzeFlow(flow({ connectors: [premium, standard('shared_office365')] }), source, target())
    expect(result.premiumConnectorCount).toBe(1)
    expect(result.reasons.find((reason) => reason.code === 'premium-connectors')?.message).toContain('SQL Server')
    expect(result.manualSteps.some((step) => step.includes('license'))).toBe(true)
  })

  it('does not guess a tier the API did not report', () => {
    const unreported: FlowConnectorFact = { ...standard('shared_x'), tier: 'Unknown' }
    const result = analyzeFlow(flow({ connectors: [unreported] }), source, target())
    expect(result.premiumConnectorCount).toBe(0)
    expect(result.reasons.map((reason) => reason.code)).toContain('tier-unknown')
    expect(normalizeTier('NotSpecified')).toBe('Unknown')
    expect(normalizeTier(' premium ')).toBe('Premium')
  })

  it('adds a manual step for HTTP request triggers and child flows', () => {
    const result = analyzeFlow(
      flow({
        triggers: [{ category: 'http', label: 'When an HTTP request is received' }],
        childFlows: { state: 'detected', count: 2 },
      }),
      source,
      target()
    )
    expect(result.status).toBe('ready-with-manual-steps')
    expect(result.manualSteps.join(' ')).toContain('new HTTP request trigger URL')
    expect(result.manualSteps.join(' ')).toContain('child flow')
  })

  it('flags a suspended flow as a manual step and a stopped flow only as a note', () => {
    const suspended = analyzeFlow(flow({ state: 'Suspended', suspensionReason: 'ConnectionFailure' }), source, target())
    expect(suspended.status).toBe('ready-with-manual-steps')
    expect(suspended.reasons.find((reason) => reason.code === 'suspended')?.message).toContain('ConnectionFailure')
    const stopped = analyzeFlow(flow({ state: 'Stopped' }), source, target())
    expect(stopped.status).toBe('ready')
    expect(stopped.reasons.find((reason) => reason.code === 'flow-off')?.severity).toBe('info')
  })

  it('blocks when the target has no Dataverse', () => {
    const result = analyzeFlow(flow(), source, target({ hasDataverse: false }))
    expect(result.status).toBe('blocked')
    expect(result.reasons.map((reason) => reason.code)).toContain('target-no-dataverse')
  })

  it('blocks a flow outside a solution when the source has no Dataverse, but not a solution-aware one', () => {
    expect(analyzeFlow(flow({ solutionAware: false, solutions: null }), { hasDataverse: false }, target()).status).toBe('blocked')
    expect(analyzeFlow(flow(), { hasDataverse: false }, target()).status).toBe('ready')
  })

  it('treats a flow outside a solution as one-way information, not a failure', () => {
    const result = analyzeFlow(flow({ solutionAware: false, solutions: null }), source, target())
    expect(result.status).toBe('ready')
    expect(result.solutionAware).toBe('no')
    expect(result.reasons.find((reason) => reason.code === 'not-solution-aware')?.message).toContain('one-way')
  })
})

describe('analyzeFlow Unknown handling', () => {
  it('marks a flow Unknown, never Ready, when connection details could not be read', () => {
    const result = analyzeFlow(flow({ connectors: null, detailFailure: 'throttled' }), source, target())
    expect(result.status).toBe('unknown')
    expect(result.connectors).toBeNull()
    expect(result.dlp.state).toBe('unknown')
    expect(result.reasons.find((reason) => reason.code === 'connectors-unknown')?.message).toContain('throttled')
  })

  it('marks solution awareness and trigger as Unknown when they were not reported', () => {
    expect(analyzeFlow(flow({ solutionAware: null, solutions: null }), source, target()).status).toBe('unknown')
    const noTrigger = analyzeFlow(flow({ triggers: null }), source, target())
    expect(noTrigger.status).toBe('unknown')
    expect(noTrigger.reasons.map((reason) => reason.code)).toContain('trigger-unknown')
  })

  it('does not say child flows are absent when the summary was unavailable', () => {
    const result = analyzeFlow(flow({ childFlows: { state: 'unknown', count: 0 } }), source, target())
    expect(result.reasons.map((reason) => reason.code)).toContain('child-flows-unknown')
  })

  it('lets a definite blocker win over an Unknown signal', () => {
    const result = analyzeFlow(flow({ solutionAware: null, solutions: null }), source, target({ hasDataverse: false }))
    expect(result.status).toBe('blocked')
  })

  it('reports Unknown data policy verdicts when the target policies could not be read', () => {
    const dlp: TargetDlpContext = { ...cleanDlp, state: 'unavailable', note: 'Data policies in the target could not be read.' }
    const result = analyzeFlow(flow({ connectors: [standard('shared_office365')] }), source, target({ dlp }))
    expect(result.status).toBe('unknown')
    expect(result.dlp.state).toBe('unknown')
    expect(result.connectors?.[0].dlp).toBe('unknown')
  })
})

describe('analyzeFlow out-of-scope kinds', () => {
  it.each([
    ['desktop', 'Desktop flows'],
    ['businessProcess', 'Business process flows'],
    ['other', 'Not a cloud flows'],
  ] as const)('shows %s flows as Out of scope instead of a failure', (kind, text) => {
    const result = analyzeFlow(flow({ kind, connectors: [standard('shared_office365')] }), source, target({ hasDataverse: false }))
    expect(result.status).toBe('out-of-scope')
    expect(result.reasons[0].severity).toBe('scope')
    expect(result.reasons[0].message).toContain(text.replace('Not a cloud flows', 'Not a cloud flow'))
    expect(result.dlp.state).toBe('not-applicable')
    expect(result.manualSteps).toEqual([])
  })

  it('shows a flow in a managed solution as Out of scope', () => {
    const result = analyzeFlow(flow({ isManaged: true }), source, target())
    expect(result.status).toBe('out-of-scope')
    expect(result.reasons[0].code).toBe('out-of-scope-managed')
    expect(result.managed).toBe('yes')
  })
})

describe('target data policy verdicts', () => {
  const blockedConnector = {
    classification: 'Blocked',
    connectors: [{ id: '/providers/Microsoft.PowerApps/apis/shared_twitter' }],
  }

  it('blocks a flow that uses a connector the target policy blocks, with a per-connector verdict', () => {
    const dlp: TargetDlpContext = { ...cleanDlp, policies: [policy({ connectorGroups: [blockedConnector] })] }
    const result = analyzeFlow(
      flow({ connectors: [standard('shared_twitter', 'Twitter'), standard('shared_office365')] }),
      source,
      target({ dlp })
    )
    expect(result.status).toBe('blocked')
    expect(result.dlp.state).toBe('violation')
    expect(result.dlp.reasons[0]).toContain('Contoso baseline')
    expect(result.connectors?.find((connector) => connector.key === 'shared_twitter')?.dlp).toBe('blocked')
    expect(result.connectors?.find((connector) => connector.key === 'shared_office365')?.dlp).toBe('allowed')
  })

  it('blocks cross-group data sharing and respects policy scope', () => {
    const groups = [
      { classification: 'Confidential', connectors: [{ id: 'shared_sharepointonline' }] },
      { classification: 'General', connectors: [{ id: 'shared_twitter' }] },
    ]
    const flows = flow({ connectors: [standard('shared_sharepointonline'), standard('shared_twitter')] })
    const inScope: TargetDlpContext = { ...cleanDlp, policies: [policy({ connectorGroups: groups })] }
    expect(analyzeFlow(flows, source, target({ dlp: inScope })).dlp.state).toBe('violation')
    const excluded: TargetDlpContext = {
      ...cleanDlp,
      policies: [policy({ connectorGroups: groups, environmentType: 'OnlyEnvironments', environments: [{ name: 'other-env' }] })],
    }
    expect(analyzeFlow(flows, source, target({ dlp: excluded })).dlp.state).toBe('pass')
  })

  it('applies the default group to connectors the policy does not list', () => {
    const dlp: TargetDlpContext = {
      ...cleanDlp,
      policies: [policy({ defaultConnectorsClassification: 'Blocked' })],
    }
    const result = analyzeFlow(flow({ connectors: [standard('shared_office365')] }), source, target({ dlp }))
    expect(result.dlp.state).toBe('violation')
  })

  it('blocks on an advanced connector policy allowlist miss', () => {
    const dlp: TargetDlpContext = {
      ...cleanDlp,
      certifiedKeys: new Set(['shared_office365', 'shared_sql']),
      acp: {
        assigned: true,
        enforcementMode: 'Mixed',
        policyIds: ['acp-1'],
        allowedConnectors: [{ connectorId: 'shared_office365', connectorName: 'shared_office365', actionsMode: 'AllAllowed', allowedActions: [] }],
      },
    }
    const result = analyzeFlow(flow({ connectors: [standard('shared_office365'), standard('shared_sql')] }), source, target({ dlp }))
    expect(result.dlp.state).toBe('violation')
    expect(result.connectors?.find((connector) => connector.key === 'shared_sql')?.dlp).toBe('blocked')
  })

  it('keeps a violation definite when other policy state was only partly read, but never reports a pass', () => {
    const partial: TargetDlpContext = { ...cleanDlp, state: 'partial', note: 'Advanced connector policy state in the target could not be read.' }
    const withBlock: TargetDlpContext = { ...partial, policies: [policy({ connectorGroups: [blockedConnector] })] }
    expect(analyzeFlow(flow({ connectors: [standard('shared_twitter')] }), source, target({ dlp: withBlock })).dlp.state).toBe('violation')
    const clean = analyzeFlow(flow({ connectors: [standard('shared_office365')] }), source, target({ dlp: partial }))
    expect(clean.dlp.state).toBe('unknown')
    expect(clean.status).toBe('unknown')
  })

  it('does not claim a pass when endpoint rules exist that the flow definition would be needed to check', () => {
    const base = policy({})
    const granular = normalizeGranularRules({
      endpointConfigurations: [{ connectorId: 'shared_sql', endpointRules: [{ order: 1, endpoint: '*', behavior: 'Allow' }] }],
    })
    const dlp: TargetDlpContext = { ...cleanDlp, policies: [{ ...base, granular }] }
    const result = analyzeFlow(flow({ connectors: [standard('shared_sql', 'SQL Server')] }), source, target({ dlp }))
    expect(result.dlp.state).toBe('unknown')
    expect(result.dlp.reasons.join(' ')).toContain('endpoint rules')
  })

  it('treats custom connectors as a manual step', () => {
    const custom: FlowConnectorFact = { id: '/providers/Microsoft.PowerApps/apis/contoso-custom-api', displayName: 'Contoso API', tier: 'Standard' }
    const result = analyzeFlow(flow({ connectors: [custom] }), source, target())
    expect(result.manualSteps.join(' ')).toContain('custom connector')
  })
})

describe('response composition', () => {
  const info = (id: string, hasDataverse = true) => ({ id, displayName: id, hasDataverse, isDefault: id.startsWith('Default-') })

  it('sorts attention first, truncates the tenant to 8 characters, and flags partial results with fixed text', () => {
    const response = composeReadinessResponse({
      tenantPrefix: '00000000-aaaa-bbbb-cccc-1234567890ab',
      now: new Date('2026-11-18T12:00:00Z'),
      source: info('Default-00000000'),
      target: info(TARGET_ID),
      flows: [
        flow({ id: 'a', displayName: 'A ready' }),
        flow({ id: 'b', displayName: 'B unknown', connectors: null, detailFailure: 'unavailable' }),
        flow({ id: 'c', displayName: 'C desktop', kind: 'desktop' }),
        flow({ id: 'd', displayName: 'D premium', connectors: [{ ...standard('shared_sql'), tier: 'Premium' }] }),
      ],
      coverage: {
        list: { complete: false, count: 4 },
        nonSolutionList: { complete: true },
        detail: { requested: 4, failed: 1, throttled: 0, skipped: 0 },
        solutions: 'partial',
      },
      dlp: cleanDlp,
    })
    expect(response.tenantPrefix).toBe('00000000')
    expect(response.flows.map((entry) => entry.id)).toEqual(['b', 'd', 'a', 'c'])
    expect(response.summary).toEqual({ total: 4, ready: 1, readyWithManualSteps: 1, blocked: 0, unknown: 1, outOfScope: 1 })
    expect(response.partial).toBe(true)
    expect(response.listComplete).toBe(false)
    expect(response.warnings).toEqual([
      'Only the first 4 flows were read. Other flows in the source environment are not shown.',
      'Details could not be read for 1 flows. Those flows are marked Unknown.',
      'Solution membership was only partly read, so some containing solutions are not listed.',
    ])
    expect(JSON.stringify(response)).not.toContain('00000000-aaaa')
  })

  it('is not partial when everything was read, including an empty but successful environment', () => {
    const response = composeReadinessResponse({
      tenantPrefix: '00000000',
      now: new Date(),
      source: info('Default-00000000'),
      target: info(TARGET_ID),
      flows: [],
      coverage: {
        list: { complete: true, count: 0 },
        nonSolutionList: { complete: true },
        detail: { requested: 0, failed: 0, throttled: 0, skipped: 0 },
        solutions: 'complete',
      },
      dlp: cleanDlp,
    })
    expect(response.partial).toBe(false)
    expect(response.warnings).toEqual([])
    expect(response.summary.total).toBe(0)
    expect(summarizeReadiness([])).toMatchObject({ total: 0 })
  })
})

describe('table, filters, and CSV export', () => {
  const analyzed = [
    analyzeFlow(flow({ id: 'a', displayName: 'Ready flow' }), source, target()),
    analyzeFlow(flow({ id: 'b', displayName: '=HYPERLINK("https://evil.test")', owner: '@attacker', connectors: [{ ...standard('shared_sql', '+SQL'), tier: 'Premium' }], solutionAware: false, solutions: null }), source, target()),
    analyzeFlow(flow({ id: 'c', displayName: 'Unknown flow', connectors: null, detailFailure: 'denied' }), source, target()),
  ]

  it('filters by status, solution, and premium connectors', () => {
    expect(filterFlows(analyzed, { ...DEFAULT_FILTERS, status: 'unknown' }).map((entry) => entry.id)).toEqual(['c'])
    expect(filterFlows(analyzed, { ...DEFAULT_FILTERS, solution: 'no' }).map((entry) => entry.id)).toEqual(['b'])
    expect(filterFlows(analyzed, { ...DEFAULT_FILTERS, premiumOnly: true }).map((entry) => entry.id)).toEqual(['b'])
  })

  it('neutralizes cells that start with = + - or @ in the CSV export', () => {
    const columns = readinessColumns()
      .filter((column) => column.exportable !== false)
      .map((column) => ({
        header: column.exportHeader ?? column.label ?? column.key,
        value: (row: (typeof analyzed)[number], index: number) => column.exportValue?.(row, index) ?? '',
      }))
    const csv = buildDataTableCsv(analyzed, columns)
    expect(csv).toContain(`"'=HYPERLINK(""https://evil.test"")"`)
    expect(csv).toContain(`"'@attacker"`)
    expect(csv).not.toMatch(/(^|,|\r\n)"[=+@-]/)
    expect(csv.split('\r\n')[0]).toContain('Reasons and manual steps')
  })

  it('summarizes findings with counts rather than hiding Unknown', () => {
    expect(findingsSummary(analyzed[0])).toBe('None')
    expect(findingsSummary(analyzed[2])).toBe('1 unknown, 1 manual step')
    expect(findingsSummary(analyzeFlow(flow({ kind: 'desktop' }), source, target()))).toBe('Out of scope')
  })

  it('renders expandable rows with reasons, manual steps, and a text status label', () => {
    const html = renderToStaticMarkup(
      createElement(FlowReadinessTable, { flows: analyzed, scopeKey: 'a|b', sourceName: 'Default', listComplete: true, shownCount: 3 })
    )
    expect(html).toContain('Expand row for Ready flow')
    expect(html).toContain('Ready with manual steps')
    expect(html).toContain('Unknown')
    expect(html).toContain('Export CSV')
    expect(html).not.toContain('more exist upstream')
  })

  it('warns that the list is capped when the flow list was truncated', () => {
    const html = renderToStaticMarkup(
      createElement(FlowReadinessTable, { flows: analyzed, scopeKey: 'a|b', sourceName: 'Default', listComplete: false, shownCount: 3 })
    )
    expect(html).toContain('more exist upstream')
  })

  it('explains an Unknown flow and lists connectors with their target verdict in the details', () => {
    const unknown = renderToStaticMarkup(createElement(FlowReadinessDetails, { flow: analyzed[2] }))
    expect(unknown).toContain('Connection details are unavailable')
    expect(unknown).toContain('Unknown')
    const withConnectors = renderToStaticMarkup(createElement(FlowReadinessDetails, { flow: analyzed[1] }))
    expect(withConnectors).toContain('Connectors used by')
    expect(withConnectors).toContain('Premium')
    expect(renderToStaticMarkup(createElement(ReadinessStatusBadge, { status: 'blocked' }))).toContain('Blocked')
  })
})
