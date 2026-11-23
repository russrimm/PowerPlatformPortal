import type { NextRequest } from 'next/server'
import { getServerTokens } from '@/lib/getServerToken';
import { getPowerAppsServiceDelegatedToken } from '@/lib/ppToken';
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'

interface ConsentFailure {
  consentRequired?: boolean
  reason?: string
}

interface PowerAppsConnector {
  id?: string
  name?: string
  type?: string
  properties?: {
    displayName?: string
    iconUri?: string
    iconUrl?: string
    publisher?: string
    tier?: string
    connectorType?: string
    createdTime?: string
    changedTime?: string
  }
}

interface PowerAppsConnectorsResponse {
  value?: PowerAppsConnector[]
  _timeout?: boolean
}

export async function GET(request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {

    // Extract environment ID from query parameters
    const { searchParams } = new URL(request.url);
    let environmentId = searchParams.get('environmentId');

    if (!environmentId) {
      return Response.json({ error: 'Environment ID is required' }, { status: 400 });
    }
    
    // Normalize to either a GUID or a prefixed ID like `Default-<guid>` (matches common Power Platform env IDs)
    const guid36 = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})'
    const guid32 = '([0-9a-f]{32})'
    const envIdRegex = new RegExp(`((?:[A-Za-z]+-)?)${guid36}|((?:[A-Za-z]+-)?)${guid32}`, 'i')
    const match = environmentId.match(envIdRegex)

    if (!match) {
      console.warn(`[Connectors API] Could not extract environment ID from: ${environmentId}`);
      return Response.json({ error: 'Invalid environment ID format' }, { status: 400 });
    }

    if (match[1] && match[2]) {
      // prefix + 36-char GUID
      environmentId = `${match[1]}${match[2]}`
    } else if (match[3] && match[4]) {
      // prefix + 32-hex GUID (rare)
      environmentId = `${match[3]}${match[4]}`
    } else {
      environmentId = match[0]
    }

    // Get delegated Power Platform token using OBO
    let token;
    try {
      const { accessToken: userAccessToken, idToken: userIdToken, refreshToken } = await getServerTokens();
      
      if (!userAccessToken) {
        return Response.json({ 
          error: 'No access token available',
          message: 'This can happen after dev server restart. Please sign out and sign back in.',
          requiresReauth: true
        }, { status: 401 });
      }
      
      token = await getPowerAppsServiceDelegatedToken({
        userAccessToken,
        userIdToken,
        refreshToken,
      });
    } catch (err) {
      console.error('[Connectors API] Failed to get delegated token:', err);
      // Consent failures (AADSTS65001) are a tenant configuration problem, not a dead
      // session. Flag them as `consentRequired` so apiClient shows an actionable error
      // instead of force-signing the user out and bouncing them to the home page.
      const message = err instanceof Error ? err.message : String(err);
      const consentFailure = err as ConsentFailure;
      if (
        consentFailure.consentRequired ||
        (consentFailure.reason === 'consent_required') ||
        message.includes('AADSTS65001') ||
        message.includes('AADSTS50013') ||
        message.toLowerCase().includes('has not consented') ||
        message.toLowerCase().includes('signature validation')
      ) {
        return toClientError(err, {
          fallback: 'Admin consent is required for the PowerApps Service API. An Entra administrator must grant the delegated permissions for application 475226c6-020e-4fb2-8a90-7a972cbfc1d4 on this app registration.',
          status: 403,
          extra: { consentRequired: true },
          logPrefix: 'Connectors API',
        });
      }
      return toClientError(err, { fallback: "Failed to acquire Power Platform token. You may need to sign out and sign in again to consent to Power Platform API access.", status: 401, extra: { requiresAuth: true } });
    }

    const data = await cache10min(scopeCacheKey(`power-platform:connectors:${environmentId}`, session), async () => {
      // Use the PowerApps management API with environment as a $filter param.
      const params = new URLSearchParams({
        'api-version': '2016-11-01',
        '$filter': `environment eq '${environmentId}'`,
        'showApisWithToS': 'true',
        'hideDlpExemptApis': 'false',
      })
      const apiUrl = `https://api.powerapps.com/providers/Microsoft.PowerApps/apis?${params.toString()}`;

      // Retry up to 3 times on transient 5xx/504 errors
      let lastError: Error | null = null
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) {
          await new Promise(resolve => setTimeout(resolve, 1000 * attempt))
        }
        let response: Response
        try {
          response = await fetch(apiUrl, {
            method: 'GET',
            headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json', 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(30_000),
          })
        } catch (fetchErr) {
          lastError = fetchErr instanceof Error ? fetchErr : new Error(String(fetchErr))
          continue
        }

        if (response.status === 204) return { value: [] }

        // Retry on gateway/server errors
        if (response.status === 502 || response.status === 503 || response.status === 504) {
          lastError = new Error(`Upstream returned ${response.status}`)
          continue
        }

        if (!response.ok) {
          const errorText = await response.text()
          throw new Error(`Failed to fetch connectors: ${response.status} ${errorText.substring(0, 200)}`)
        }

        const rawData = await response.json() as PowerAppsConnectorsResponse
        if (rawData.value && Array.isArray(rawData.value)) {
          const seen = new Set<string>()
          rawData.value = rawData.value
            .filter((c: PowerAppsConnector) => {
              if (!c.id || seen.has(c.id)) return false
              seen.add(c.id)
              return true
            })
            .map((c: PowerAppsConnector) => ({
              id: c.id,
              name: c.name,
              type: c.type,
              properties: {
                displayName: c.properties?.displayName,
                iconUri: c.properties?.iconUri,
                iconUrl: c.properties?.iconUrl,
                publisher: c.properties?.publisher,
                tier: c.properties?.tier,
                connectorType: c.properties?.connectorType,
                createdTime: c.properties?.createdTime,
                changedTime: c.properties?.changedTime,
              },
            }))
        }
        return rawData
      }

      // All retries exhausted — return empty so callers degrade gracefully instead of erroring
      console.warn(`[Connectors API] All retries failed for environment ${environmentId}:`, lastError?.message)
      return { value: [], _timeout: true }
    });
    return Response.json(data);
  } catch (error) {
    console.error('[Connectors API] Unexpected error:', error);
    console.error('[Connectors API] Error stack:', error instanceof Error ? error.stack : undefined);
    return toClientError(error, { fallback: "Internal server error", status: 500 });
  }
}
