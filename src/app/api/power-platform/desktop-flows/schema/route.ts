import { toClientError } from '@/lib/api-errors'
import { createErrorResponse, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { getServerTokens } from '@/lib/getServerToken'
import { getDataverseDelegatedToken } from '@/lib/ppToken'
import { getEnvironmentInstanceUrl, normalizeDataverseWebApiBase } from '@/lib/powerPlatformDesktopFlows'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { cache1hour, scopeCacheKey } from '@/lib/cache'

const GuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)

const QuerySchema = z
  .object({
    environmentId: z.string().min(1),
    workflowId: GuidSchema,
  })
  .passthrough()

type SchemaFetchResult = {
  ok: boolean
  status: number
  data: unknown | null
  error?: string
}

async function fetchSchemaValue(
  webApiBase: string,
  workflowId: string,
  token: string,
  type: 'inputs' | 'outputs'
): Promise<SchemaFetchResult> {
  const url = `${webApiBase}/api/data/v9.2/workflows(${workflowId})/${type}/$value`
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
    },
  })

  if (response.status === 204) {
    return { ok: true, status: 204, data: null }
  }

  if (!response.ok) {
    const text = await response.text()
    return { ok: false, status: response.status, data: null, error: text }
  }

  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('application/json')) {
    const json = (await response.json()) as unknown
    return { ok: true, status: response.status, data: json }
  }

  const text = await response.text()
  return { ok: true, status: response.status, data: text }
}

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

    const { environmentId, workflowId } = parsedQuery.data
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
    const { accessToken: userAccessToken, idToken: userIdToken, refreshToken } =
      await getServerTokens()

    if (!userAccessToken && !userIdToken && !refreshToken) {
      return NextResponse.json(
        { error: 'No user token available. Please sign out and sign in again.' },
        { status: 401 }
      )
    }

    const dataverseToken = await getDataverseDelegatedToken({
      userAccessToken,
      userIdToken,
      refreshToken,
      instanceUrl: webApiBase,
    })

    const [inputsResult, outputsResult] = await cache1hour(
      scopeCacheKey(`power-platform:desktop-flow-schema:${webApiBase}:${workflowId}`, session),
      () => Promise.all([
        fetchSchemaValue(webApiBase, workflowId, dataverseToken, 'inputs'),
        fetchSchemaValue(webApiBase, workflowId, dataverseToken, 'outputs'),
      ])
    )

    if (!inputsResult.ok && !outputsResult.ok) {
      return createErrorResponse('Failed to fetch desktop flow schemas', inputsResult.status || 500, {
        inputs: inputsResult.error,
        outputs: outputsResult.error,
      })
    }

    return NextResponse.json({
      inputs: inputsResult.data,
      outputs: outputsResult.data,
      errors: {
        inputs: inputsResult.ok ? null : inputsResult.error,
        outputs: outputsResult.ok ? null : outputsResult.error,
      },
    })
  } catch (error) {
    return toClientError(error, { fallback: 'Unexpected error fetching desktop flow schemas', status: 500 })
  }
}
