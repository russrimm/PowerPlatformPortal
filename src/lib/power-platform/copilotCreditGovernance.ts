import 'server-only'

import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { PowerPlatformLicensingError } from '@/lib/power-platform/copilotCreditAllocations'

const API_VERSION = '2024-10-01'
const LICENSING_API_BASE = 'https://api.powerplatform.com/licensing'

/**
 * These operations live on the Power Platform API host, so they need a token
 * whose audience is `https://api.powerplatform.com` — not the separate
 * `licensing.powerplatform.microsoft.com` resource, which backs the
 * undocumented `v2.0` consumption endpoint used by the drift collector. Sending
 * the wrong audience here is rejected outright.
 *
 * Reference: https://learn.microsoft.com/en-us/power-platform/admin/programmability-authentication-v2
 */
async function licensingRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await getPowerPlatformTokenForUser()
  return fetch(`${LICENSING_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  })
}

export async function getEnvironmentEntitlements(environmentId: string): Promise<unknown> {
  const response = await licensingRequest(
    `/environments/${encodeURIComponent(environmentId)}/entitlements?api-version=${API_VERSION}`
  )
  if (!response.ok) throw await upstreamError(response)
  return response.json()
}

export async function updateAgentCreditThreshold(
  environmentId: string,
  resourceId: string,
  threshold: {
    limit: number
    notificationThreshold: number
    notifyIfOverCapacity: boolean
    stopIfOverCapacity: boolean
  }
): Promise<unknown> {
  const response = await licensingRequest(
    `/environments/${encodeURIComponent(environmentId)}/entitlements/MCSMessages/resources/${encodeURIComponent(resourceId)}/threshold?api-version=${API_VERSION}`,
    {
      method: 'PUT',
      body: JSON.stringify({
        stopResource: false,
        ...threshold,
      }),
    }
  )
  if (!response.ok) throw await upstreamError(response)
  return response.json().catch(() => ({ success: true }))
}

async function upstreamError(response: Response): Promise<PowerPlatformLicensingError> {
  return new PowerPlatformLicensingError(response.status, await response.text().catch(() => ''))
}
