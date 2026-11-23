import type { NextRequest } from 'next/server'
// Power Platform Recommendations API Route
// Microsoft Docs: https://learn.microsoft.com/en-us/rest/api/power-platform/analytics/recommendations/get-recommendations

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getServerTokens } from '@/lib/getServerToken';
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken';
import { cache5min, scopeCacheKey } from '@/lib/cache';
import { toClientError } from '@/lib/api-errors'

export async function GET(req: NextRequest) {
  try {
    // Authenticate user session
    const session = await verifyAuth()
    if (!session) return UNAUTHORIZED_RESPONSE()

    const { searchParams } = new URL(req.url);
    const skipToken = searchParams.get('$skipToken');
    const cacheKey = scopeCacheKey(`power-platform:recommendations:${skipToken || 'initial'}`, session);

    // Resolve token outside cache (headers() must not be called inside unstable_cache)
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken && !idToken && !refreshToken) {
      throw new Error('Authentication required: No server-side tokens found.')
    }
    let ppToken;
    try {
      ppToken = await getPowerPlatformDelegatedToken({
        userAccessToken: accessToken,
        userIdToken: idToken,
        refreshToken: refreshToken,
      });
    } catch (error) {
      console.error('[Recommendations API] Failed to obtain delegated token:', error);
      throw new Error('Failed to obtain Power Platform delegated token');
    }
    if (!ppToken) {
      throw new Error('Failed to obtain Power Platform delegated token');
    }

    const data = await cache5min(cacheKey, async () => {
      const apiVersion = '2022-03-01-preview';
      let url = `https://api.powerplatform.com/analytics/advisorRecommendations?api-version=${apiVersion}`;
      if (skipToken) {
        url += `&$skipToken=${encodeURIComponent(skipToken)}`;
      }

      const headers: Record<string, string> = {
        'Authorization': `Bearer ${ppToken}`,
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'x-ms-client-request-id': crypto.randomUUID(),
        'x-ms-correlation-id': crypto.randomUUID(),
      }
      if (session.user?.tenantId) headers['x-ms-tenant-id'] = session.user.tenantId

      const response = await fetch(url, {
        method: 'GET',
        headers,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(errorText || `Power Platform API error ${response.status}`);
      }

      return response.json();
    });

    return Response.json(data, {
      headers: { 'Cache-Control': 'private, max-age=300' }
    });
  } catch (error) {
    console.error('Error in Power Platform Recommendations API route:', error);
    return toClientError(error, { fallback: "Internal server error", status: 500 });
  }
}
