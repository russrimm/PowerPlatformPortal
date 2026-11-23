import { NextResponse } from 'next/server'
import { z } from 'zod'

import { withRouteTemplate } from '@/lib/routeTemplate'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { walkODataPages } from '@/lib/dataversePagination'
import { dataverseRequest } from '@/lib/upstream/dataverseRequest'
import { dataverseUrlSchema } from '@/lib/validators'

type QueryAllFailure = Awaited<ReturnType<typeof dataverseRequest>>

class QueryAllUpstreamError extends Error {
  constructor(readonly response: QueryAllFailure) {
    super(`Dataverse query-all failed with HTTP ${response.status}`)
  }
}

// SECURITY (HI-11): pin instanceUrl to canonical Dataverse hostnames to block SSRF / host-targeting.
const QueryAllSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  query: z.string().min(1),
  maxPages: z.number().int().min(1).max(100).optional(),
  maxRecords: z.number().int().min(1).max(50000).optional(),
})

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function normalizeQueryPath(query: string): string {
  const trimmed = query.trim()
  if (/^https?:\/\//i.test(trimmed)) {
    const url = new URL(trimmed)
    return `${url.pathname}${url.search}`
  }

  if (trimmed.startsWith('/api/data/')) {
    return trimmed
  }

  if (trimmed.startsWith('api/data/')) {
    return `/${trimmed}`
  }

  if (trimmed.startsWith('/')) {
    return `/api/data/v9.2${trimmed}`
  }

  return `/api/data/v9.2/${trimmed}`
}

export const POST = withRouteTemplate(async ({ request }) => {
  const body = await request.json().catch(() => null)
  const parsed = QueryAllSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request body', details: parsed.error.flatten() }, { status: 400 })
  }

  const { instanceUrl, query, maxPages = 20, maxRecords = 10000 } = parsed.data
  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) {
    return NextResponse.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
  }

  const normalizedBase = instanceUrl.replace(/\/$/, '')
  const walk = await walkODataPages<unknown>({
    initialUrl: `${normalizedBase}${normalizeQueryPath(query)}`,
    allowedOrigin: normalizedBase,
    pathPrefix: '/api/data/',
    maxPages,
    maxItems: maxRecords,
    onError: 'partial',
    label: 'dataverse-query-all',
    fetchPage: async (url) => {
      // dataverseRequest already retries 429/5xx and honors Retry-After.
      const response = await dataverseRequest<{ value?: unknown[]; '@odata.nextLink'?: string }>(url, {
        method: 'GET',
        token,
        headers: {
          Accept: 'application/json',
        },
      })
      if (!response.ok) throw new QueryAllUpstreamError(response)
      return response.data ?? {}
    },
  })

  if (walk.error instanceof QueryAllUpstreamError) {
    const { response } = walk.error
    return NextResponse.json({
      error: 'Dataverse query-all failed',
      status: response.status,
      details: response.error?.raw,
      hint: response.error?.hint,
      partialCount: walk.itemCount,
      pagesFetched: walk.pagesFetched,
    }, { status: response.status })
  }
  if (walk.error) throw walk.error

  const rows = walk.items
  const pagesFetched = walk.pagesFetched
  const limitedRows = rows.slice(0, maxRecords)
  return NextResponse.json({
    value: limitedRows,
    count: limitedRows.length,
    pagesFetched,
    truncated:
      rows.length > maxRecords || pagesFetched >= maxPages || walk.stopReason === 'invalid_next_link',
    limits: {
      maxPages,
      maxRecords,
    },
  })
}, {
  permission: 'portal.read',
  errorMessage: 'Failed to execute Dataverse query-all',
})
