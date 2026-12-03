import { NextResponse, NextRequest } from 'next/server';
import { cache10min, generateCacheKey, scopeCacheKey } from '@/lib/cache';
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { getBapTokenForUser } from '@/lib/graphClient'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { toClientError } from '@/lib/api-errors'
import { logSensitiveActionSuccess, logSensitiveActionFailure } from '@/lib/securityAudit'
import { getRoleFromSession } from '@/lib/rbac'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { EnvironmentCreateBodySchema } from '@/lib/schemas/power-platform-writes'

// Power Platform API base URL and version
const POWER_PLATFORM_API_BASE = 'https://api.bap.microsoft.com';

// Define API version to use
const API_VERSION = '2021-04-01';

const ENVIRONMENT_CREATE_UPSTREAM = 'Power Platform /environmentmanagement/provisioning/create'
const ENVIRONMENT_DELETE_UPSTREAM = 'Power Platform BAP /providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/{environmentId}'
const ENVIRONMENT_CREATE_OPERATION = 'PowerPlatformEnvironmentCreate'
const ENVIRONMENT_DELETE_OPERATION = 'PowerPlatformEnvironmentDelete'

// Client credentials for service principal

// Simple in-memory caches (per server instance)
const envCache = new Map<string, { data: unknown; expiresAt: number }>();           // key -> { data, expiresAt }

interface NetworkErrorLike {
  name?: string
  message?: string
  cause?: {
    code?: string
  }
}

interface PowerPlatformEnvironment {
  id?: string
  name?: string
  location?: string
  type?: string
  description?: string
  properties?: {
    displayName?: string
    [key: string]: unknown
  }
  [key: string]: unknown
}

interface EnvironmentListResponse {
  value?: PowerPlatformEnvironment[]
  [key: string]: unknown
}

