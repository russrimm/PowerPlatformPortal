import "server-only"

import { getBapTokenForUser } from '@/lib/graphClient'

const BAP_API_BASE = 'https://api.bap.microsoft.com'
const BAP_API_VERSION = '2021-04-01'

export function normalizeDataverseWebApiBase(instanceUrl: string): string {
  let cleaned = String(instanceUrl).replace(/\/+$/, '')
  if (!/^https:\/\//i.test(cleaned)) {
    throw new Error('Invalid Dataverse instance URL (must start with https://)')
  }

  // Dataverse Web API commonly uses *.api.crm.dynamics.com
  if (!cleaned.includes('.api.') && cleaned.includes('.crm.dynamics.com')) {
    cleaned = cleaned.replace('.crm.dynamics.com', '.api.crm.dynamics.com')
  }

  return cleaned
}

export async function getEnvironmentInstanceUrl(environmentId: string): Promise<string | null> {
  const token = await getBapTokenForUser()
  const url = `${BAP_API_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/${encodeURIComponent(
    environmentId
  )}?api-version=${BAP_API_VERSION}&$expand=properties.linkedEnvironmentMetadata`

  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  })

  if (!response.ok) {
    const text = await response.text()
    throw new Error(`Failed to fetch environment details (${response.status}): ${text}`)
  }

  const json = (await response.json()) as any
  const instanceUrl = json?.properties?.linkedEnvironmentMetadata?.instanceUrl
  return typeof instanceUrl === 'string' && instanceUrl.length > 0 ? instanceUrl : null
}
