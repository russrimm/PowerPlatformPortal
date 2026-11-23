import { NextRequest, NextResponse } from 'next/server'
import { toClientError } from '@/lib/api-errors'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getGraphDelegatedToken } from '@/lib/graphClient'
import { getServerTokens } from '@/lib/getServerToken'
import { cache10min } from '@/lib/cache'
import { collectGraphPages, resolveNextLink } from '@/lib/graphPagination'
import { fetchGraphWithRetry } from '@/lib/graphFetch'
import { escapeODataLiteral } from '@/lib/validators'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type PrincipalType = 'User' | 'Group' | 'ServicePrincipal'

interface PrincipalOption {
  id: string
  displayName: string
  principalType: PrincipalType
  subtitle?: string
}

interface GraphCollectionResponse<T> {
  value?: T[]
  '@odata.nextLink'?: string
}

function buildCollectionUrl(resource: 'users' | 'groups' | 'servicePrincipals', select: string, search?: string): string {
  const url = new URL(`https://graph.microsoft.com/v1.0/${resource}`)
  url.searchParams.set('$select', select)
  url.searchParams.set('$top', '999')

  const term = (search || '').trim()
  if (!term) {
    return url.toString()
  }

  const escaped = escapeODataLiteral(term)
  if (resource === 'users') {
    url.searchParams.set(
      '$filter',
      `startswith(displayName,'${escaped}') or startswith(userPrincipalName,'${escaped}')`
    )
  } else {
    url.searchParams.set('$filter', `startswith(displayName,'${escaped}')`)
  }

  return url.toString()
}

async function fetchGraphPaged<T>(
  token: string,
  initialUrl: string,
  maxItems: number
): Promise<T[]> {
  // Previously a hand-rolled walk. `collectGraphPages` now owns the item cap;
  // routing the fetch through `fetchGraphWithRetry` also means a 429 from a
  // directory search is retried with Retry-After instead of surfacing as a
  // failed lookup.
  let currentUrl = initialUrl
  const { items } = await collectGraphPages<T>(async (nextLink) => {
    currentUrl = nextLink ? resolveNextLink(nextLink, currentUrl) : initialUrl

    const response = await fetchGraphWithRetry(currentUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ConsistencyLevel: 'eventual',
      },
    })

    if (!response.ok) {
      const details = await response.text().catch(() => '')
      throw new Error(`Graph request failed (${response.status}): ${details || 'Unknown error'}`)
    }

    return (await response.json()) as GraphCollectionResponse<T>
  }, { maxItems, maxPages: 20, label: 'role-assignments principals' })

  // `collectGraphPages` keeps the page that crosses the cap whole; the caller's
  // contract is at most `maxItems`.
  return items.slice(0, maxItems)
}

export async function GET(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    const token = await getGraphDelegatedToken({
      userAccessToken: accessToken ?? undefined,
      userIdToken: idToken ?? undefined,
      refreshToken: refreshToken ?? undefined,
    })

    const { searchParams } = new URL(request.url)
    const searchRaw = (searchParams.get('search') || '').trim()
    const maxItems = Number.parseInt(searchParams.get('maxItems') || '1000', 10)
    const boundedMaxItems = Number.isFinite(maxItems)
      ? Math.min(Math.max(maxItems, 100), 5000)
      : 1000

    const [users, groups, servicePrincipals] = await Promise.all([
      fetchGraphPaged<{ id?: string; displayName?: string; userPrincipalName?: string; mail?: string }>(
        token,
        buildCollectionUrl('users', 'id,displayName,userPrincipalName,mail', searchRaw),
        boundedMaxItems
      ),
      fetchGraphPaged<{ id?: string; displayName?: string; mail?: string }>(
        token,
        buildCollectionUrl('groups', 'id,displayName,mail', searchRaw),
        boundedMaxItems
      ),
      fetchGraphPaged<{ id?: string; displayName?: string; appId?: string }>(
        token,
        buildCollectionUrl('servicePrincipals', 'id,displayName,appId', searchRaw),
        boundedMaxItems
      ),
    ])

    const mappedUsers: PrincipalOption[] = users
      .filter((u) => Boolean(u.id && u.displayName))
      .map((u) => ({
        id: u.id!,
        displayName: u.displayName!,
        principalType: 'User' as const,
        subtitle: u.userPrincipalName || u.mail || undefined,
      }))

    const mappedGroups: PrincipalOption[] = groups
      .filter((g) => Boolean(g.id && g.displayName))
      .map((g) => ({
        id: g.id!,
        displayName: g.displayName!,
        principalType: 'Group' as const,
        subtitle: g.mail || undefined,
      }))

    const mappedServicePrincipals: PrincipalOption[] = servicePrincipals
      .filter((sp) => Boolean(sp.id && sp.displayName))
      .map((sp) => ({
        id: sp.id!,
        displayName: sp.displayName!,
        principalType: 'ServicePrincipal' as const,
        subtitle: sp.appId ? `App ID: ${sp.appId}` : undefined,
      }))

    const principals = [...mappedUsers, ...mappedGroups, ...mappedServicePrincipals].sort((a, b) =>
      a.displayName.localeCompare(b.displayName)
    )

    return NextResponse.json({
      value: principals,
      counts: {
        users: mappedUsers.length,
        groups: mappedGroups.length,
        servicePrincipals: mappedServicePrincipals.length,
        total: principals.length,
      },
    })
  } catch (error) {
    console.error('[Power Platform role principals] Error:', error)
    return toClientError(error, { fallback: "Failed to load tenant principals", status: 500 })
  }
}
