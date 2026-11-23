import { UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { getServerTokens } from '@/lib/getServerToken'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import { getEnvironmentInstanceUrl, normalizeDataverseWebApiBase } from '@/lib/powerPlatformDesktopFlows'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'

const DATAVERSE_API_VERSION = 'v9.2'

/**
 * Either the Dataverse collection payload (`value`) or the short-circuit
 * count-only shape this route returns when `$count=true`.
 */
type DesktopFlowsResult = { value?: unknown[]; count?: number }

const QuerySchema = z
  .object({
    environmentId: z.string().min(1),
    count: z.string().optional(),
    $count: z.string().optional(),
  })
  .passthrough()

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const parsedQuery = QuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams))
    if (!parsedQuery.success) {
      return NextResponse.json(
        { error: 'Invalid query parameters', details: parsedQuery.error.flatten() },
        { status: 400 }
      )
    }

    const environmentId = parsedQuery.data.environmentId
    const countOnly = parsedQuery.data.$count === 'true' || parsedQuery.data.count === 'true'

    // Match the Cloud Flows route validation (GUID or Default-GUID)
    const guidWithPrefixRegex = /^(Default-)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
    if (!guidWithPrefixRegex.test(environmentId)) {
      return NextResponse.json(
        {
          error: 'Invalid environment ID format',
          details: `Received: ${environmentId}. Expected a GUID or "Default-GUID" format.`,
        },
        { status: 400 }
      )
    }

    const instanceUrl = await getEnvironmentInstanceUrl(environmentId)
    if (!instanceUrl) {
      return NextResponse.json(
        {
          error: 'This environment does not have a Dataverse instance URL available',
          details:
            'Desktop flows are stored in Dataverse. Ensure this environment has Dataverse provisioned and that linkedEnvironmentMetadata.instanceUrl is available.',
        },
        { status: 400 }
      )
    }

    const webApiBase = normalizeDataverseWebApiBase(instanceUrl)

    // Hoist these outside the cache callback so we can return proper HTTP responses
    const { accessToken: userAccessToken, idToken: userIdToken, refreshToken } =
      await getServerTokens()

    if (!userAccessToken && !userIdToken && !refreshToken) {
      return NextResponse.json(
        { error: 'No user token available. Please sign out and sign in again.', requiresReauth: true },
        { status: 401 }
      )
    }

    let dataverseToken: string
    try {
      dataverseToken = await getDataverseDelegatedToken({
        userAccessToken,
        userIdToken,
        refreshToken,
        instanceUrl: webApiBase,
      })
    } catch (tokenErr) {
      return toClientError(tokenErr, {
        fallback:
          'Failed to acquire Dataverse token. You may need to sign out and sign back in, or an admin may need to grant the required Dataverse permissions.',
        logPrefix: 'Desktop Flows',
        extra: { requiresReauth: true },
        status: 401,
      })
    }

    const result = await cache10min(
      scopeCacheKey(`power-platform:desktop-flows:${environmentId}:${countOnly}`, session),
      async (): Promise<DesktopFlowsResult> => {

        const url = new URL(`${webApiBase}/api/data/${DATAVERSE_API_VERSION}/workflows`)
        url.searchParams.set('$filter', 'category eq 6')
        url.searchParams.set('$select', 'name,workflowid,createdon,modifiedon,statecode,statuscode')
        url.searchParams.set('$orderby', 'name')

        const response = await fetch(url.toString(), {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${dataverseToken}`,
            Accept: 'application/json',
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
          },
        })

        if (response.status === 204) return countOnly ? { count: 0 } : { value: [] }
        if (!response.ok) {
          const text = await response.text()
          let detail = text
          try {
            const parsed = JSON.parse(text)
            detail = parsed?.error?.message || parsed?.message || text
          } catch { /* ignore */ }
          throw new Error(`Dataverse returned ${response.status}: ${detail}`)
        }
        return (await response.json()) as DesktopFlowsResult
      }
    )

    if (countOnly) {
      const count = Array.isArray(result?.value) ? result.value.length : 0
      return NextResponse.json({ count })
    }
    return NextResponse.json(result)
  } catch (error) {
    return toClientError(error, { fallback: 'Unexpected error fetching desktop flows', status: 500 })
  }
}
