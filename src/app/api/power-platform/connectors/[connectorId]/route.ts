import type { NextRequest } from 'next/server'
import { auth } from '@/lib/auth'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'
import { getServerTokens } from '@/lib/getServerToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache1hour } from '@/lib/cache'
import { GUID_RE } from '@/lib/validators'
import { toClientErrorResponse } from '@/lib/api-errors'

export const runtime = 'nodejs'

type ConnectorRouteContext = {
  params: Promise<{ connectorId?: string }> | { connectorId?: string }
}

/**
 * GET /api/power-platform/connectors/[connectorId]?environmentId={environmentId}
 * 
 * Gets detailed information about a specific Power Platform connector by ID.
 * 
 * Microsoft Documentation:
 * https://learn.microsoft.com/en-us/rest/api/power-platform/connectivity/connectors/get-connector-by-id
 * 
 * GET https://api.powerplatform.com/connectivity/environments/{environmentId}/connectors/{connectorId}?$filter={$filter}&api-version=2022-03-01-preview
 * 
 * Returns connector details including:
 * - id, name, type
 * - properties: displayName, description, iconUri, tier, publisher, capabilities
 * - metadata: brandColor, version, allowSharing
 */
export async function GET(request: NextRequest, context: ConnectorRouteContext) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    // Authenticate
    const session = await auth()
    if (!session?.user?.email) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    const { connectorId: rawConnectorId } = (await context?.params) || {}
    const { searchParams } = new URL(request.url)
    const environmentId = searchParams.get('environmentId')
    const connectorId = rawConnectorId || searchParams.get('connectorId') || searchParams.get('id')

    if (!connectorId || connectorId === 'undefined' || connectorId === 'null') {
      return new Response(JSON.stringify({ error: 'Connector ID is required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // Connector IDs may be paths ("providers/.../{name}") or bare names. Restrict to safe chars + slashes.
    if (!/^[A-Za-z0-9._\-/]{1,256}$/.test(connectorId)) {
      return new Response(JSON.stringify({ error: 'Invalid connectorId' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    if (environmentId && !GUID_RE.test(environmentId)) {
      return new Response(JSON.stringify({ error: 'Invalid environmentId (must be a GUID)' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    if (!environmentId) {
      return new Response(JSON.stringify({ error: 'Environment ID is required as query parameter' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // Extract the actual connector name from either a raw name or a full ID path
    // Connector IDs from the list API can come as: /providers/Microsoft.PowerApps/apis/{connectorName}
    // But the detail API expects just the connector name.
    let decodedConnectorId = connectorId
    try {
      decodedConnectorId = decodeURIComponent(connectorId)
    } catch {
      decodedConnectorId = connectorId
    }

    let connectorName = decodedConnectorId
    if (typeof connectorName === 'string' && connectorName.includes('/')) {
      const parts = connectorName.split('/').filter(Boolean)
      connectorName = parts[parts.length - 1]
    }

    // Get tokens from server-side store
    const tokens = await getServerTokens()
    if (!tokens) {
      console.error('[Get Connector] Failed to retrieve tokens')
      return new Response(JSON.stringify({ error: 'Failed to retrieve tokens' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // Get delegated Power Platform token
    const ppToken = await getPowerPlatformDelegatedToken({
      userAccessToken: tokens.accessToken,
      userIdToken: tokens.idToken,
      refreshToken: tokens.refreshToken,
    })
    if (!ppToken) {
      console.error('[Get Connector] Failed to get Power Platform token')
      return new Response(JSON.stringify({ error: 'Failed to obtain Power Platform token' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // Build API URL - the $filter parameter is required per documentation
    const url = new URL(
      `https://api.powerplatform.com/connectivity/environments/${encodeURIComponent(environmentId)}/connectors/${encodeURIComponent(connectorName)}`
    )
    url.searchParams.set('$filter', `environment eq '${environmentId}'`)
    url.searchParams.set('api-version', '2022-03-01-preview')
    const apiUrl = url.toString()

    // Call Power Platform API
    const response = await fetch(apiUrl, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${ppToken}`,
        'Accept': 'application/json',
      },
    })

    const responseText = await response.text()

    if (!response.ok) {
      console.error(`[Get Connector] API error: ${response.status} ${response.statusText}`)
      console.error(`[Get Connector] Response body: ${responseText}`)
      return new Response(JSON.stringify({
        error: `Failed to fetch connector: ${response.statusText}`,
        details: responseText,
        status: response.status,
      }), {
        status: response.status,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    // Parse response
    let data
    try {
      data = JSON.parse(responseText)
    } catch (error) {
      console.error('[Get Connector] Failed to parse response:', error)
      return new Response(JSON.stringify({
        error: 'Failed to parse API response',
        details: responseText.substring(0, 500),
      }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    return new Response(JSON.stringify(data), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (error) {
    console.error('[Get Connector] Error:', error)
    return toClientErrorResponse(error, { fallback: "Internal server error", status: 500 })
  }
}
