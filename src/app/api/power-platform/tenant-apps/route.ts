/**
 * Power Platform Tenant Apps API Route
 * 
 * Retrieves tenant-wide application packages for a specific Power Platform environment.
 * Uses On-Behalf-Of (OBO) token exchange to maintain user security context.
 * 
 * Authentication Reference: https://learn.microsoft.com/en-us/power-platform/admin/security/authenticate-services
 * API Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/appmanagement/applications/get-tenant-application-package
 * 
 * @route GET /api/power-platform/tenant-apps?environmentId={id}
 * @param {string} environmentId - The Power Platform environment ID
 * @returns {Object} Application packages data from Power Platform API
 */

import { getServerTokens } from '@/lib/getServerToken';
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'

export const runtime = 'nodejs';

export async function GET(request: Request) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(request.url)
    const environmentId = searchParams.get('environmentId')
    if (!environmentId) {
      return Response.json(
        { error: 'Missing environmentId query parameter' },
        { status: 400 }
      )
    }

    // Get Power Platform delegated token
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken
    })

    if (!ppToken) {
      return Response.json(
        { error: 'Failed to acquire Power Platform token', requiresAuth: true },
        { status: 401 }
      );
    }

    // Call Power Platform App Management API
    // Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/appmanagement/applications/get-tenant-application-package
    const apiUrl = `https://api.powerplatform.com/appmanagement/environments/${environmentId}/applicationpackages?api-version=2022-03-01-preview`;

    const data = await cache10min(scopeCacheKey(`power-platform:tenant-apps:${environmentId}`, session), async () => {
      const apiUrl = `https://api.powerplatform.com/appmanagement/environments/${environmentId}/applicationpackages?api-version=2022-03-01-preview`;
      const response = await fetch(apiUrl, {
        method: 'GET',
        headers: { 'Authorization': `Bearer ${ppToken}`, 'Accept': 'application/json', 'Content-Type': 'application/json' },
      });
      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`API returned ${response.status}: ${errorText}`);
      }
      return await response.json();
    });
    return Response.json(data);

  } catch (error) {
    console.error('[Tenant Apps API] Unexpected error:', error);
    return toClientError(error, { fallback: "Unknown error occurred", status: 500 });
  }
}
