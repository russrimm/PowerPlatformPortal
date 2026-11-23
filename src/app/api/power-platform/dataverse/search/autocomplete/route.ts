import { NextResponse } from 'next/server'
import { z } from 'zod'

import { withRouteTemplate } from '@/lib/routeTemplate'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { dataverseRequest } from '@/lib/upstream/dataverseRequest'
import { dataverseUrlSchema } from '@/lib/validators'

// SECURITY (HI-11): pin instanceUrl to canonical Dataverse hostnames to block SSRF / host-targeting.
const SearchAutocompleteSchema = z.object({
  instanceUrl: dataverseUrlSchema,
  query: z.union([
    z.string().min(1),
    z.record(z.string(), z.unknown()),
  ]),
  apiVersion: z.enum(['v1.0', 'v2.0']).optional(),
})

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const POST = withRouteTemplate(async ({ request }) => {
  const body = await request.json().catch(() => null)
  const parsed = SearchAutocompleteSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request body', details: parsed.error.flatten() }, { status: 400 })
  }

  const { instanceUrl, query, apiVersion = 'v2.0' } = parsed.data
  const token = await getDataverseTokenForUser(instanceUrl)
  if (!token) {
    return NextResponse.json({ error: 'Failed to acquire Dataverse token' }, { status: 401 })
  }

  const normalizedBase = instanceUrl.replace(/\/$/, '')
  const payload = typeof query === 'string' ? { search: query } : query

  const primary = await dataverseRequest(`${normalizedBase}/api/search/${apiVersion}/autocomplete`, {
    method: 'POST',
    token,
    body: payload,
    headers: {
      'Content-Type': 'application/json',
    },
  })

  if (!primary.ok && apiVersion === 'v2.0') {
    const fallback = await dataverseRequest(`${normalizedBase}/api/search/v1.0/autocomplete`, {
      method: 'POST',
      token,
      body: payload,
      headers: {
        'Content-Type': 'application/json',
      },
    })

    if (fallback.ok) {
      return NextResponse.json(fallback.data)
    }

    return NextResponse.json({
      error: 'Dataverse autocomplete failed',
      status: fallback.status,
      details: fallback.error?.raw,
      hint: fallback.error?.hint,
    }, { status: fallback.status })
  }

  if (!primary.ok) {
    return NextResponse.json({
      error: 'Dataverse autocomplete failed',
      status: primary.status,
      details: primary.error?.raw,
      hint: primary.error?.hint,
    }, { status: primary.status })
  }

  return NextResponse.json(primary.data)
}, {
  permission: 'portal.read',
  errorMessage: 'Failed to execute Dataverse autocomplete',
})
