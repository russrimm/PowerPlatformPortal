// List environments for the authenticated user via api.powerplatform.com
// Docs: https://learn.microsoft.com/en-us/rest/api/power-platform/environmentmanagement/environments/list-environments-for-user

import { getPowerPlatformDelegatedToken } from '@/lib/ppToken';
import { getServerTokens } from '@/lib/getServerToken';
import { NextResponse, NextRequest } from 'next/server';
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'

export const runtime = 'nodejs';

const API_BASE = 'https://api.powerplatform.com';
const API_VERSION = '2022-03-01-preview';

export async function GET(req: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Get tokens from server-side store
    const tokens = await getServerTokens();
    const hasAnyToken = !!(tokens?.accessToken || tokens?.idToken || tokens?.refreshToken)
    if (!hasAnyToken) {
      return NextResponse.json(
        {
          error: 'Power Platform delegated tokens are unavailable for this session. Please sign out and sign in again.',
          signInUrl: '/api/auth/signin',
        },
        { status: 401 }
      )
    }

    const accessToken = await getPowerPlatformDelegatedToken({
      userAccessToken: tokens.accessToken,
      userIdToken: tokens.idToken,
      refreshToken: tokens.refreshToken,
    });

    const data = await cache10min(scopeCacheKey('power-platform:environments-for-user', session), async () => {
      const url = new URL(`${API_BASE}/environmentmanagement/environments`);
      url.searchParams.set('api-version', API_VERSION);
      const res = await fetch(url.toString(), {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Failed to list environments for user (${res.status}): ${text}`);
      }
      return await res.json();
    });
    return NextResponse.json(data, { status: 200 });
  } catch (err) {
    return toClientError(err, { fallback: 'Request failed', status: 500 });
  }
}
