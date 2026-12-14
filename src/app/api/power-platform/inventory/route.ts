import { NextRequest, NextResponse } from 'next/server'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { INVENTORY_QUERY_URL } from '@/lib/power-platform-inventory-api'
import { toClientError } from '@/lib/api-errors'
import { createScopedMemoryCache, scopeCacheKey } from '@/lib/cache'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { InventoryEnvironmentBodySchema } from '@/lib/schemas/power-platform-writes'
import { countPowerApps } from '@/lib/power-platform/powerAppsInventory.server'
import { summarizeInventoryCounts } from '@/lib/power-platform/inventoryCounts'

// Non-app types in the summary. Power Apps of every type are counted separately (see countPowerApps).
// Power Pages sites are `microsoft.powerpages/sites`; the older `microsoft.powerapps/powerpages`
// is not an inventory resource type and always counted zero.
const NON_APP_SUMMARY_TYPES = [
  "'microsoft.powerautomate/cloudflows'",
  "'microsoft.copilotstudio/agents'",
  "'microsoft.powerplatform/chatbots'",
  "'microsoft.powerpages/sites'",
]

/**
 * Power Platform Inventory API endpoint
 * GET: Fetches tenant-wide inventory summary
 * POST: Fetches resource counts for a specific environment
 * Uses DELEGATED authentication (user context) - requires user to have Power Platform admin rights
 * @see https://learn.microsoft.com/en-us/rest/api/power-platform/resourcequery/resources/query-resources
 */

// Per-process cache for inventory data, scoped to the caller and tenant
const CACHE_TTL_MS = 5 * 60 * 1000 // 5 minutes
const inventoryCache = createScopedMemoryCache<unknown>(CACHE_TTL_MS, 50)

function extractSupportDetails(errorText: string): { timestamp?: string; correlationId?: string } {
  const result: { timestamp?: string; correlationId?: string } = {}
  if (!errorText) return result

  const timestampMatch = errorText.match(/timestamp\s*=\s*([^,"}]+)/i)
  const correlationMatch = errorText.match(/correlationId\s*=\s*([a-f0-9-]+)/i)

  if (timestampMatch?.[1]) result.timestamp = timestampMatch[1].trim()
  if (correlationMatch?.[1]) result.correlationId = correlationMatch[1].trim()
  return result
}

function buildAccessDeniedPayload(errorText: string, operation: 'GET' | 'POST', environmentId?: string) {
  const support = extractSupportDetails(errorText)

  return {
    error: 'Access denied to Power Platform Inventory API',
    message:
      'Your session is authenticated but does not currently have permission to run tenant inventory Resource Query. Re-activate Power Platform admin role (PIM), then sign out/in to refresh claims.',
    operation,
    environmentId,
    requiresAdminRole: true,
    helpText:
      'Required role is typically Power Platform Administrator (or equivalent tenant-level admin scope for Resource Query).',
    support,
  }
}

async function fetchEnvironmentFallbackRows(token: string): Promise<{ rows: any[]; totalEnvironments: number }> {
  const envUrl = 'https://api.powerplatform.com/environmentmanagement/environments?api-version=2024-10-01'
  const response = await fetchWithRetry(envUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  })

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`Environment fallback failed (${response.status}): ${text}`)
  }

  const json = await response.json().catch(() => ({}))
  const environments = Array.isArray(json?.value) ? json.value : []
  const rows = environments
    .map((env: any) => {
      const envId = String(env?.name || env?.id || '').toLowerCase().trim()
      if (!envId) return null
      return {
        type: 'microsoft.powerapps/environments',
        envId,
        resourceCount: 1,
        source: 'environmentmanagement_fallback',
      }
    })
    .filter(Boolean)

  return { rows, totalEnvironments: environments.length }
}

/**
 * Helper function to execute API call with exponential backoff retry
 */
