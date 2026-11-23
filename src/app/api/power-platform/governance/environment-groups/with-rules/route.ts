/**
 * Aggregator for the Tenant Report: returns every environment group together
 * with its currently-applied governance rule set. Read-only. Used by the
 * tenant-reporting page to render the "Environment Groups & Rules" section
 * without making one fetch per group from the browser.
 */

import { NextResponse } from 'next/server'

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'

export const runtime = 'nodejs'

const PP_API_BASE = 'https://api.powerplatform.com'
const GROUPS_API_VERSION = '2022-03-01-preview'
const RULES_API_VERSION = '2021-10-01-preview'

const GROUP_FETCH_CONCURRENCY = 5

interface EnvironmentGroupSummary {
  id: string
  displayName?: string
  description?: string
  environmentCount?: number
  rules?: unknown
  rulesError?: string
  rulesStatus?: number
}

async function getDelegatedToken(): Promise<string> {
  const { accessToken, idToken, refreshToken } = await getServerTokens()
  const token = await getPowerPlatformDelegatedToken({
    userAccessToken: accessToken ?? undefined,
    userIdToken: idToken ?? undefined,
    refreshToken: refreshToken ?? undefined,
  })
  if (!token) throw new Error('PP_DELEGATED_TOKEN_ACQUIRE_FAILED')
  return token
}

async function fetchJson(url: string, token: string): Promise<{ ok: boolean; status: number; body: unknown }> {
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'x-ms-client-request-id': crypto.randomUUID(),
      'x-ms-correlation-id': crypto.randomUUID(),
    },
  })
  const contentType = response.headers.get('content-type') || ''
  const body = contentType.includes('application/json')
    ? await response.json().catch(() => null)
    : await response.text().catch(() => null)
  return { ok: response.ok, status: response.status, body }
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let cursor = 0
  const runners = new Array(Math.min(limit, Math.max(items.length, 1))).fill(0).map(async () => {
    while (true) {
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      results[index] = await worker(items[index])
    }
  })
  await Promise.all(runners)
  return results
}

export async function GET() {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  let token: string
  try {
    token = await getDelegatedToken()
  } catch {
    return NextResponse.json(
      {
        error: 'Power Platform delegated authentication is required. Please sign out and sign in again.',
        signInUrl: '/api/auth/signin',
      },
      { status: 401 }
    )
  }

  const listUrl = `${PP_API_BASE}/environmentmanagement/environmentGroups?api-version=${GROUPS_API_VERSION}`
  const list = await fetchJson(listUrl, token)
  if (!list.ok) {
    return NextResponse.json(
      {
        error: 'Failed to list environment groups',
        status: list.status,
        details: list.body,
      },
      { status: list.status >= 400 && list.status <= 599 ? list.status : 502 }
    )
  }

  const listBody = (list.body ?? {}) as { value?: unknown }
  const rawGroups = Array.isArray(listBody.value) ? listBody.value : []

  const groups: EnvironmentGroupSummary[] = await mapWithConcurrency(
    rawGroups,
    GROUP_FETCH_CONCURRENCY,
    async (raw) => {
      const group = (raw ?? {}) as Record<string, unknown>
      const id = String(group.id ?? '').trim()
      const props = (group.properties ?? {}) as Record<string, unknown>
      const summary: EnvironmentGroupSummary = {
        id,
        displayName:
          (typeof group.displayName === 'string' && group.displayName) ||
          (typeof props.displayName === 'string' && props.displayName) ||
          undefined,
        description:
          (typeof group.description === 'string' && group.description) ||
          (typeof props.description === 'string' && props.description) ||
          undefined,
        environmentCount: Array.isArray(props.environmentIds)
          ? (props.environmentIds as unknown[]).length
          : Array.isArray(group.environmentIds)
            ? (group.environmentIds as unknown[]).length
            : undefined,
      }

      if (!id) {
        summary.rulesError = 'Missing group id'
        return summary
      }

      const rulesUrl = `${PP_API_BASE}/governance/environmentGroups/${encodeURIComponent(
        id
      )}/ruleSets?api-version=${RULES_API_VERSION}`
      const rules = await fetchJson(rulesUrl, token)
      if (rules.ok) {
        summary.rules = rules.body
      } else {
        summary.rulesStatus = rules.status
        summary.rulesError =
          typeof rules.body === 'string'
            ? rules.body
            : `Failed to read rule set (HTTP ${rules.status})`
      }
      return summary
    }
  )

  return NextResponse.json({ count: groups.length, groups })
}
