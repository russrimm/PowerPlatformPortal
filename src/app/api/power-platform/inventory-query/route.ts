import type { NextRequest } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getPowerPlatformTokenForUser } from '@/lib/graphClient'
import { INVENTORY_QUERY_URL } from '@/lib/power-platform-inventory-api'
import { toClientErrorResponse } from '@/lib/api-errors'
import { createScopedMemoryCache, scopeCacheKey } from '@/lib/cache'
import { logger } from '@/lib/logger'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { InventoryQueryBodySchema } from '@/lib/schemas/power-platform-writes'

export const runtime = 'nodejs'

// Per-process cache for query results, scoped to the caller and tenant
const CACHE_TTL_MS = 5 * 60 * 1000 // 5 minutes
const queryCache = createScopedMemoryCache<unknown>(CACHE_TTL_MS, 50)

/**
 * Helper function to execute API call with exponential backoff retry
 */
async function fetchWithRetry(url: string, options: RequestInit, maxRetries = 3): Promise<Response> {
  let lastError: unknown = null
  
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
          `[Inventory Query] Rate limited (429), retrying after ${waitTime}ms (attempt ${attempt + 1}/${maxRetries})`
        )
        
        await new Promise(resolve => setTimeout(resolve, waitTime))
        continue
      }
      
      return response
    } catch (error) {
      lastError = error
      
      if (attempt === maxRetries) {
        throw lastError
      }
      
      // Exponential backoff for network errors
      const waitTime = Math.pow(2, attempt) * 1000
      console.warn(
        `[Inventory Query] Network error, retrying after ${waitTime}ms (attempt ${attempt + 1}/${maxRetries})`
      )
      await new Promise(resolve => setTimeout(resolve, waitTime))
    }
  }
  
  throw lastError || new Error('Max retries exceeded')
}

/**
 * POST /api/power-platform/inventory-query
 * 
 * Execute KQL-style queries against Power Platform Inventory API
 * 
 * Request body:
 * {
 *   "queryType": "environmentCount" | "ownerCount" | "recentResources"
 * }
 * 
 * Returns query results formatted for visualization
 */
