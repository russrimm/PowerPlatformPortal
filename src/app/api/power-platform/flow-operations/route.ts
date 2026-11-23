import type { NextRequest } from 'next/server'
import { getServerTokens } from '@/lib/getServerToken';
import { getPowerAutomateDelegatedToken } from '@/lib/ppToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth';
import { toClientError } from '@/lib/api-errors'
import { createScopedMemoryCache, scopeCacheKey } from '@/lib/cache'
import { logger } from '@/lib/logger'

// In-memory cache — avoids Next.js unstable_cache 2 MB limit for large connector payloads
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const memCache = createScopedMemoryCache<unknown>(CACHE_TTL_MS, 50);

function memCacheGet(key: string): unknown | null {
  return memCache.get(key) ?? null;
}

function memCacheSet(key: string, data: unknown): void {
  memCache.set(key, data);
}

const enableApiLogging = process.env.ENABLE_API_LOGGING === 'true';

/**
 * GET /api/power-platform/flow-operations
 * Fetches connectors (APIs) available in an environment from the legacy
 * Power Automate API. Each connector entry includes its operations/actions,
 * tier (Standard/Premium/Custom), publisher, and capabilities.
 *
 * Note: The original /operations path does not exist on api.flow.microsoft.com.
 * The /apis endpoint is the correct source for per-environment connector info.
 *
 * Reference: https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple
 *   /environments/{environmentId}/apis?api-version=2016-11-01-beta&$top=250
 */
export async function GET(request: NextRequest) {
  const session = await verifyAuth();
  if (!session) return UNAUTHORIZED_RESPONSE();

  try {
    const { searchParams } = new URL(request.url);
    const environmentId = searchParams.get('environmentId');
    const top = Math.min(Number(searchParams.get('top') || 250), 500);

    if (!environmentId) {
      return Response.json({ error: 'environmentId is required' }, { status: 400 });
    }

    // Acquire delegated Power Automate token via OBO
    const { accessToken, idToken, refreshToken } = await getServerTokens();
    if (!accessToken) {
      return Response.json({ error: 'No access token available', requiresAuth: true }, { status: 401 });
    }

    let paToken: string;
    try {
      paToken = await getPowerAutomateDelegatedToken({
        userAccessToken: accessToken,
        userIdToken: idToken,
        refreshToken,
      });
      if (enableApiLogging) logger.debug('[Flow Connectors] Acquired PA token');
    } catch (err) {
      console.error('[Flow Connectors] Token acquisition failed:', err);
      return toClientError(err, { fallback: "Failed to acquire Power Automate token. Sign out and sign in again to re-consent.", status: 401, extra: { requiresAuth: true } });
    }

    const cacheKey = scopeCacheKey('pp:flow-connectors', session, { environmentId, top });

    const cached = memCacheGet(cacheKey);
    if (cached) {
      return Response.json(cached, { status: 200 });
    }

    const url = `https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/${encodeURIComponent(environmentId)}/apis?api-version=2016-11-01-beta&$top=${top}&$expand=properties`;

    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${paToken}`,
        Accept: 'application/json',
      },
    });

    if (res.status === 204) {
      const empty = { value: [] };
      memCacheSet(cacheKey, empty);
      return Response.json(empty, { status: 200 });
    }

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Flow connectors API ${res.status} ${res.statusText}: ${text.substring(0, 300)}`);
    }

    const data = await res.json();
    memCacheSet(cacheKey, data);

    return Response.json(data, { status: 200 });
  } catch (err) {
    console.error('[Flow Connectors] Unexpected error:', err);
    return toClientError(err, { fallback: 'Unexpected error' });
  }
}