export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(req.url);
    const summary = searchParams.get('summary') === 'true';
    const id = searchParams.get('id');
    const name = searchParams.get('name');
    const noCache = searchParams.get('nocache') === '1';

    const normalizeEnvironmentIdentifier = (value: string | null) => {
      if (!value || typeof value !== 'string') return value;
      const trimmed = value.trim();
      if (!trimmed) return trimmed;

      const envMatch = trimmed.match(/\/environments\/([^/?]+)/i);
      if (envMatch?.[1]) return envMatch[1];

      const noQuery = trimmed.split('?')[0];
      const parts = noQuery.split('/').filter(Boolean);
      if (parts.length > 0 && noQuery.includes('/')) return parts[parts.length - 1];

      return trimmed;
    };

    const normalizedId = normalizeEnvironmentIdentifier(id);
    
    // Build a cache key for this query
    const cacheKey = scopeCacheKey(generateCacheKey('pp-environments', {
      name: name || undefined,
      id: normalizedId || undefined,
      summary: summary ? 'true' : undefined
    }), session);

    const fetchEnvironments = async () => {

    // Get access token (cached)
    const token = await getBapTokenForUser();

    // Build URL based on requested mode
    let url: string;
    if (name) {
      // Single environment detail by name
      url = `${POWER_PLATFORM_API_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/${encodeURIComponent(name)}?api-version=${API_VERSION}&$expand=properties.capacity,properties.addons,properties.linkedEnvironmentMetadata`;
    } else if (normalizedId) {
      // Single environment detail
      url = `${POWER_PLATFORM_API_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/${encodeURIComponent(normalizedId)}?api-version=${API_VERSION}&$expand=properties.capacity,properties.addons,properties.linkedEnvironmentMetadata`;
    } else if (summary) {
      // Summary list (no heavy expands)
      url = `${POWER_PLATFORM_API_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=${API_VERSION}`;
    } else {
      // Full list (with expands)
      url = `${POWER_PLATFORM_API_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=${API_VERSION}&$expand=properties.capacity,properties.addons,properties.linkedEnvironmentMetadata`;
    }
    
    let lastStatus: number | null = null;
    let lastResponse: Response | null = null;

    const attemptFetch = async (): Promise<Response> => {
      // Make the request with the authorization header and timeout
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000); // 30 second timeout
      
      const response = await fetch(url, {
        headers: { 
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/json'
        },
        signal: controller.signal
      });
      
      clearTimeout(timeoutId);
      return response;
    };

    // Retry once on transient socket errors
    for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await attemptFetch();
      
      // If successful, return the data
      if (response.ok) {
        const data = await response.json() as EnvironmentListResponse;
        let body = data;
        if (!normalizedId && !name && summary) {
          // Map to minimal payload for summary
          const value = Array.isArray(data?.value) ? data.value.map((env: PowerPlatformEnvironment) => ({
            id: env.id,
            name: env.name,
            location: env.location,
            type: env.type,
            description: env.description,
            properties: { displayName: env?.properties?.displayName }
          })) : [];
          body = { value };
        }
        return body;
      }
      
      // Store the error for reporting
      lastStatus = response.status;
      lastResponse = response;
      await response.text();

      if (response.status === 404 && normalizedId && !name) {
        try {
          const listController = new AbortController();
          const listTimeoutId = setTimeout(() => listController.abort(), 30000);
          const listUrl = `${POWER_PLATFORM_API_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=${API_VERSION}&$expand=properties.capacity,properties.addons,properties.linkedEnvironmentMetadata`;
          const listResponse = await fetch(listUrl, {
            headers: {
              'Authorization': `Bearer ${token}`,
              'Accept': 'application/json'
            },
            signal: listController.signal
          });
          clearTimeout(listTimeoutId);

          if (listResponse.ok) {
            const listData = await listResponse.json() as EnvironmentListResponse;
            const environments = Array.isArray(listData?.value) ? listData.value : [];
            const requestedRaw = String(id || '').trim();
            const match = environments.find((env: PowerPlatformEnvironment) => {
              const envId = String(env?.id || '');
              const envName = String(env?.name || '');
              return (
                envName === normalizedId ||
                envId.endsWith(`/environments/${normalizedId}`) ||
                (requestedRaw && envId === requestedRaw)
              );
            });

            if (match) {
              return match;
            }
          }
        } catch (fallbackError) {
          console.warn('Environment 404 fallback lookup failed:', fallbackError instanceof Error ? fallbackError.message : fallbackError);
        }
      }
      
      // Log detailed error information
      console.error(`API error response:`, {
        status: response.status,
        statusText: response.statusText,
        url: response.url,
      });
      // Non-retriable HTTP error — break out of retry loop
      break;
    } catch (fetchError) {
      const error = fetchError as NetworkErrorLike
      
      // Handle specific timeout errors
      if (error.name === 'AbortError') {
        throw new Error('TIMEOUT');
      }
      
      // Handle connection/socket errors — retry once, then surface CONNECTION_ERROR
      const errCode = error.cause?.code;
      const isConnectionError = errCode === 'UND_ERR_CONNECT_TIMEOUT' ||
        errCode === 'ECONNREFUSED' ||
        errCode === 'UND_ERR_SOCKET' ||
        (typeof errCode === 'string' && errCode.startsWith('UND_ERR'));
      if (isConnectionError) {
        if (attempt === 0) {
          console.warn(`Connection error on attempt 1 (${errCode}), retrying...`);
          continue;
        }
        throw new Error('CONNECTION_ERROR');
      }
      console.error(`Fetch error:`, fetchError);
      break;
    }
    }
    
    // Check if this might be a consent issue
    if (lastStatus === 401) {
      throw new Error('UNAUTHORIZED');
    }
    
    // Return the error response
    throw new Error(`Failed to fetch environments: ${lastStatus || 'Unknown Error'} ${lastResponse?.statusText || ''}`);
    };

    try {
      const data = noCache
        ? await fetchEnvironments()
        : await cache10min(cacheKey, fetchEnvironments, ['power-platform', 'environments']);

      return NextResponse.json(data, {
        headers: {
          'Cache-Control': 'private, max-age=600',
          'X-Cache': noCache ? 'BYPASS' : 'HIT'
        }
      });
    } catch (error) {
      // Handle specific error types
      if (error instanceof Error && error.message === 'TIMEOUT') {
        return Response.json({ 
          error: 'Request to Power Platform API timed out after 30 seconds. Please check your network connectivity or try again later.',
          type: 'TIMEOUT'
        }, { status: 504 });
      }
      
      if (error instanceof Error && error.message === 'CONNECTION_ERROR') {
        return Response.json({ 
          error: 'Unable to connect to Power Platform API. Please check your network connectivity and firewall settings.',
          type: 'CONNECTION_ERROR'
        }, { status: 503 });
      }
      
      if (error instanceof Error && error.message === 'UNAUTHORIZED') {
        return Response.json({ 
          error: 'Unauthorized access to Power Platform API.',
          type: 'UNAUTHORIZED'
        }, { status: 401 });
      }
      
      console.error('Error in API route:', error);
      return toClientError(error, { fallback: 'Request failed', status: 500 });
    }
  } catch (error) {
    console.error('Error in API route:', error);
    return toClientError(error, { fallback: 'Request failed', status: 500 });
  }
}

