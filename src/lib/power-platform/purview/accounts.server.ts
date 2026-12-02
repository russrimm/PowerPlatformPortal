import 'server-only'

import { isDelegatedAuthRequiredError } from '@/lib/auth/errors'

import { acquireArmToken, REQUEST_TIMEOUT_MS } from './client.server'
import { type AccountsPayload, type PurviewAccountRef } from './types'
import { cleanText, isPurviewAccountName, TENANT_TARGET, toAccountRef } from './validation'

/**
 * Account discovery. The tenant endpoint is always offered; classic accounts are
 * listed read-only through Azure Resource Graph (`Microsoft.Purview/accounts`)
 * with the signed-in user's own Azure access. When that is not available the
 * page still works through the tenant endpoint or an account the user names.
 */

export const MAX_ACCOUNTS = 100
const RESOURCE_GRAPH_URL = 'https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2021-03-01'

const QUERY =
  "Resources | where type =~ 'microsoft.purview/accounts' " +
  '| project name, location, sku = tostring(sku.name), ' +
  'provisioningState = tostring(properties.provisioningState), ' +
  'publicNetworkAccess = tostring(properties.publicNetworkAccess), ' +
  'privateEndpoints = array_length(properties.privateEndpointConnections) ' +
  `| order by name asc | take ${MAX_ACCOUNTS + 1}`

export function parseAccountRows(rows: unknown): { accounts: PurviewAccountRef[]; truncated: boolean } {
  const items = Array.isArray(rows) ? rows : []
  const accounts = items.slice(0, MAX_ACCOUNTS).flatMap((item): PurviewAccountRef[] => {
    const row = item && typeof item === 'object' ? (item as Record<string, unknown>) : null
    const name = typeof row?.name === 'string' ? row.name.toLowerCase() : null
    if (!row || !name || !isPurviewAccountName(name)) return []
    const host = `${name}.purview.azure.com`
    return [{
      ...toAccountRef({ key: host, kind: 'account', name, host }, 'resource_graph'),
      location: cleanText(row.location, 40),
      sku: cleanText(row.sku, 40),
      provisioningState: cleanText(row.provisioningState, 40),
      publicNetworkAccess: cleanText(row.publicNetworkAccess, 40),
      privateEndpoints: typeof row.privateEndpoints === 'number' ? row.privateEndpoints : null,
    }]
  })
  return { accounts, truncated: items.length > MAX_ACCOUNTS }
}

export async function discoverAccounts(): Promise<AccountsPayload> {
  const generatedAt = new Date().toISOString()
  const tenant = toAccountRef(TENANT_TARGET, 'tenant')
  const withTenant = (accounts: PurviewAccountRef[], discovery: AccountsPayload['discovery']): AccountsPayload => ({
    generatedAt,
    accounts: [tenant, ...accounts],
    discovery,
  })

  let token: string
  try {
    token = await acquireArmToken()
  } catch (error) {
    if (isDelegatedAuthRequiredError(error)) {
      return withTenant([], {
        status: 'unavailable',
        note: error.consentRequired
          ? 'Azure Resource Manager consent is missing, so Purview accounts could not be listed. Use the tenant endpoint or enter an account name.'
          : 'An Azure token was not available, so Purview accounts could not be listed. Use the tenant endpoint or enter an account name.',
        truncated: false,
      })
    }
    throw error
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(RESOURCE_GRAPH_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      // An empty list means every subscription the signed-in user can read.
      body: JSON.stringify({ query: QUERY, subscriptions: [] }),
      redirect: 'manual',
      cache: 'no-store',
      signal: controller.signal,
    })
    if (response.status === 401 || response.status === 403) {
      console.warn(`[purview:accounts] Resource Graph HTTP ${response.status}`)
      return withTenant([], {
        status: 'no_access',
        note: 'Azure Resource Graph did not allow this account to list Purview accounts. Reader access to a subscription is required. Use the tenant endpoint or enter an account name.',
        truncated: false,
      })
    }
    if (!response.ok) {
      console.warn(`[purview:accounts] Resource Graph HTTP ${response.status}`)
      return withTenant([], {
        status: 'unavailable',
        note: 'Purview accounts could not be listed right now. Use the tenant endpoint or enter an account name.',
        truncated: false,
      })
    }
    const body = (await response.json()) as { data?: unknown }
    const { accounts, truncated } = parseAccountRows(body.data)
    return withTenant(accounts, {
      status: 'ok',
      note: accounts.length
        ? `Found ${accounts.length} classic Purview account${accounts.length === 1 ? '' : 's'} you can read in Azure.`
        : 'No classic Purview accounts are visible to you in Azure. The tenant endpoint is still available.',
      truncated,
    })
  } catch (error) {
    console.warn('[purview:accounts] Resource Graph request failed:', error instanceof Error ? error.name : 'error')
    return withTenant([], {
      status: 'unavailable',
      note: 'Purview accounts could not be listed right now. Use the tenant endpoint or enter an account name.',
      truncated: false,
    })
  } finally {
    clearTimeout(timer)
  }
}
