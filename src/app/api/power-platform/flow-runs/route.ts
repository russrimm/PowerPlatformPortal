import type { NextRequest } from 'next/server'
import { auth } from '@/lib/auth';
import { getServerTokens } from '@/lib/getServerToken';
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache5min, generateCacheKey, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'
import { logger } from '@/lib/logger'

export const runtime = 'nodejs';

/**
 * GET /api/power-platform/flow-runs
 * List flow runs for a specific cloud flow in an environment.
 *
 * Uses Power Platform API (api.powerplatform.com) — the modern endpoint.
 * Reference: https://learn.microsoft.com/en-us/rest/api/power-platform/powerautomate/flow-runs/list-flow-runs
 *
 *   GET https://api.powerplatform.com/powerautomate/environments/{environmentId}/flowRuns
 *       ?workflowId={workflowId}&api-version=2024-10-01
 *
 * Auth: delegated token for resource https://api.powerplatform.com/.default
 * Delegated permission: PowerAutomate.Flows.Read (Power Platform API app registration).
 *
 * Query params (from caller): environmentId, workflowId (both required)
 * `workflowId` MUST be the Dataverse workflow GUID (not the base-36 flow name used
 * by the legacy api.flow.microsoft.com endpoint). The flows list route already
 * surfaces `workflowId` on each flow, and the UI plumbs that field through.
 */

export async function GET(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const innerSession = await auth();
    if (!innerSession?.user?.email) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const environmentId = searchParams.get('environmentId');
    const workflowId = searchParams.get('workflowId');

    if (!environmentId || !workflowId) {
      return Response.json({ error: 'Missing environmentId or workflowId' }, { status: 400 });
    }

    logger.debug(`[Flow Runs] Fetching runs for env=${environmentId} workflow=${workflowId}`);

    // Get tokens from server-side store (outside cache — cannot use cookies() inside unstable_cache)
    const { accessToken, idToken, refreshToken } = await getServerTokens();

    if (!accessToken && !idToken && !refreshToken) {
      console.error('[Flow Runs] No tokens available in store');
      return Response.json({
        error: 'Authentication required',
        message: 'Please sign out and sign back in to refresh your session.'
      }, { status: 401 });
    }

    const token = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken,
      refreshToken: refreshToken,
    });
    if (!token) {
      return Response.json({
        error: 'Failed to acquire Power Platform API token',
        message: 'Ensure the Power Platform API delegated permission PowerAutomate.Flows.Read is granted and admin-consented for the app registration.',
        requiresAuth: true,
      }, { status: 401 });
    }

    const data = await cache5min(
      scopeCacheKey(generateCacheKey('pp:flow-runs', { environmentId, workflowId, user: innerSession.user.email }), session),
      async () => {
        const apiUrl = `https://api.powerplatform.com/powerautomate/environments/${environmentId}/flowRuns?workflowId=${encodeURIComponent(workflowId)}&api-version=2024-10-01`;
        logger.debug(`[Flow Runs] Calling: ${apiUrl}`);

        const response = await fetch(apiUrl, {
          headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json' },
        });

        logger.debug(`[Flow Runs] Response status: ${response.status}`);

        if (response.status === 204) {
          return { value: [], message: 'No flow runs found.' };
        }

        if (!response.ok) {
          const errorText = await response.text();
          console.error(`[Flow Runs] API error ${response.status}: ${errorText.substring(0, 500)}`);
          if (response.status === 404) {
            return { value: [], message: 'Flow not found or environment has no Dataverse database.' };
          }
          if (response.status === 403) {
            throw Object.assign(new Error('Forbidden'), {
              status: 403,
              details: 'The Power Platform API delegated permission PowerAutomate.Flows.Read may be missing or not admin-consented.',
            });
          }
          throw Object.assign(new Error(`Power Platform API error ${response.status}`), {
            status: response.status,
            details: errorText.substring(0, 500),
          });
        }

        const contentType = response.headers.get('content-type');
        if (!contentType?.includes('application/json')) {
          const text = await response.text();
          console.warn(`[Flow Runs] Non-JSON response: ${text.substring(0, 200)}`);
          return { value: [], message: 'Unexpected response format from API.' };
        }

        const json = await response.json();
        logger.debug(`[Flow Runs] Got ${json?.value?.length ?? 0} runs`);
        return json;
      }
    );

    return Response.json(data);

  } catch (error) {
    console.error('[Flow Runs] Error:', error);
    return toClientError(error, { fallback: "Internal server error", status: 500 });
  }
}
