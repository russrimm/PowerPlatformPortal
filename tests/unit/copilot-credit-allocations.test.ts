import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/graphClient', () => ({ getPowerPlatformTokenForUser: async () => 'test-pp-token' }))

import {
  COPILOT_CREDITS_ENTITLEMENT_ID,
  getCopilotCreditAllocation,
  getCopilotCreditAvailability,
  PowerPlatformLicensingError,
} from '@/lib/power-platform/copilotCreditAllocations'

const ENV_A = '00000000-0000-4000-8000-0000000000a1'

function stubLicensing(handlers: { allocations?: () => Response; reserved?: () => Response; availability?: () => Response }) {
  const urls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = decodeURIComponent(String(input)).replaceAll('+', ' ')
    urls.push(url)
    if (url.includes('/allocationsByEnvironment/')) return (handlers.allocations ?? (() => Response.json({})))()
    if (url.includes('/allocationsV2/entitlements/reserved')) return (handlers.reserved ?? (() => Response.json({})))()
    if (url.includes('/allocationsV2/availability')) return (handlers.availability ?? (() => Response.json({})))()
    return new Response('', { status: 404 })
  }))
  return urls
}

describe('Copilot Credit allocation view', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('always scopes the availability read to the Copilot Credits entitlement, which the service requires', async () => {
    const urls = stubLicensing({
      availability: () => Response.json({ entitlementAllocationsAvailable: [{ entitlementId: COPILOT_CREDITS_ENTITLEMENT_ID, availableQuantity: 900, unit: 'Credits' }] }),
    })

    const tenantWide = await getCopilotCreditAvailability()

    expect(urls[0]).toContain(`$filter=EntitlementId in ('${COPILOT_CREDITS_ENTITLEMENT_ID}')`)
    expect(urls[0]).not.toContain('environmentId')
    expect(tenantWide[0]).toMatchObject({ entitlementId: COPILOT_CREDITS_ENTITLEMENT_ID, availableQuantity: 900 })

    await getCopilotCreditAvailability(ENV_A)
    expect(urls[1]).toContain(`environmentId eq '${ENV_A}' and EntitlementId in`)
  })

  it('reports the environment\u2019s own allocation, never the tenant-wide reserved total', async () => {
    stubLicensing({
      allocations: () => Response.json({ currencyAllocations: [{ currencyType: COPILOT_CREDITS_ENTITLEMENT_ID, allocated: 250, autoAllocated: 40 }] }),
      reserved: () => Response.json({ value: [{ entitlementId: COPILOT_CREDITS_ENTITLEMENT_ID, reserved: { quantity: 10_000, unit: 'Credits' } }] }),
      availability: () => Response.json({ entitlementAllocationsAvailable: [{ entitlementId: COPILOT_CREDITS_ENTITLEMENT_ID, availableQuantity: 700, unit: 'Credits' }] }),
    })

    const view = await getCopilotCreditAllocation(ENV_A)

    expect(view).toMatchObject({ allocated: 250, autoAllocated: 40, tenantReserved: 10_000, available: 700 })
  })

  it('treats an environment with no Copilot Credits entry as having nothing allocated', async () => {
    stubLicensing({ allocations: () => Response.json({ currencyAllocations: [] }) })

    expect(await getCopilotCreditAllocation(ENV_A)).toMatchObject({ allocated: 0, autoAllocated: null, enforcementRulesFromUpstream: false })
  })

  it('degrades when the tenant reserved or availability reads fail, but fails when the allocation read fails', async () => {
    stubLicensing({
      allocations: () => Response.json({ currencyAllocations: [{ currencyType: COPILOT_CREDITS_ENTITLEMENT_ID, allocated: 5 }] }),
      reserved: () => new Response('', { status: 500 }),
      availability: () => new Response('', { status: 500 }),
    })
    expect(await getCopilotCreditAllocation(ENV_A)).toMatchObject({ allocated: 5, tenantReserved: null, available: null })

    stubLicensing({ allocations: () => new Response('private upstream text', { status: 403 }) })
    await expect(getCopilotCreditAllocation(ENV_A)).rejects.toBeInstanceOf(PowerPlatformLicensingError)
  })
})
