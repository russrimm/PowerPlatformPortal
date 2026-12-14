import { describe, expect, it } from 'vitest'

import { evaluateReclamation, latestSignIn } from '@/lib/power-platform/license-reclamation/evaluate'
import type {
  ActivitySource,
  ReclamationBaseDataset,
  ReclamationHolder,
  ReclamationLicense,
  ReclamationSkuSummary,
} from '@/lib/power-platform/license-reclamation/types'

const NOW = new Date('2026-12-08T12:00:00.000Z')

function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * 86_400_000).toISOString()
}

const APPS_SKU: ReclamationSkuSummary = {
  skuId: 'b30411f5-fea1-4a59-9ad9-3db7c7ead579',
  skuPartNumber: 'POWERAPPS_PER_USER',
  productName: 'Power Apps Premium',
  tier: 'premium-per-user',
  family: 'power-apps',
  assigned: 3,
  purchased: 5,
  holdersRead: 3,
}
const FLOW_SKU: ReclamationSkuSummary = {
  skuId: 'eda1941c-3c4f-4995-b5eb-e85a42175ab9',
  skuPartNumber: 'POWERAUTOMATE_ATTENDED_RPA',
  productName: 'Power Automate Premium',
  tier: 'premium-per-user',
  family: 'power-automate',
  assigned: 2,
  purchased: 2,
  holdersRead: 2,
}

function license(sku: ReclamationSkuSummary, overrides: Partial<ReclamationLicense> = {}): ReclamationLicense {
  return {
    skuId: sku.skuId,
    skuPartNumber: sku.skuPartNumber,
    productName: sku.productName,
    tier: sku.tier,
    family: sku.family,
    source: 'direct',
    groups: [],
    state: 'Active',
    ...overrides,
  }
}

function holder(name: string, overrides: Partial<ReclamationHolder> = {}): ReclamationHolder {
  return {
    userId: `id-${name}`,
    displayName: `Test ${name}`,
    userPrincipalName: `${name}@contoso.example`,
    department: 'Finance',
    jobTitle: null,
    accountEnabled: true,
    userType: 'Member',
    createdDateTime: daysAgo(1000),
    licenses: [license(APPS_SKU)],
    signIn: { lastInteractive: daysAgo(5), lastNonInteractive: null, lastSuccessful: null },
    ...overrides,
  }
}

function base(holders: ReclamationHolder[], overrides: Partial<ReclamationBaseDataset> = {}): ReclamationBaseDataset {
  return {
    generatedAt: NOW.toISOString(),
    skus: [APPS_SKU, FLOW_SKU],
    holders,
    holdersComplete: true,
    signIn: { status: 'available' },
    dynamicsIncludedSeats: 16,
    groupNamesResolved: true,
    ...overrides,
  }
}

function activity(launches: Record<string, string>, windowDays: number | null = 200): ActivitySource {
  return {
    status: 'available',
    windowStart: windowDays === null ? null : daysAgo(windowDays),
    ingestedThrough: daysAgo(0),
    lastLaunchByUser: launches,
  }
}

/** The report, also iterable as its rows, so a test can destructure a single row or read the summary. */
function only(holders: ReclamationHolder[], source: ActivitySource, days = 90, overrides: Partial<ReclamationBaseDataset> = {}) {
  const report = evaluateReclamation(base(holders, overrides), source, { days, now: NOW })
  return Object.assign([...report.rows], report)
}

