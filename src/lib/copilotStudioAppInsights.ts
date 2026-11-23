import 'server-only'

import { getServerTokens } from '@/lib/getServerToken'
import { getAzureTokenForUser, getBapTokenForUser } from '@/lib/graphClient'
import { getPvaDelegatedToken } from '@/lib/ppToken'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { verifyAuth } from '@/lib/api-auth'
import { fetchWithTimeout } from '@/lib/fetchWithTimeout'
import { requireAccountTenantId } from '@/lib/accountTenant'

const GENERIC_PVA_HOST = 'powerva.microsoft.com'

interface BapEnvProperties {
  tenantId?: string
  runtimeEndpoints?: {
    'microsoft.PowerVirtualAgents'?: string
  }
}

export interface AppInsightsConfig {
  environmentId: string
  botId: string
  appInsightsConnectionString: string
  includeSensitiveInformation: boolean
  includeActivities: boolean
  includeActions: boolean
  networkIsolation: string
  errors?: string
}

export function parseAppInsightsConnectionString(connectionString: string): { instrumentationKey?: string; applicationId?: string } {
  const parts: Record<string, string> = {}
  for (const segment of connectionString.split(';')) {
    const eqIdx = segment.indexOf('=')
    if (eqIdx < 0) continue
    const key = segment.slice(0, eqIdx).trim()
    const value = segment.slice(eqIdx + 1).trim()
    parts[key.toLowerCase()] = value
  }
  return {
    instrumentationKey: parts['instrumentationkey'],
    applicationId: parts['applicationid'],
  }
}

interface ResourceGraphResponse<T> {
  data?: T[]
}

interface AppInsightsResourceGraphRow {
  id?: string
  name?: string
  resourceGroup?: string
  subscriptionId?: string
  appId?: string
}

function escapeKustoString(value: string): string {
  return value.replace(/'/g, "''")
}

export interface AppInsightsResource {
  id: string
  name: string
  resourceGroup: string
  subscriptionId: string
  appId: string
}

export async function resolveAppInsightsResourceFromInstrumentationKey(instrumentationKey: string): Promise<AppInsightsResource> {
  const normalizedInstrumentationKey = instrumentationKey.trim().toLowerCase()
  if (!normalizedInstrumentationKey) throw new Error('Missing Application Insights instrumentation key')

  // Delegated token, so resource-graph visibility varies per signed-in user's RBAC.
  const session = await verifyAuth()
  const result = await cache10min(
    scopeCacheKey(`azure:application-insights-resource-by-ikey:${normalizedInstrumentationKey}`, session),
    async () => {
      const token = await getAzureTokenForUser()
          const response = await fetchWithTimeout(
        'https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2021-03-01',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            query: `
              Resources
              | where type =~ 'microsoft.insights/components'
              | where tostring(properties.InstrumentationKey) =~ '${escapeKustoString(normalizedInstrumentationKey)}'
              | project id, name, resourceGroup, subscriptionId, appId = tostring(properties.AppId)
              | take 1
            `,
            subscriptions: [],
          }),
        }
      )

      const text = await response.text()
      if (!response.ok) {
        throw new Error(`Application Insights resource lookup failed (${response.status}): ${text}`)
      }

      let payload: ResourceGraphResponse<AppInsightsResourceGraphRow>
      try {
        payload = JSON.parse(text) as ResourceGraphResponse<AppInsightsResourceGraphRow>
      } catch {
        throw new Error(`Application Insights resource lookup returned invalid JSON: ${text}`)
      }

      const row = payload.data?.[0]
      if (!row?.appId || !row.id || !row.name || !row.resourceGroup || !row.subscriptionId) {
        throw new Error(
          'Could not resolve the Application Insights resource from the connection string instrumentation key. ' +
          'Confirm the portal service principal can read the Application Insights resource through Azure Resource Graph.'
        )
      }

      return {
        id: row.id,
        name: row.name,
        resourceGroup: row.resourceGroup,
        subscriptionId: row.subscriptionId,
        appId: row.appId,
      } satisfies AppInsightsResource
    }
  )

  return result as AppInsightsResource
}

export async function resolveAppInsightsApplicationIdFromInstrumentationKey(instrumentationKey: string): Promise<string> {
  const resource = await resolveAppInsightsResourceFromInstrumentationKey(instrumentationKey)
  return resource.appId
}

/**
 * Resolve the full ARM resource ID for an Application Insights component from its
 * *Application ID* GUID (the value on the API Access blade, and what
 * `api.applicationinsights.io/v1/apps/{appId}` was keyed on).
 *
 * Needed because Azure Monitor's resource-centric log queries address a component
 * by ARM resource ID, not by Application ID. Mirrors
 * {@link resolveAppInsightsResourceFromInstrumentationKey}, including its
 * 10-minute cache — the mapping is effectively immutable, so this costs one
 * Resource Graph call per component per 10 minutes.
 */