/**
 * PUT /api/power-platform/environments
 * Create a new Power Platform environment.
 *
 * Body (client wire format — preserved for backwards compatibility):
 * {
 *   location: string        — e.g. "unitedstates"
 *   properties: {
 *     displayName: string
 *     environmentSku: "Production" | "Sandbox" | "Developer" | "Trial"
 *     description?: string
 *     securityGroupId?: string
 *     linkedEnvironmentMetadata?: {
 *       domainName?: string
 *       baseLanguage?: number
 *       currency?: { code: string, ... }
 *       templates?: string[]
 *     }
 *   }
 * }
 *
 * Returns 202 Accepted with { operationLocation } for polling, 201 Created with
 * the OperationExecutionResult, or the environment object on synchronous success.
 *
 * API Reference:
 * POST https://api.powerplatform.com/environmentmanagement/provisioning/create?api-version=2024-10-01
 * https://learn.microsoft.com/rest/api/power-platform/environmentmanagement/environment-provisioning/provision-new-environment
 *
 * The request body for the new endpoint is flat (no `properties` wrapper).
 */
export async function PUT(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  // Creating an environment provisions billable capacity and, when a Dataverse
  // database is linked, a new data boundary. It is a write, not a read.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  let auditDisplayName = ''

  try {
    const parsedBody = EnvironmentCreateBodySchema.safeParse(await req.json().catch(() => null))
    if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)

    const { location, properties } = parsedBody.data
    auditDisplayName = properties.displayName
    const linkedMeta = properties.linkedEnvironmentMetadata
    const requestBody = {
      location,
      displayName: properties.displayName,
      environmentSku: properties.environmentSku,
      ...(properties.description ? { description: properties.description } : {}),
      ...(linkedMeta
        ? {
            databaseType: 'CommonDataService',
            linkedEnvironmentMetadata: {
              ...(linkedMeta.domainName ? { domainName: linkedMeta.domainName } : {}),
              ...(typeof linkedMeta.baseLanguage === 'number'
                ? { baseLanguage: linkedMeta.baseLanguage }
                : {}),
              ...(linkedMeta.currency ? { currency: linkedMeta.currency } : {}),
              ...(Array.isArray(linkedMeta.templates) && linkedMeta.templates.length
                ? { templates: linkedMeta.templates }
                : {}),
              ...(properties.securityGroupId
                ? { securityGroupId: properties.securityGroupId }
                : linkedMeta.securityGroupId
                ? { securityGroupId: linkedMeta.securityGroupId }
                : {}),
            },
          }
        : {}),
    }

    // Delegated token required — provisioning API rejects client credentials
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken && !idToken && !refreshToken) {
      return NextResponse.json(
        { error: 'Power Platform delegated authentication is required. Please sign out and sign in again.' },
        { status: 401 }
      )
    }
    const token = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken ?? undefined,
      userIdToken: idToken ?? undefined,
      refreshToken: refreshToken ?? undefined,
    })

    const apiUrl = 'https://api.powerplatform.com/environmentmanagement/provisioning/create?api-version=2024-10-01'

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 60000)

    let response: Response
    try {
      response = await fetch(apiUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timeoutId)
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '')
      console.error('[Create Environment] API error:', response.status, errorText)
      // This branch returns instead of throwing, so the catch below never sees
      // it. Without an explicit failure log a rejected creation would leave no
      // record at all.
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: ENVIRONMENT_CREATE_OPERATION,
        service: 'PowerPlatform',
        targetType: 'environment',
        targetId: auditDisplayName,
        error: { statusCode: response.status },
        details: {
          upstreamApi: ENVIRONMENT_CREATE_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: response.status,
        },
      })
      return NextResponse.json(
        { error: 'Failed to create environment' },
        { status: response.status }
      )
    }

    // Invalidate the list cache so the new environment appears on refresh
    envCache.clear()

    // An environment is a tenant-level container: it holds its own apps, flows,
    // connections and (when linked) a Dataverse database, and it consumes paid
    // capacity from the moment it is provisioned.
    await logSensitiveActionSuccess({
      request: req,
      session,
      operation: ENVIRONMENT_CREATE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'environment',
      targetId: auditDisplayName,
      details: {
        upstreamApi: ENVIRONMENT_CREATE_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: response.status,
        environmentSku: properties.environmentSku,
        location,
        hasDataverseDatabase: Boolean(linkedMeta),
      },
    })

    // 202 Accepted — async operation; return the operation location for polling
    if (response.status === 202) {
      const operationLocation = response.headers.get('Location') || response.headers.get('location') || null
      return NextResponse.json(
        { accepted: true, operationLocation },
        { status: 202 }
      )
    }

    // 201 Created — returns OperationExecutionResult; 200 OK — environment object
    const data = await response.json().catch(() => ({}))
    return NextResponse.json(data, { status: response.status === 201 ? 201 : 200 })
  } catch (error) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: ENVIRONMENT_CREATE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'environment',
      targetId: auditDisplayName,
      error,
      details: {
        upstreamApi: ENVIRONMENT_CREATE_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    const createError = error as NetworkErrorLike
    if (createError.name === 'AbortError') {
      return NextResponse.json(
        { error: 'Request to Power Platform API timed out. Environment creation may still be in progress.' },
        { status: 504 }
      )
    }
    console.error('[Create Environment] Error:', error)
    return toClientError(error, {
      fallback: 'Failed to create environment',
      status: 500,
      logPrefix: 'Create Environment',
    })
  }
}