export async function POST(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  // console.log('[Inventory Query] Processing request')
  
  try {
    const parsedBody = InventoryQueryBodySchema.safeParse(await request.json().catch(() => null))
    if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)
    const { queryType } = parsedBody.data

    // Check cache first
    const cacheKey = scopeCacheKey('pp:inventory-query', session, { queryType })
    const cached = queryCache.get(cacheKey)
    if (cached !== undefined) {
      logger.debug(`[Inventory Query] Returning cached data for ${queryType}`)
      return new Response(JSON.stringify(cached), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    // console.log('[Inventory Query] Acquiring delegated token...')
    let token: string
    try {
      token = await getPowerPlatformTokenForUser()
    } catch (err) {
      return toClientErrorResponse(err, {
        fallback: 'Unable to acquire a Power Platform token',
        logPrefix: 'Inventory Query',
      })
    }

    // console.log(`[Inventory Query] Executing query type: ${queryType}`)

    // Build query specification based on type
    let querySpec
    
    switch (queryType) {
      case 'environmentCount':
        // Total count by environment
        querySpec = {
          TableName: 'PowerPlatformResources',
          Clauses: [
            {
              $type: 'extend',
              FieldName: 'pros',
              Expression: 'parse_json(properties)'
            },
            {
              $type: 'extend',
              FieldName: 'environmentId',
              Expression: 'tostring(pros.environmentId)'
            },
            {
              $type: 'summarize',
              SummarizeClauseExpression: {
                OperatorName: 'count',
                OperatorFieldName: 'resourceCount',
                FieldList: ['environmentId']
              }
            },
            {
              $type: 'orderby',
              FieldNamesAscDesc: {
                'resourceCount': 'desc'
              }
            },
            {
              $type: 'take',
              TakeCount: 10
            }
          ]
        }
        break

      case 'ownerCount':
        // Top owners by item count
        querySpec = {
          TableName: 'PowerPlatformResources',
          Clauses: [
            {
              $type: 'extend',
              FieldName: 'pros',
              Expression: 'parse_json(properties)'
            },
            {
              $type: 'extend',
              FieldName: 'ownerId',
              Expression: 'tostring(pros.ownerId)'
            },
            {
              $type: 'summarize',
              SummarizeClauseExpression: {
                OperatorName: 'count',
                OperatorFieldName: 'resourceCount',
                FieldList: ['ownerId']
              }
            },
            {
              $type: 'orderby',
              FieldNamesAscDesc: {
                'resourceCount': 'desc'
              }
            },
            {
              $type: 'take',
              TakeCount: 10
            }
          ]
        }
        break

      case 'recentResources':
        // Resources created in past 30 days
        querySpec = {
          TableName: 'PowerPlatformResources',
          Clauses: [
            {
              $type: 'extend',
              FieldName: 'pros',
              Expression: 'parse_json(properties)'
            },
            {
              $type: 'extend',
              FieldName: 'createdAt',
              Expression: 'todatetime(pros.createdAt)'
            },
            {
              $type: 'where',
              FieldName: 'createdAt',
              Operator: '>=',
              Values: ['ago(30d)']
            },
            {
              $type: 'extend',
              FieldName: 'resourceType',
              Expression: 'type'
            },
            {
              $type: 'summarize',
              SummarizeClauseExpression: {
                OperatorName: 'count',
                OperatorFieldName: 'resourceCount',
                FieldList: ['resourceType']
              }
            },
            {
              $type: 'orderby',
              FieldNamesAscDesc: {
                'resourceCount': 'desc'
              }
            }
          ]
        }
        break

      default:
        return new Response(JSON.stringify({ error: `Unknown queryType: ${queryType}` }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        })
    }

    // Execute query against Power Platform Inventory API
    const apiUrl = INVENTORY_QUERY_URL
    
    // console.log('[Inventory Query] Sending request to:', apiUrl)
    // console.log('[Inventory Query] Query spec:', JSON.stringify(querySpec, null, 2))

    const response = await fetchWithRetry(apiUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(querySpec)
    })

    if (!response.ok) {
      const errorText = await response.text()
      console.error('[Inventory Query] API error:', response.status, errorText.substring(0, 500))
      
      // If rate limited after retries, return helpful error
      if (response.status === 429) {
        return new Response(JSON.stringify({
          error: 'Rate limit exceeded',
          message: 'The Power Platform API is temporarily rate-limiting requests. Please wait a moment and try again.',
          retryAfter: response.headers.get('Retry-After') || '60',
        }), {
          status: 429,
          headers: { 'Content-Type': 'application/json' }
        })
      }

      if (response.status === 403) {
        return new Response(JSON.stringify({
          error: 'Insufficient permissions',
          message: 'Your account does not have Power Platform admin permissions required to query the inventory API.',
          notAvailable: true,
          details: errorText.substring(0, 500)
        }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' }
        })
      }

      if (response.status === 400) {
        return new Response(JSON.stringify({
          error: 'Invalid query',
          message: 'The inventory query format was rejected by the Power Platform API.',
          notAvailable: true,
          details: errorText.substring(0, 500)
        }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' }
        })
      }
      
      return new Response(JSON.stringify({ 
        error: `Inventory API error: ${response.status}`,
        details: errorText.substring(0, 500)
      }), {
        status: response.status,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    const result = await response.json()
    // console.log('[Inventory Query] Query successful, returned', result.count || 0, 'results')

    const responseData = {
      success: true,
      queryType,
      data: result.data || [],
      totalRecords: result.totalRecords || 0,
      count: result.count || 0
    }
    
    // Cache successful response
    queryCache.set(cacheKey, responseData)

    return new Response(JSON.stringify(responseData), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })

  } catch (error) {
    // console.error('[Inventory Query] Error:', error)
    return toClientErrorResponse(error, { fallback: "Internal server error", status: 500 })
  }
}
