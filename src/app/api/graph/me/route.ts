import { NextRequest, NextResponse } from 'next/server'
import { revalidateTag } from 'next/cache'
import { getGraphDelegatedToken } from '@/lib/graphClient'
import { getServerTokens } from '@/lib/getServerToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'
import { invalidBodyResponse } from '@/lib/invalidBodyResponse'
import { GraphMeProfilePatchSchema } from '@/lib/schemas/graph-profile'

/**
 * GET  /api/graph/me   — fetch the signed-in user's full editable profile.
 * PATCH /api/graph/me  — update a whitelisted subset of profile fields.
 *
 * Delegated auth (user context) required.
 *
 * Graph references:
 *   https://learn.microsoft.com/graph/api/user-get
 *   https://learn.microsoft.com/graph/api/user-update
 */

const PROFILE_SELECT = [
  'id',
  'displayName',
  'givenName',
  'surname',
  'userPrincipalName',
  'mail',
  'jobTitle',
  'department',
  'officeLocation',
  'companyName',
  'employeeId',
  'employeeType',
  'mobilePhone',
  'businessPhones',
  'preferredLanguage',
  'city',
  'state',
  'country',
  'streetAddress',
  'postalCode',
  'usageLocation',
  'aboutMe',
  'mySite',
  'preferredName',
  'skills',
  'interests',
  'pastProjects',
  'responsibilities',
  'schools',
  'birthday',
  'hireDate',
].join(',')

const ARRAY_FIELDS = new Set([
  'businessPhones',
  'skills',
  'interests',
  'pastProjects',
  'responsibilities',
  'schools',
])

const WRITABLE_FIELDS = new Set([
  'displayName',
  'givenName',
  'surname',
  'jobTitle',
  'department',
  'officeLocation',
  'mobilePhone',
  'businessPhones',
  'preferredLanguage',
  'city',
  'state',
  'country',
  'streetAddress',
  'postalCode',
  'aboutMe',
  'mySite',
  'preferredName',
  'skills',
  'interests',
  'pastProjects',
  'responsibilities',
  'schools',
])

async function resolveDelegatedToken(): Promise<string | NextResponse> {
  const { accessToken, idToken, refreshToken } = await getServerTokens()
  if (!accessToken) {
    return NextResponse.json({ error: 'No access token available' }, { status: 401 })
  }
  return getGraphDelegatedToken({
    userAccessToken: accessToken,
    userIdToken: idToken ?? undefined,
    refreshToken: refreshToken ?? undefined,
  })
}

async function fetchMeProfile(token: string): Promise<Record<string, unknown>> {
  const response = await fetch(
    `https://graph.microsoft.com/v1.0/me?$select=${PROFILE_SELECT}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    }
  )
  if (!response.ok) {
    const errorText = await response.text()
    throw new Error(`Graph API error: ${response.status} - ${errorText}`)
  }
  return response.json()
}

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  try {
    const tokenOrResponse = await resolveDelegatedToken()
    if (tokenOrResponse instanceof NextResponse) return tokenOrResponse
    const token = tokenOrResponse

    const url = new URL(req.url)
    const skipCache = url.searchParams.get('refresh') === '1'

    const user = skipCache
      ? await fetchMeProfile(token)
      : await cache10min(scopeCacheKey(`graph:me:${session.user?.email}`, session), () => fetchMeProfile(token))

    return NextResponse.json(user)
  } catch (error) {
    return toClientError(error, { fallback: 'Failed to fetch user information', logPrefix: 'Graph /me GET' })
  }
}

export async function PATCH(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const parsedBody = GraphMeProfilePatchSchema.safeParse(await req.json().catch(() => null))
  if (!parsedBody.success) return invalidBodyResponse(parsedBody.error)

  const sanitized = sanitizeProfilePatch(parsedBody.data)
  if (sanitized instanceof NextResponse) return sanitized
  if (Object.keys(sanitized).length === 0) {
    return NextResponse.json({ error: 'No editable fields supplied' }, { status: 400 })
  }

  try {
    const tokenOrResponse = await resolveDelegatedToken()
    if (tokenOrResponse instanceof NextResponse) return tokenOrResponse
    const token = tokenOrResponse

    const response = await fetch('https://graph.microsoft.com/v1.0/me', {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(sanitized),
    })

    if (!response.ok) {
      const errorText = await response.text()
      console.error('[Graph /me PATCH] Graph error', response.status, errorText)
      const status = response.status === 403 || response.status === 401 ? response.status : 502
      return NextResponse.json(
        { error: 'Failed to update profile' },
        { status }
      )
    }

    if (session.user?.email) {
      revalidateTag(`graph:me:${session.user.email}`, 'max')
    }

    // Graph returns 204 on success — re-fetch the canonical state.
    try {
      const fresh = await fetchMeProfile(token)
      return NextResponse.json({ updated: Object.keys(sanitized), profile: fresh })
    } catch {
      return NextResponse.json({ updated: Object.keys(sanitized) })
    }
  } catch (error) {
    return toClientError(error, { fallback: 'Failed to update profile', logPrefix: 'Graph /me PATCH' })
  }
}

function sanitizeProfilePatch(
  input: Record<string, unknown>
): Record<string, unknown> | NextResponse {
  const out: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(input)) {
    if (!WRITABLE_FIELDS.has(key)) continue

    if (ARRAY_FIELDS.has(key)) {
      if (value === null) {
        out[key] = []
        continue
      }
      if (!Array.isArray(value)) {
        return NextResponse.json(
          { error: `Field '${key}' must be an array of strings` },
          { status: 400 }
        )
      }
      const cleaned = value
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim())
        .filter((v) => v.length > 0 && v.length <= 256)
      // De-dupe while preserving order.
      const seen = new Set<string>()
      const unique: string[] = []
      for (const item of cleaned) {
        const lower = item.toLowerCase()
        if (seen.has(lower)) continue
        seen.add(lower)
        unique.push(item)
        if (unique.length >= 100) break
      }
      out[key] = unique
      continue
    }

    if (value === null) {
      out[key] = null
      continue
    }
    if (typeof value !== 'string') {
      return NextResponse.json(
        { error: `Field '${key}' must be a string` },
        { status: 400 }
      )
    }
    const trimmed = value.trim()
    if (trimmed.length > 2048) {
      return NextResponse.json(
        { error: `Field '${key}' exceeds maximum length` },
        { status: 400 }
      )
    }
    out[key] = trimmed.length === 0 ? null : trimmed
  }

  return out
}