/**
 * DELETE /api/power-platform/environments?id={environmentId}
 * Delete an existing Power Platform environment.
 *
 * The environmentId is the GUID / name of the environment (not a full resource path).
 *
 * API Reference:
 * DELETE https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/{environmentId}?api-version=2021-04-01
 */
export async function DELETE(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  // Deleting an environment destroys every app, flow, connection and Dataverse
  // record inside it. A viewer must never be able to reach this.
  const denied = requirePermission(session, 'portal.write')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const rawId = searchParams.get('id')?.trim()
  if (!rawId) {
    return NextResponse.json({ error: 'id query parameter is required' }, { status: 400 })
  }

  // Normalize: strip any leading resource path, keep only the GUID segment
  const normalizedId = rawId.includes('/environments/')
    ? rawId.split('/environments/').pop()?.split('/')[0]
    : rawId

  if (!normalizedId) {
    return NextResponse.json({ error: 'Invalid environment id' }, { status: 400 })
  }

  try {
    const token = await getBapTokenForUser()
    const apiUrl = `${POWER_PLATFORM_API_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/${encodeURIComponent(normalizedId)}?api-version=${API_VERSION}`

    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 60000)

    let response: Response
    try {
      response = await fetch(apiUrl, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timeoutId)
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '')
      console.error('[Delete Environment] API error:', response.status, errorText)
      // Returns instead of throwing, so the catch below never sees this.
      await logSensitiveActionFailure({
        request: req,
        session,
        operation: ENVIRONMENT_DELETE_OPERATION,
        service: 'PowerPlatform',
        targetType: 'environment',
        targetId: normalizedId,
        error: { statusCode: response.status },
        details: {
          upstreamApi: ENVIRONMENT_DELETE_UPSTREAM,
          actorRole: getRoleFromSession(session),
          responseStatus: response.status,
        },
      })
      return NextResponse.json(
        { error: 'Failed to delete environment' },
        { status: response.status }
      )
    }

    // Invalidate the list cache so the deleted environment is removed on refresh
    envCache.clear()

    // Everything the environment contained goes with it: apps, flows,
    // connections, and the linked Dataverse database and its data.
    await logSensitiveActionSuccess({
      request: req,
      session,
      operation: ENVIRONMENT_DELETE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'environment',
      targetId: normalizedId,
      details: {
        upstreamApi: ENVIRONMENT_DELETE_UPSTREAM,
        actorRole: getRoleFromSession(session),
        responseStatus: response.status,
      },
    })

    // 202 Accepted — async deletion in progress
    if (response.status === 202) {
      const operationLocation = response.headers.get('Location') || response.headers.get('location') || null
      return NextResponse.json({ accepted: true, operationLocation }, { status: 202 })
    }

    // 204 No Content — deleted synchronously
    return new Response(null, { status: 204 })
  } catch (error) {
    await logSensitiveActionFailure({
      request: req,
      session,
      operation: ENVIRONMENT_DELETE_OPERATION,
      service: 'PowerPlatform',
      targetType: 'environment',
      targetId: normalizedId,
      error,
      details: {
        upstreamApi: ENVIRONMENT_DELETE_UPSTREAM,
        actorRole: getRoleFromSession(session),
      },
    })
    const deleteError = error as NetworkErrorLike
    if (deleteError.name === 'AbortError') {
      return NextResponse.json(
        { error: 'Request to Power Platform API timed out. Deletion may still be in progress.' },
        { status: 504 }
      )
    }
    console.error('[Delete Environment] Error:', error)
    return toClientError(error, {
      fallback: 'Failed to delete environment',
      status: 500,
      logPrefix: 'Delete Environment',
    })
  }
}
