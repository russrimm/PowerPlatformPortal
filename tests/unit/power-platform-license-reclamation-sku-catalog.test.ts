import { describe, expect, it } from 'vitest'

import {
  RECLAIMABLE_TIERS,
  classifySku,
  isReclaimableTier,
  listCatalogEntries,
} from '@/lib/power-platform/license-reclamation/sku-catalog'

describe('Power Platform license SKU catalog', () => {
  it('classifies Power Automate Premium (the attended RPA SKU) as a reclaimable per-user license', () => {
    const result = classifySku({
      skuId: 'EDA1941C-3C4F-4995-B5EB-E85A42175AB9',
      skuPartNumber: 'ANY_RENAMED_PART_NUMBER',
    })
    expect(result).toMatchObject({
      tier: 'premium-per-user',
      family: 'power-automate',
      productName: 'Power Automate Premium',
      basis: 'catalog',
    })
  })

  it('matches by part number, ignoring case, when the GUID is not in the catalog', () => {
    expect(classifySku({ skuId: '00000000-0000-0000-0000-000000000000', skuPartNumber: 'powerapps_per_user' })).toMatchObject({
      tier: 'premium-per-user',
      family: 'power-apps',
    })
  })

  it('treats per-app and per-flow plans as reclaimable tiers', () => {
    expect(classifySku({ skuId: 'b4d7b828-e8dc-4518-91f9-e123ae48440d', skuPartNumber: 'POWERAPPS_PER_APP_NEW' })?.tier).toBe('premium-per-app')
    expect(classifySku({ skuId: 'b3a42176-0a8c-4c3f-ba4e-f2b37fe5be6b', skuPartNumber: 'FLOW_BUSINESS_PROCESS' })?.tier).toBe('premium-per-flow')
    expect(classifySku({ skuId: '253ce8d3-6122-4240-8b04-f434a8fa831f', skuPartNumber: 'Power_Automate_per_process' })?.tier).toBe('premium-per-flow')
  })

  it('never treats developer, free, trial, or add-on SKUs as reclaimable', () => {
    for (const partNumber of ['POWERAPPS_DEV', 'FLOW_FREE', 'POWERAPPS_VIRAL', 'POWERAUTOMATE_UNATTENDED_RPA', 'POWERAPPS_PORTALS_PAGEVIEW']) {
      const entry = listCatalogEntries().find((candidate) => candidate.skuPartNumber === partNumber)
      expect(entry, partNumber).toBeDefined()
      expect(isReclaimableTier(entry!.tier), partNumber).toBe(false)
    }
  })

  it('keeps Dynamics 365 bundles out of the reclaimable set and decides by their service plans', () => {
    const result = classifySku({
      skuId: '11111111-1111-1111-1111-111111111111',
      skuPartNumber: 'Dynamics_365_Finance_Premium',
      servicePlans: [{ servicePlanName: 'POWERAPPS_DYN_APPS' }, { servicePlanName: 'FLOW_DYN_APPS' }, { servicePlanName: 'DYN365_FINANCE' }],
    })
    expect(result).toMatchObject({ tier: 'dynamics-included', family: 'both', basis: 'service-plan' })
    expect(isReclaimableTier(result!.tier)).toBe(false)
  })

  it('lets the Dynamics rule win over an embedded per-user plan so a bundle is never offered for reclamation', () => {
    const result = classifySku({
      skuId: '22222222-2222-2222-2222-222222222222',
      skuPartNumber: 'Dynamics_365_and_Power_Platform_multi_app_demo',
      servicePlans: [{ servicePlanName: 'POWERAPPS_PER_USER' }, { servicePlanName: 'POWERAPPS_DYN_APPS' }],
    })
    expect(result?.tier).toBe('dynamics-included')
  })

  it('classifies an uncatalogued SKU that carries a per-user premium plan, and says it did so by service plan', () => {
    const result = classifySku({
      skuId: '33333333-3333-3333-3333-333333333333',
      skuPartNumber: 'FUTURE_POWER_APPS_PREMIUM',
      servicePlans: [{ servicePlanName: 'POWERAPPS_PER_USER' }, { servicePlanName: 'DATAVERSE_FOR_POWERAPPS' }],
    })
    expect(result).toMatchObject({ tier: 'premium-per-user', family: 'power-apps', basis: 'service-plan' })
  })

  it('classifies Microsoft 365 seeded rights as standard and ignores unrelated SKUs', () => {
    expect(
      classifySku({
        skuId: '44444444-4444-4444-4444-444444444444',
        skuPartNumber: 'SPE_E5',
        servicePlans: [{ servicePlanName: 'POWERAPPS_O365_P3' }, { servicePlanName: 'FLOW_O365_P3' }],
      })?.tier,
    ).toBe('standard-included')
    expect(
      classifySku({
        skuId: '55555555-5555-5555-5555-555555555555',
        skuPartNumber: 'MCOEV',
        servicePlans: [{ servicePlanName: 'MCOEV' }],
      }),
    ).toBeNull()
    expect(classifySku({ skuId: '66666666-6666-6666-6666-666666666666', skuPartNumber: 'UNKNOWN', servicePlans: null })).toBeNull()
  })

  it('has unique, well-formed identifiers and only classifies reclaimable tiers it names', () => {
    const entries = listCatalogEntries()
    const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    expect(new Set(entries.map((entry) => entry.skuId)).size).toBe(entries.length)
    expect(new Set(entries.map((entry) => entry.skuPartNumber.toLowerCase())).size).toBe(entries.length)
    for (const entry of entries) expect(entry.skuId, entry.skuPartNumber).toMatch(guid)
    expect([...RECLAIMABLE_TIERS].sort()).toEqual(['premium-per-app', 'premium-per-flow', 'premium-per-user'])
  })
})