export async function resolveAppInsightsResourceFromAppId(appId: string): Promise<AppInsightsResource> {
  const normalizedAppId = appId.trim().toLowerCase()
  if (!normalizedAppId) throw new Error('Missing Application Insights application ID')

  // Delegated token, so resource-graph visibility varies per signed-in user's RBAC.
  const session = await verifyAuth()
  const result = await cache10min(
    scopeCacheKey(`azure:application-insights-resource-by-appid:${normalizedAppId}`, session),
    async () => {
      const token = await getAzureTokenForUser()
          const response = await fetchWithTimeout(
        'https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2021-03-01',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            query: `
              Resources
              | where type =~ 'microsoft.insights/components'
              | where tostring(properties.AppId) =~ '${escapeKustoString(normalizedAppId)}'
              | project id, name, resourceGroup, subscriptionId, appId = tostring(properties.AppId)
              | take 1
            `,
            subscriptions: [],
          }),
        }
      )

      const text = await response.text()
      if (!response.ok) {
        throw new Error(`Application Insights resource lookup failed (${response.status}): ${text}`)
      }

      let payload: ResourceGraphResponse<AppInsightsResourceGraphRow>
      try {
        payload = JSON.parse(text) as ResourceGraphResponse<AppInsightsResourceGraphRow>
      } catch {
        throw new Error(`Application Insights resource lookup returned invalid JSON: ${text}`)
      }

      const row = payload.data?.[0]
      if (!row?.appId || !row.id || !row.name || !row.resourceGroup || !row.subscriptionId) {
        throw new Error(
          `Could not resolve an Application Insights resource for application ID ${normalizedAppId}. ` +
          'Confirm the signed-in user can read the Application Insights resource through Azure Resource Graph.'
        )
      }

      return {
        id: row.id,
        name: row.name,
        resourceGroup: row.resourceGroup,
        subscriptionId: row.subscriptionId,
        appId: row.appId,
      } satisfies AppInsightsResource
    }
  )

  return result as AppInsightsResource
}

export async function getCopilotStudioEnvInfo(environmentId: string): Promise<{ tenantId: string; pvaHost: string }> {
  // Delegated BAP token, so environment visibility varies per signed-in user's RBAC.
  const session = await verifyAuth()
  return cache10min(
    scopeCacheKey(`powerplatform:copilot-studio-env-info:${environmentId}`, session),
    async () => {
      const token = await getBapTokenForUser()
      let data: { properties?: BapEnvProperties } | null = null

      const nonAdminRes = await fetchWithTimeout(
        `https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/${environmentId}?api-version=2021-04-01`,
        { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }
      )
      if (nonAdminRes.ok) {
        const nonAdminData = await nonAdminRes.json() as { properties?: BapEnvProperties }
        const pvaEndpoint = nonAdminData?.properties?.runtimeEndpoints?.['microsoft.PowerVirtualAgents']
        if (pvaEndpoint && !pvaEndpoint.includes(GENERIC_PVA_HOST)) {
          data = nonAdminData
        }
      }

      if (!data) {
        const adminRes = await fetchWithTimeout(
          `https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/${environmentId}?api-version=2021-04-01`,
          { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }
        )
        if (!adminRes.ok) {
          throw new Error(
            `BAP environment lookup failed (${adminRes.status}). ` +
            'The service principal may need the Power Platform Administrator role.'
          )
        }
        data = await adminRes.json() as { properties?: BapEnvProperties }
      }

      const tenantId = await requireAccountTenantId()
      if (data?.properties?.tenantId && data.properties.tenantId.toLowerCase() !== tenantId) {
        throw new Error('Environment organization does not match the signed-in account')
      }
      if (!tenantId) throw new Error('Could not determine AAD tenant ID for environment')

      const pvaEndpoint = data?.properties?.runtimeEndpoints?.['microsoft.PowerVirtualAgents']
      if (!pvaEndpoint || pvaEndpoint.includes(GENERIC_PVA_HOST)) {
        throw new Error(
          `The BAP API returned the generic PVA endpoint for environment ${environmentId}. ` +
          'Assign the service principal the Power Platform Administrator role to get the regional endpoint.'
        )
      }

      const url = new URL(pvaEndpoint)
      return { tenantId, pvaHost: url.host }
    }
  )
}

export async function getCopilotStudioPvaToken(): Promise<string> {
  const { accessToken, idToken, refreshToken } = await getServerTokens()
  return getPvaDelegatedToken({ userAccessToken: accessToken, userIdToken: idToken, refreshToken })
}

export async function fetchCopilotStudioAppInsightsConfig(
  environmentId: string,
  botId: string
): Promise<AppInsightsConfig> {
  const { pvaHost, tenantId } = await getCopilotStudioEnvInfo(environmentId)
  const pvaToken = await getCopilotStudioPvaToken()
  const apiUrl = `https://${pvaHost}/api/botmanagement/2022-01-15/environments/${environmentId}/bots/${botId}/applicationinsightsconfiguration`

  const res = await fetchWithTimeout(apiUrl, {
    headers: {
      Authorization: `Bearer ${pvaToken}`,
      Accept: 'application/json',
      // The regional Copilot Studio gateway routes by tenant via the CCI header.
      // Ref: microsoft/terraform-provider-power-platform
      //   internal/services/copilot_studio_application_insights/api_copilot_studio_application_insights.go
      'x-cci-tenantid': tenantId,
    },
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`PVA API error (${res.status}): ${text}`)
  }

  const config = await res.json() as AppInsightsConfig
  if (config.errors) throw new Error(config.errors)
  return config
}