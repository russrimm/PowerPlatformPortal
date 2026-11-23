import type { NextRequest } from 'next/server'
/**
 * Model-Driven Apps route
 * Queries the Power Platform Inventory API (Azure Resource Graph) for model-driven apps
 * in a specific environment.
 *
 * API reference: https://learn.microsoft.com/en-us/power-platform/admin/inventory-api
 * Resource type: microsoft.powerapps/modeldrivenapps
 */
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, generateCacheKey, scopeCacheKey } from '@/lib/cache'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { INVENTORY_QUERY_URL } from '@/lib/power-platform-inventory-api'
import { toClientError } from '@/lib/api-errors'

interface InventoryApiError extends Error {
  status?: number
}

interface InventoryApiResponse {
  data?: InventoryResourceRow[]
  value?: InventoryResourceRow[]
  totalRecords?: number
  error?: {
    message?: string
  }
  message?: string
}

interface InventoryResourceRow {
  name?: string
  properties?: {
    displayName?: string
    createdAt?: string
    modifiedAt?: string
    isManaged?: boolean
    ownerId?: string
    lastModifiedBy?: string
    modifiedBy?: string
    modifiedById?: string
  }
}

interface NormalizedModelDrivenApp {
  id: string | undefined
  name: string | undefined
  type: 'microsoft.dynamics/modeldrivenapps'
  properties: {
    displayName: string
    createdTime?: string
    lastModifiedTime?: string
    isManaged?: boolean
    owner?: { id: string }
    lastModifiedById?: string
  }
  _raw: InventoryResourceRow
}

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { searchParams } = new URL(req.url)
  const environmentId = searchParams.get('environmentId')

  if (!environmentId) {
    return Response.json({ error: 'Missing environmentId parameter' }, { status: 400 })
  }

  try {
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken,
    })

    if (!ppToken) {
      return Response.json(
        { error: 'Failed to obtain Power Platform token', requiresAuth: true },
        { status: 401 }
      )
    }

    const normalizedEnvId = environmentId.toLowerCase().trim()
    const cacheKey = scopeCacheKey(generateCacheKey('power-platform:model-driven-apps', { environmentId: normalizedEnvId }), session)

    const data = await cache10min(cacheKey, async () => {
      const query = {
        TableName: 'PowerPlatformResources',
        Clauses: [
          {
            $type: 'extend',
            FieldName: 'envId',
            Expression: 'tolower(tostring(properties.environmentId))',
          },
          {
            $type: 'where',
            FieldName: 'envId',
            Operator: '==',
            Values: [`'${normalizedEnvId}'`],
          },
          {
            $type: 'where',
            FieldName: 'type',
            Operator: '==',
            Values: ["'microsoft.powerapps/modeldrivenapps'"],
          },
        ],
        Options: {
          Top: 1000,
          Skip: 0,
        },
      }

      const res = await fetch(INVENTORY_QUERY_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ppToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(query),
      })

      const json = await res.json().catch(() => ({})) as InventoryApiResponse

      if (!res.ok) {
        const err = new Error(json?.error?.message || json?.message || `Inventory API error (${res.status})`) as InventoryApiError
        err.status = res.status
        throw err
      }

      // Normalize inventory rows to match the AppsModal interface
      const rows: InventoryResourceRow[] = Array.isArray(json?.data) ? json.data : (Array.isArray(json?.value) ? json.value : [])
      const normalized = rows
        .map((item): NormalizedModelDrivenApp => ({
          id: item.name,
          name: item.name,
          type: 'microsoft.dynamics/modeldrivenapps',
          properties: {
            displayName: item.properties?.displayName || item.name || '',
            createdTime: item.properties?.createdAt || undefined,
            lastModifiedTime: item.properties?.modifiedAt || undefined,
            isManaged: item.properties?.isManaged,
            owner: item.properties?.ownerId ? { id: item.properties.ownerId } : undefined,
            lastModifiedById:
              item.properties?.lastModifiedBy ||
              item.properties?.modifiedBy ||
              item.properties?.modifiedById ||
              undefined,
          },
          _raw: item,
        }))
        .sort((a: NormalizedModelDrivenApp, b: NormalizedModelDrivenApp) => (a.properties.displayName || '').localeCompare(b.properties.displayName || ''))

      return { value: normalized, totalRecords: json.totalRecords }
    })

    return Response.json(data)
  } catch (e) {
    console.error('[Model-Driven Apps] Error:', e)
    return toClientError(e, { fallback: "Request failed" })
  }
}