describe('license reclamation: inactivity rules', () => {
  it('counts a Power Apps launch inside the period as active, including exactly N days ago', () => {
    const report = only(
      [holder('edge'), holder('recent')],
      activity({ 'edge@contoso.example': daysAgo(90), 'recent@contoso.example': daysAgo(3) }),
    )
    expect(report.rows.map((row) => [row.displayName, row.status, row.candidate])).toEqual([
      ['Test edge', 'active', false],
      ['Test recent', 'active', false],
    ])
  })

  it('reports a launch one day past the period as inactive, with medium confidence for a Power Apps only holder', () => {
    const [row] = only([holder('old', { signIn: { lastInteractive: daysAgo(2), lastNonInteractive: null, lastSuccessful: null } })], activity({ 'old@contoso.example': daysAgo(91) })).rows
    expect(row).toMatchObject({ status: 'inactive', candidate: true, confidence: 'medium', daysSincePowerAppsActivity: 91 })
    expect(row.reason).toContain('91 days')
  })

  it('treats no sign-in of any kind for longer than the period as strong evidence for a Power Apps only holder', () => {
    const [row] = only([holder('quiet', { signIn: { lastInteractive: daysAgo(200), lastNonInteractive: daysAgo(150), lastSuccessful: null } })], activity({}))
    expect(row).toMatchObject({ status: 'no-sign-in', candidate: true, confidence: 'high', daysSinceSignIn: 150 })
  })

  it('caps confidence at medium when the holder has a Power Automate license, because flows run without a sign-in', () => {
    const [row] = only(
      [holder('flow', { licenses: [license(FLOW_SKU)], signIn: { lastInteractive: daysAgo(400), lastNonInteractive: null, lastSuccessful: null } })],
      activity({}),
    )
    expect(row).toMatchObject({ status: 'no-sign-in', confidence: 'medium' })
    expect(row.reason).toContain('Power Platform admin center')
  })

  it('uses the newest of the three sign-in times, so a failed attempt can only make a user look more active', () => {
    expect(latestSignIn({ lastInteractive: daysAgo(300), lastNonInteractive: daysAgo(10), lastSuccessful: daysAgo(100) })).toBe(daysAgo(10))
    expect(latestSignIn({ lastInteractive: 'not a date', lastNonInteractive: null, lastSuccessful: null })).toBeNull()
    expect(latestSignIn(null)).toBeNull()
    const [row] = only([holder('retry', { signIn: { lastInteractive: daysAgo(300), lastNonInteractive: daysAgo(10), lastSuccessful: null } })], activity({}, 200))
    expect(row.status).toBe('no-activity-found')
  })

  it('does not call a never-signed-in account inactive when it is younger than the period', () => {
    const [row] = only(
      [holder('new', { createdDateTime: daysAgo(20), signIn: { lastInteractive: null, lastNonInteractive: null, lastSuccessful: null } })],
      activity({}, 30),
    )
    expect(row.status).toBe('insufficient-window')
    expect(row.candidate).toBe(false)
  })

  it('treats a never-signed-in account older than the period as no recent sign-in', () => {
    const [row] = only([holder('never', { signIn: { lastInteractive: null, lastNonInteractive: null, lastSuccessful: null } })], activity({}))
    expect(row).toMatchObject({ status: 'no-sign-in', signInState: 'none-recorded' })
    expect(row.reason).toContain('No sign-in is recorded')
  })

  it('flags no activity found, with low confidence, only when audit data spans the whole period', () => {
    const [covered] = only([holder('covered')], activity({}, 90))
    expect(covered).toMatchObject({ status: 'no-activity-found', candidate: true, confidence: 'low', powerAppsActivity: 'none-in-window' })

    const [short] = only([holder('short')], activity({}, 89))
    expect(short).toMatchObject({ status: 'insufficient-window', candidate: false, confidence: 'none' })
    expect(short.reason).toContain('89 days')
  })

  it('does not claim coverage when the audit store holds no Power Platform records at all', () => {
    const [row] = only([holder('empty')], activity({}, null))
    expect(row.status).toBe('insufficient-window')
  })

  it('reports unknown, never inactive, when no source can say', () => {
    const unreadable: ActivitySource = { status: 'unavailable', reason: 'permission' }
    const [recentSignIn] = only([holder('a')], unreadable)
    expect(recentSignIn).toMatchObject({ status: 'unknown', candidate: false, powerAppsActivity: 'unavailable' })

    const [noSources] = only([holder('b', { signIn: null })], unreadable, 90, { signIn: { status: 'unavailable', reason: 'license' } })
    expect(noSources).toMatchObject({ status: 'unknown', candidate: false, signInState: 'unavailable', lastSignIn: null })
  })

  it('falls back to the audit window when sign-in data is unavailable', () => {
    const [row] = only([holder('x', { signIn: null })], activity({}, 120), 90, { signIn: { status: 'unavailable', reason: 'permission' } })
    expect(row).toMatchObject({ status: 'no-activity-found', signInState: 'unavailable' })
  })

  it('flags disabled accounts as candidates with high confidence regardless of the data window, unless they launched recently', () => {
    const rows = only(
      [holder('off', { accountEnabled: false }), holder('offrecent', { accountEnabled: false })],
      activity({ 'offrecent@contoso.example': daysAgo(4) }, 10),
    ).rows
    const off = rows.find((row) => row.displayName === 'Test off')!
    expect(off).toMatchObject({ status: 'disabled-account', candidate: true, confidence: 'high' })
    expect(off.flags).toContain('disabled')
    expect(rows.find((row) => row.displayName === 'Test offrecent')).toMatchObject({ status: 'active' })
  })

  it('matches audit records to users without regard to case', () => {
    const [row] = only([holder('Mixed')], activity({ 'mixed@contoso.example': daysAgo(2) }))
    expect(row.status).toBe('active')
  })

  it('flags guests and service-like accounts without excluding them', () => {
    const rows = only(
      [holder('svc-automation', { userType: 'Guest', signIn: { lastInteractive: daysAgo(500), lastNonInteractive: null, lastSuccessful: null } })],
      activity({}),
    ).rows
    expect(rows[0].flags.sort()).toEqual(['guest', 'service-account'])
    expect(rows[0].candidate).toBe(true)
  })
})