async function fetchWithRetry(
  url: string,
  options: RequestInit,
  maxRetries = 3
): Promise<Response> {
  let lastError: Error | null = null
  
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(url, options)
      
      // If rate limited, wait and retry
      if (response.status === 429) {
        if (attempt === maxRetries) {
          return response // Return 429 on final attempt
        }
        
        // Check for Retry-After header
        const retryAfter = response.headers.get('Retry-After')
        const waitTime = retryAfter
          ? parseInt(retryAfter) * 1000 // Retry-After is in seconds
          : Math.pow(2, attempt) * 1000 // Exponential backoff: 1s, 2s, 4s
        
        console.warn(
          `[Inventory API] Rate limited (429), retrying after ${waitTime}ms (attempt ${attempt + 1}/${maxRetries})`
        )
        
        await new Promise(resolve => setTimeout(resolve, waitTime))
        continue
      }
      
      return response
    } catch (error) {
      lastError = error instanceof Error ? error : new Error('Unknown error')
      
      if (attempt === maxRetries) {
        throw lastError
      }
      
      // Exponential backoff for network errors
      const waitTime = Math.pow(2, attempt) * 1000
      console.warn(
        `[Inventory API] Network error, retrying after ${waitTime}ms (attempt ${attempt + 1}/${maxRetries})`
      )
      await new Promise(resolve => setTimeout(resolve, waitTime))
    }
  }
  
  throw lastError || new Error('Max retries exceeded')
}

/**
 * GET /api/power-platform/inventory
 * Fetches tenant-wide Power Platform resource inventory
 */
export async function GET(_request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  try {
    // Get Power Platform delegated token
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const token = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken
    })

    // Check cache first
    const cacheKey = scopeCacheKey('pp:tenant-inventory', session)
    const cached = inventoryCache.get(cacheKey)
    if (cached !== undefined) {
      return NextResponse.json(cached)
    }

    // Build query for tenant-wide summary - using KQL query structure
    // https://learn.microsoft.com/en-us/rest/api/power-platform/resourcequery/resources/query-resources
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
          FieldName: 'type',
          Operator: 'in~',
          Values: NON_APP_SUMMARY_TYPES,
        },
        {
          $type: 'summarize',
          SummarizeClauseExpression: {
            OperatorName: 'count',
            OperatorFieldName: 'resourceCount',
            FieldList: ['type', 'envId'],
          },
        },
      ],
      Options: {
        Top: 5000,
        Skip: 0,
      },
    }

    const response = await fetchWithRetry(INVENTORY_QUERY_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(query),
    })

    if (!response.ok) {
      const errorText = await response.text()
      console.error('[Inventory API GET] Error response:', {
        status: response.status,
        statusText: response.statusText,
        body: errorText,
      })
      
      // If rate limited after retries, return helpful error
      if (response.status === 429) {
        return NextResponse.json(
          {
            error: 'Rate limit exceeded',
            message: 'The Power Platform API is temporarily rate-limiting requests. Please wait a moment and try again.',
            retryAfter: response.headers.get('Retry-After') || '60',
          },
          { status: 429 }
        )
      }

      if (response.status === 403) {
        const accessDenied = buildAccessDeniedPayload(errorText, 'GET')

        // Tenant-wide inventory can fail with 403 when Resource Query permissions are restricted.
        // Fall back to environment list so UI still renders partial inventory context.
        try {
          const fallback = await fetchEnvironmentFallbackRows(token)
          const fallbackPayload = {
            value: fallback.rows,
            data: fallback.rows,
            partial: true,
            fallbackUsed: 'environmentmanagement-environments',
            warning:
              'Tenant resource inventory is partially available: Resource Query access is denied, using environment list fallback.',
            totalEnvironments: fallback.totalEnvironments,
            accessDenied,
            appTypeStatus: {
              id: 'counts', resourceType: 'microsoft.powerapps/*', label: 'Power Apps (all types)',
              kinds: ['canvas', 'model-driven', 'code', 'managed', 'app-builder', 'other'],
              status: 'unavailable', count: 0, truncated: false, reason: 'access_denied',
            },
          }

          inventoryCache.set(cacheKey, fallbackPayload)

          return NextResponse.json(fallbackPayload)
        } catch (fallbackError) {
          console.error('[Inventory API GET] Environment fallback failed:', fallbackError)
          return NextResponse.json(
            {
              ...accessDenied,
              details: errorText,
              fallbackError: 'Environment fallback unavailable',
              status: response.status,
            },
            { status: response.status }
          )
        }
      }
      
      return NextResponse.json(
        {
          error: 'Failed to query inventory',
          message: 'Power Platform API returned an error. You may need Power Platform Administrator permissions.',
          details: errorText,
          status: response.status,
        },
        { status: response.status }
      )
    }

    const data = await response.json()
    const apps = await countPowerApps({ token })
    const rows = [...(Array.isArray(data?.data) ? data.data : []), ...apps.rows]
    const payload = {
      ...data,
      data: rows,
      counts: summarizeInventoryCounts(rows),
      appTypeStatus: apps.status,
      // A failed or capped app query is reported, never shown as zero apps.
      ...(apps.status.status === 'ok' && !apps.status.truncated ? {} : {
        partial: true,
        warning: apps.status.status === 'ok'
          ? 'Power Apps counts reached the page cap, so totals may be understated.'
          : 'Power Apps counts are unavailable (the app inventory query failed), so app totals are not shown as zero.',
      }),
    }

    // Cache only a complete result so a failed app query is retried on the next request.
    if (!payload.partial) inventoryCache.set(cacheKey, payload)

    return NextResponse.json(payload)
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to query Power Platform inventory',
      logPrefix: 'Inventory API GET',
    })
  }
}

