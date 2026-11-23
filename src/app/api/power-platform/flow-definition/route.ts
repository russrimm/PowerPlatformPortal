import type { NextRequest } from 'next/server'
import { getServerTokens } from '@/lib/getServerToken';
import { getPowerAutomateDelegatedToken } from '@/lib/ppToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache5min, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'

const enableApiLogging = process.env.ENABLE_API_LOGGING === 'true';

/**
 * GET /api/power-platform/flow-definition
 * Fetch the full definition (triggers + actions + connectionReferences) for a single flow.
 *
 * NOTE: Kept on the legacy api.flow.microsoft.com endpoint intentionally.
 * As of Power Platform API version 2024-10-01, there is NO documented "Get Cloud Flow"
 * endpoint under https://api.powerplatform.com/powerautomate/... — only a list endpoint
 * (List Cloud Flows) is published, and its response schema is not documented, so we
 * cannot rely on it to return the full workflow `definition` JSON needed to render the
 * flow diagram. When Microsoft publishes a Get Cloud Flow (or fully documents the list
 * response including `properties.definition`), migrate this route to Power Platform API
 * with `getPowerPlatformDelegatedToken()` and permission `PowerAutomate.Flows.Read`.
 *
 * Reference (legacy): GET https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/{environmentId}/flows/{flowId}?api-version=2016-11-01
 *
 * Query params:
 *   environmentId  - Power Platform environment ID
 *   flowId         - Flow workflowId (Dataverse GUID from flow.workflowId, or legacy flow name)
 *
 * Permissions required: Power Automate Service delegated access (service.flow.microsoft.com audience)
 */
export async function GET(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { searchParams } = new URL(request.url)
    const environmentId = searchParams.get('environmentId')
    const flowId = searchParams.get('flowId')

    if (!environmentId || !flowId) {
      return Response.json({ error: 'environmentId and flowId are required' }, { status: 400 })
    }

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken) {
      return Response.json({ error: 'No access token available', requiresAuth: true }, { status: 401 })
    }

    let paToken
    try {
      paToken = await getPowerAutomateDelegatedToken({
        userAccessToken: accessToken,
        userIdToken: idToken,
        refreshToken
      })
      if (enableApiLogging) {
        logger.debug('[Flow Definition API] Acquired Power Automate token');
      }
    } catch (err) {
      console.error('[Flow Definition API] Failed to get delegated token:', err);
      return toClientError(err, { fallback: "Failed to acquire Power Automate token.", status: 401, extra: { requiresAuth: true } });
    }

    const data = await cache5min(scopeCacheKey(`power-platform:flow-definition:${environmentId}:${flowId}`, session), async () => {
      const apiUrl = `https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/${environmentId}/flows/${flowId}?api-version=2016-11-01`;
      const response = await fetch(apiUrl, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${paToken}`,
          'Accept': 'application/json',
          'Content-Type': 'application/json'
        },
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Failed to fetch flow: ${response.status} ${response.statusText} - ${errorText.substring(0, 200)}`);
      }

      const flow = await response.json();
      // Return just the definition to keep the payload small
      return {
        definition: flow?.properties?.definition ?? null,
        connectionReferences: flow?.properties?.connectionReferences ?? null,
      };
    });

    return Response.json(data, { status: 200 });

  } catch (error) {
    console.error('[Flow Definition API] Unexpected error:', error);
    return toClientError(error, { fallback: "Internal server error", status: 500 });
  }
}
