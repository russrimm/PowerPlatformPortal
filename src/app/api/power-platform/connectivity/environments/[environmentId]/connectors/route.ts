// GET /api/power-platform/connectivity/environments/[environmentId]/connectors
//
// Connector Catalog API — lists the connectors available in an environment along with
// the identifiers used in an Advanced Connector Policy `AllowedConnectorList`
// (`id` → AllowedConnector, operation IDs → AllowedActions).
//
// https://learn.microsoft.com/en-us/rest/api/power-platform/connectivity/connectors/list-connectors
//
// The catalog operations require BOTH the environment ID in the path AND an OData
// $filter naming the same environment.

import { NextRequest, NextResponse } from 'next/server'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'

export const runtime = 'nodejs'

const PP_API_BASE = 'https://api.powerplatform.com'
const DEFAULT_API_VERSION = '2024-10-01'
// Power Platform environment IDs are GUIDs, optionally prefixed (e.g. `Default-<guid>`).
const ENVIRONMENT_ID_RE =
  /^(?:[A-Za-z0-9]+-)?[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const API_VERSION_RE = /^\d{4}-\d{2}-\d{2}(?:-preview)?$/

interface RouteContext {
  params: Promise<{ environmentId: string }>
}

interface RawConnector {
  id?: string
  name?: string
  type?: string
  properties?: Record<string, unknown>
}

export async function GET(request: NextRequest, context: RouteContext) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { environmentId } = await context.params
  if (!environmentId || !ENVIRONMENT_ID_RE.test(environmentId)) {
    return NextResponse.json(
      { error: 'Invalid environmentId (expected a Power Platform environment GUID)' },
      { status: 400 }
    )
  }

  const requestedApiVersion = new URL(request.url).searchParams.get('api-version')
  if (requestedApiVersion && !API_VERSION_RE.test(requestedApiVersion)) {
    return NextResponse.json({ error: 'Invalid api-version' }, { status: 400 })
  }
  const apiVersion = requestedApiVersion ?? DEFAULT_API_VERSION

  try {
    const data = await cache10min(
      scopeCacheKey(`pp:connectivity-connectors:${environmentId}:${apiVersion}`, session),
      async () => {
        const { accessToken, idToken, refreshToken } = await getServerTokens()
        const token = await getPowerPlatformDelegatedToken({
          userAccessToken: accessToken,
          userIdToken: idToken,
          refreshToken,
        })
        if (!token) throw new Error('Failed to obtain Power Platform delegated token')

        const url = new URL(
          `${PP_API_BASE}/connectivity/environments/${encodeURIComponent(environmentId)}/connectors`
        )
        url.searchParams.set('$filter', `environment eq '${environmentId}'`)
        url.searchParams.set('api-version', apiVersion)

        const response = await fetch(url.toString(), {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(30_000),
        })

        if (!response.ok) {
          const detail = await response.text().catch(() => '')
          throw new Error(
            `Connector catalog request failed (${response.status})${detail ? `: ${detail.substring(0, 300)}` : ''}`
          )
        }

        const payload = await response.json()
        const connectors: RawConnector[] = Array.isArray(payload?.value) ? payload.value : []

        const value = connectors.map((connector) => {
          const properties = connector.properties ?? {}
          return {
            // `id` is the exact value to use as `AllowedConnector` in an ACP rule set.
            id: connector.id,
            name: connector.name,
            type: connector.type,
            displayName: (properties.displayName as string) ?? connector.name,
            description: properties.description as string | undefined,
            iconUri:
              (properties.iconUri as string | undefined) ??
              (properties.iconUrl as string | undefined),
            publisher: properties.publisher as string | undefined,
            tier: properties.tier as string | undefined,
            connectorType: properties.connectorType as string | undefined,
            capabilities: Array.isArray(properties.capabilities) ? properties.capabilities : [],
            createdTime: properties.createdTime as string | undefined,
            changedTime: properties.changedTime as string | undefined,
          }
        })

        return { value, total: value.length, environmentId, apiVersion }
      }
    )

    return NextResponse.json(data)
  } catch (error) {
    console.error('[Connectivity Connectors] List error:', error)
    return toClientError(error, {
      fallback: 'Failed to list connectors for the environment',
      status: 500,
    })
  }
}