/**
 * POST /api/power-platform/inventory
 * Fetches resource counts for a specific environment
 */
export async function POST(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  try {
    const parsedBody = InventoryEnvironmentBodySchema.safeParse(await request.json().catch(() => null))
    if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)
    const { environmentId } = parsedBody.data

    // Get Power Platform delegated token
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const token = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken
    })

    // Normalize environment ID (ensure lowercase and no extra characters)
    const normalizedEnvId = environmentId.toLowerCase().trim()

    // Check cache first
    const cacheKey = scopeCacheKey('pp:env-inventory', session, { environmentId: normalizedEnvId })
    const cached = inventoryCache.get(cacheKey)
    if (cached !== undefined) {
      return NextResponse.json(cached)
    }

    // Build query to count resources by type for a specific environment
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
          Operator: 'in~',
          Values: NON_APP_SUMMARY_TYPES,
        },
        {
          $type: 'summarize',
          SummarizeClauseExpression: {
            OperatorName: 'count',
            OperatorFieldName: 'resourceCount',
            FieldList: ['type'],
          },
        },
      ],
      Options: {
        Top: 100,
        Skip: 0,
      },
    }

    const response = await fetchWithRetry(INVENTORY_QUERY_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(query),
    })

    if (!response.ok) {
      const errorText = await response.text()
      console.error(`[Inventory API POST] Error for ${normalizedEnvId}:`, {
        status: response.status,
        body: errorText,
      })

      if (response.status === 429) {
        return NextResponse.json(
          {
            error: 'Rate limit exceeded',
            retryAfter: response.headers.get('Retry-After') || '60',
          },
          { status: 429 }
        )
      }

      if (response.status === 403) {
        return NextResponse.json(
          {
            ...buildAccessDeniedPayload(errorText, 'POST', normalizedEnvId),
            details: errorText,
          },
          { status: 403 }
        )
      }

      return NextResponse.json(
        {
          error: 'Failed to query inventory',
          details: errorText,
        },
        { status: response.status }
      )
    }

    const data = await response.json()
    const results = data.value || []
    const apps = await countPowerApps({ token, environmentId: normalizedEnvId })

    // Transform results into counts object. Apps of every type come from the dedicated app query.
    const counts = summarizeInventoryCounts([...results, ...apps.rows])

    const result = {
      success: true,
      environmentId: normalizedEnvId,
      counts,
      appTypeStatus: apps.status,
      ...(apps.status.status === 'ok' && !apps.status.truncated ? {} : { partial: true }),
    }

    // Cache only a complete result so a failed app query is retried on the next request.
    if (!result.partial) inventoryCache.set(cacheKey, result)

    return NextResponse.json(result)
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to query Power Platform inventory',
      logPrefix: 'Inventory API POST',
    })
  }
}