describe('license reclamation: license source and summary', () => {
  it('summarizes direct, group, mixed, and unknown license sources', () => {
    const rows = only(
      [
        holder('direct'),
        holder('group', { licenses: [license(APPS_SKU, { source: 'group', groups: [{ id: 'g1', displayName: 'Power Apps users' }] })] }),
        holder('both', { licenses: [license(APPS_SKU, { source: 'direct-and-group' })] }),
        holder('mixed', { licenses: [license(APPS_SKU, { source: 'direct' }), license(FLOW_SKU, { source: 'group' })] }),
        holder('unknown', { licenses: [license(APPS_SKU, { source: 'unknown' })] }),
      ],
      activity({}, 200),
    ).rows
    const bySource = Object.fromEntries(rows.map((row) => [row.displayName, row.licenseSource]))
    expect(bySource).toEqual({
      'Test direct': 'direct',
      'Test group': 'group',
      'Test both': 'direct-and-group',
      'Test mixed': 'mixed',
      'Test unknown': 'unknown',
    })
  })

  it('counts seats from the tenant SKUs, candidates per SKU, and leaves cost unestimated', () => {
    const report = only(
      [
        holder('a', { signIn: { lastInteractive: daysAgo(400), lastNonInteractive: null, lastSuccessful: null } }),
        holder('b', { licenses: [license(FLOW_SKU)], signIn: { lastInteractive: daysAgo(400), lastNonInteractive: null, lastSuccessful: null } }),
        holder('c', { licenses: [license(APPS_SKU), license(FLOW_SKU)] }),
      ],
      activity({ 'c@contoso.example': daysAgo(1) }),
    )
    expect(report.summary).toMatchObject({
      premiumSeatsAssigned: 5,
      premiumHolders: 3,
      candidates: 2,
      highConfidenceCandidates: 1,
      active: 1,
      dynamicsIncludedSeats: 16,
      estimatedMonthlyCost: null,
    })
    const perSku = Object.fromEntries(report.summary.skus.map((sku) => [sku.skuPartNumber, sku.candidates]))
    expect(perSku).toEqual({ POWERAPPS_PER_USER: 1, POWERAUTOMATE_ATTENDED_RPA: 1 })
  })

  it('reports the data window, the sources, and that Power Automate runs are not measured', () => {
    const report = only([holder('a')], activity({}, 45), 90)
    expect(report.window).toMatchObject({ requestedDays: 90, powerAppsWindowDays: 45, coversRequestedPeriod: false })
    expect(report.sources).toMatchObject({
      licenses: { status: 'available' },
      signIn: { status: 'available' },
      powerAppsActivity: { status: 'available' },
      powerAutomateActivity: { status: 'not-measured' },
    })
    expect(report.asOf).toBe(NOW.toISOString())
  })

  it('marks the report incomplete when the holder list was cut short', () => {
    expect(only([holder('a')], activity({}), 90, { holdersComplete: false }).complete).toBe(false)
  })

  it('orders candidates before undetermined rows and active users last', () => {
    const report = only(
      [
        holder('active'),
        holder('short', { createdDateTime: daysAgo(10), signIn: { lastInteractive: null, lastNonInteractive: null, lastSuccessful: null } }),
        holder('gone', { signIn: { lastInteractive: daysAgo(400), lastNonInteractive: null, lastSuccessful: null } }),
      ],
      activity({ 'active@contoso.example': daysAgo(1) }, 30),
    )
    expect(report.rows.map((row) => row.status)).toEqual(['no-sign-in', 'insufficient-window', 'active'])
  })
})
