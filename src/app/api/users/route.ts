import { NextRequest, NextResponse } from 'next/server'
import { getDelegatedGraphClient, DelegatedAuthError } from '@/lib/delegatedGraph'
import { DelegatedAuthRequiredError } from '@/lib/auth/errors'
import { validateQueryParams, GraphApiSchemas, globalRateLimiter, getClientIP } from '../../lib/validation'
import { cache5min, scopeCacheKey } from '@/lib/cache'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'
import { assertHomeTenantGraphScope } from '@/lib/tenants/graphScope'

export async function GET(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const clientIP = getClientIP(request)
  
  try {
    await assertHomeTenantGraphScope()
    // Rate limiting check
    if (!(await globalRateLimiter.isAllowed(clientIP))) {
      const resetTime = globalRateLimiter.getTimeUntilReset(clientIP)
      return NextResponse.json(
        { 
          error: 'Rate limit exceeded',
          message: 'Too many requests. Please try again later.',
          retryAfter: Math.ceil(resetTime / 1000)
        }, 
        { 
          status: 429,
          headers: {
            'Retry-After': Math.ceil(resetTime / 1000).toString(),
            'X-RateLimit-Limit': '100',
            'X-RateLimit-Reset': new Date(Date.now() + resetTime).toISOString()
          }
        }
      )
    }

    // Validate query parameters
    const validation = validateQueryParams(request, {
      ...GraphApiSchemas.pagination,
      search: {
        type: 'string',
        maxLength: 100
      }
    })

    if (!validation.isValid) {
      return NextResponse.json(
        {
          error: 'Validation failed',
          message: 'Invalid query parameters',
          details: validation.errors
        },
        { status: 400 }
      )
    }

  // Narrow validated values to concrete types
  const vals = validation.values as Record<string, unknown>
  const $top = typeof vals['$top'] === 'number' ? (vals['$top'] as number) : 50
  const $skip = typeof vals['$skip'] === 'number' ? (vals['$skip'] as number) : 0
  const $filter = typeof vals['$filter'] === 'string' ? (vals['$filter'] as string) : undefined
  const $orderby = typeof vals['$orderby'] === 'string' ? (vals['$orderby'] as string) : undefined
  const $select = typeof vals['$select'] === 'string' ? (vals['$select'] as string) : undefined
  const search = typeof vals['search'] === 'string' ? (vals['search'] as string) : undefined

    // Get Graph client
    const client = await getDelegatedGraphClient()
    
    // Build API URL
    let apiUrl = '/users'
    
    // Add query parameters
    const params = new URLSearchParams()
  params.append('$top', String($top))
  params.append('$skip', String($skip))
    
    // Build filter for search.
    // Use Microsoft Graph $search (contains, case-insensitive) instead of
    // startswith() so people-picker style searches match substrings against
    // any common identity field. Requires ConsistencyLevel: eventual + $count
    // (both already set below).
    const filterConditions: string[] = []

    if (search) {
      const safeTerm = search.replace(/["\\]/g, '').trim()
      if (safeTerm) {
        params.append(
          '$search',
          `"displayName:${safeTerm}" OR "givenName:${safeTerm}" OR "surname:${safeTerm}" OR "mail:${safeTerm}" OR "userPrincipalName:${safeTerm}"`
        )
      }
    }

    if ($filter) {
      filterConditions.push($filter)
    }

    if (filterConditions.length > 0) {
      params.append('$filter', filterConditions.join(' and '))
    }
    
    if ($orderby) {
      params.append('$orderby', $orderby)
    } else {
      params.append('$orderby', 'displayName')
    }
    
    if ($select) {
      params.append('$select', $select)
    } else {
      params.append('$select', 'id,displayName,userPrincipalName,givenName,surname,mail,jobTitle,department,officeLocation,accountEnabled,createdDateTime')
    }
    
    // Add count
    params.append('$count', 'true')
    
    apiUrl += `?${params.toString()}`

    logger.debug(`Making Graph API request to: ${apiUrl}`)

    // Check for nocache parameter
    const { searchParams } = new URL(request.url)
    const noCache = searchParams.get('nocache') === '1'
    
    // Generate cache key from all parameters
    const cacheKey = scopeCacheKey('users', session, {
      top: $top,
      skip: $skip,
      filter: filterConditions.join(' and ') || undefined,
      orderby: $orderby,
      select: $select,
      search: search
    })

    // Transient 408/429/5xx retries and the one-time 401 token refresh live in
    // the Graph client itself; retrying again here would multiply attempts and
    // blindly repeat authorization and validation failures.
    const fetchUsers = () =>
      client
        .api(apiUrl)
        .header('ConsistencyLevel', 'eventual')
        .get()

    const response = noCache
      ? await fetchUsers()
      : await cache5min(cacheKey, fetchUsers, ['users', 'graph-api'])

    logger.debug(`Successfully retrieved ${response.value?.length || 0} users`)

    return NextResponse.json(response, {
      status: 200,
      headers: {
        'Cache-Control': 'private, no-store',
        'X-Total-Count': response['@odata.count']?.toString() || 'unknown'
      }
    })
  } catch (error: unknown) {
    // `getDelegatedGraphClient` signals a missing user session with its own
    // error class; normalize it so the client gets `401 reauth_required`
    // instead of an opaque 500.
    const normalized = error instanceof DelegatedAuthError
      ? new DelegatedAuthRequiredError('no_session', error.message)
      : error
    const upstream = normalized as { statusCode?: unknown; status?: unknown; retryAfterSeconds?: unknown } | null
    const status = upstream?.statusCode ?? upstream?.status

    const errorResponse = toClientError(normalized, {
      fallback: status === 403 ? 'Insufficient permissions to read users' : 'Failed to fetch users',
      logPrefix: 'api/users',
    })
    // The Graph client has already exhausted its own retries; pass the upstream
    // throttle hint through so the browser backs off instead of repeating now.
    if (typeof upstream?.retryAfterSeconds === 'number' && upstream.retryAfterSeconds > 0) {
      errorResponse.headers.set('Retry-After', String(upstream.retryAfterSeconds))
    }
    return errorResponse
  }
}
