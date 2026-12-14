import type { NextRequest } from 'next/server'
import { getServerTokens } from '@/lib/getServerToken';
import { getPowerAutomateDelegatedToken } from '@/lib/ppToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'
import { PowerPlatformEnvironmentIdSchema } from '@/lib/schemas/power-platform-admin'

const enableApiLogging = process.env.ENABLE_API_LOGGING === 'true';

interface TimeoutLikeError {
  name?: string
  message?: string
  code?: string
  cause?: {
    code?: string
  }
}

interface LegacyFlow {
  id?: string
  name?: string
  type?: string
  properties?: {
    displayName?: string
    state?: string
    createdTime?: string
    lastModifiedTime?: string
    [key: string]: unknown
  }
}

interface LegacyFlowsResponse {
  value?: LegacyFlow[]
  [key: string]: unknown
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function isTimeoutLikeError(error: unknown): error is TimeoutLikeError {
  if (!error) return false;
  const candidate = error as TimeoutLikeError
  if (candidate.name === 'AbortError') return true;
  const code = candidate.cause?.code || candidate.code;
  return (
    code === 'ETIMEDOUT' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'ECONNRESET' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN'
  );
}

async function fetchWithRetry(url: string, options: RequestInit, { timeoutMs = 20000, maxRetries = 2 } = {}): Promise<Response> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      clearTimeout(timer);
      return response;
    } catch (error) {
      clearTimeout(timer);
      lastError = error;
      if (attempt >= maxRetries || !isTimeoutLikeError(error)) break;
      await sleep((attempt + 1) * 800);
    }
  }
  throw lastError;
}

/**
 * GET /api/power-platform/flows-legacy
 * Get flows using legacy api.flow.microsoft.com endpoint
 * 
 * This endpoint includes lastModifiedTime and additional metadata
 * Reference: https://ashiqf.com/2021/05/09/everything-to-know-about-power-automate-rest-api-to-manage-and-administer-your-flows/
 * 
 * Permissions required: Flow service delegated access
 * API Endpoint: https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/{environmentId}/flows?api-version=2016-11-01
 */
export async function GET(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Parse query parameters
    const { searchParams } = new URL(request.url)
    const environmentId = searchParams.get('environmentId')
    const countOnly = searchParams.get('countOnly') === 'true'
    
    if (!environmentId) {
      return Response.json({ error: 'environmentId is required' }, { status: 400 })
    }
    // The ID is interpolated into the upstream URL path.
    if (!PowerPlatformEnvironmentIdSchema.safeParse(environmentId).success) {
      return Response.json({ error: 'Invalid environmentId' }, { status: 400 })
    }

    // Get server tokens for OBO token exchange
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken) {
      return Response.json({ 
        error: 'No access token available', 
        requiresAuth: true 
      }, { status: 401 })
    }

    // Get Power Automate delegated token
    let paToken
    try {
      paToken = await getPowerAutomateDelegatedToken({
        userAccessToken: accessToken,
        userIdToken: idToken,
        refreshToken
      })
      
      if (enableApiLogging) {
        logger.debug('[Flows Legacy API] Successfully acquired Power Automate token');
      }
    } catch (err) {
      console.error('[Flows Legacy API] Failed to get delegated token:', err);
      return toClientError(err, { fallback: "Failed to acquire Power Automate token. You may need to sign out and sign in again to consent to Power Automate API access.", status: 401, extra: { requiresAuth: true } });
    }

    // Query flows using legacy api.flow.microsoft.com endpoint (no server-side cache — SWR handles client-side deduplication)
    const apiUrl = `https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/${environmentId}/flows?api-version=2016-11-01`;
    let response: Response;
    try {
      response = await fetchWithRetry(
        apiUrl,
        {
          method: 'GET',
          headers: { 'Authorization': `Bearer ${paToken}`, 'Accept': 'application/json', 'Content-Type': 'application/json' },
        },
        { timeoutMs: 20000, maxRetries: 2 }
      );
    } catch (fetchError) {
      if (isTimeoutLikeError(fetchError)) {
        if (enableApiLogging) {
          console.warn('[Flows Legacy API] Upstream timeout calling api.flow.microsoft.com:', fetchError?.message);
        }
        return Response.json(
          {
            error: 'Power Automate API request timed out',
            details: 'The upstream api.flow.microsoft.com endpoint did not respond in time. Please retry.',
            transient: true,
          },
          { status: 504 }
        );
      }
      throw fetchError;
    }
    if (response.status === 204) return Response.json({ value: [] }, { status: 200 });
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Failed to fetch flows: ${response.status} ${response.statusText} - ${errorText.substring(0, 200)}`);
    }
    const responseText = await response.text();
    if (!responseText || responseText.trim().length === 0) return Response.json({ value: [] }, { status: 200 });
    let rawData: LegacyFlowsResponse;
    try {
      rawData = JSON.parse(responseText) as LegacyFlowsResponse;
    } catch (parseError) {
      throw new Error(`Invalid JSON response from Flow API: ${parseError instanceof Error ? parseError.message : String(parseError)}`);
    }
    if (countOnly) return Response.json({ count: rawData?.value?.length || 0 }, { status: 200 });
    if (rawData.value && Array.isArray(rawData.value)) {
      rawData.value = rawData.value.map((flow: LegacyFlow) => ({
        name: flow.properties?.displayName || flow.name || flow.id,
        id: flow.id || flow.name,
        workflowId: flow.name,
        statusCode: flow.properties?.state || 'Unknown',
        stateCode: flow.properties?.state || 'Unknown',
        createdOn: flow.properties?.createdTime,
        modifiedOn: flow.properties?.lastModifiedTime,
        type: flow.type,
        properties: flow.properties,
      }));
    }
    return Response.json(rawData, { status: 200 });

  } catch (error) {
    if (isTimeoutLikeError(error)) {
      if (enableApiLogging) {
        console.warn('[Flows Legacy API] Upstream timeout:', error?.message);
      }
      return Response.json(
        {
          error: 'Power Automate API request timed out',
          details: 'The upstream api.flow.microsoft.com endpoint did not respond in time. Please retry.',
          transient: true,
        },
        { status: 504 }
      );
    }
    console.error('[Flows Legacy API] Unexpected error:', error);
    return toClientError(error, { fallback: "Internal server error", status: 500 });
  }
}
