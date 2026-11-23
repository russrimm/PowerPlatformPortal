import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'

export const PP_API_BASE = 'https://api.powerplatform.com'
export const API_VERSION = '2022-03-01-preview'
const RBAC_API_VERSIONS = [API_VERSION, '2024-10-01'] as const

export const RoleAssignmentQuerySchema = z.object({
  top: z.string().trim().optional(),
  filter: z.string().trim().optional(),
})

export const RoleAssignmentCreateSchema = z.object({
  principalObjectId: z.string().trim().min(1),
  principalType: z.string().trim().min(1),
  roleDefinitionId: z.string().trim().min(1),
  scope: z.string().trim().min(1),
})

export const BuiltInPowerPlatformRoles = [
  {
    roleDefinitionId: '95e94555-018c-447b-8691-bdac8e12211e',
    roleDefinitionName: 'Power Platform role-based access control administrator',
    scopeTemplate: '/tenants/{0}',
  },
  {
    roleDefinitionId: 'c886ad2e-27f7-4874-8381-5849b8d8a090',
    roleDefinitionName: 'Power Platform reader',
    scopeTemplate: '/tenants/{0}',
  },
  {
    roleDefinitionId: 'ff954d61-a89a-4fbe-ace9-01c367b89f87',
    roleDefinitionName: 'Power Platform contributor',
    scopeTemplate: '/tenants/{0}',
  },
  {
    roleDefinitionId: '0cb07c69-1631-4725-ab35-e59e001c51ea',
    roleDefinitionName: 'Power Platform owner',
    scopeTemplate: '/tenants/{0}',
  },
] as const

export async function getPowerPlatformTokenForUser(): Promise<string> {
  const { accessToken, idToken, refreshToken } = await getServerTokens()
  const token = await getPowerPlatformDelegatedToken({
    userAccessToken: accessToken,
    userIdToken: idToken,
    refreshToken,
  })

  if (!token) {
    throw new Error('Failed to acquire Power Platform token')
  }

  return token
}

function buildUrl(path: string, apiVersion: string, query?: URLSearchParams): string {
  const queryParams = new URLSearchParams(query?.toString())
  queryParams.set('api-version', apiVersion)
  return `${PP_API_BASE}${path}?${queryParams.toString()}`
}

function getPathCandidates(path: string): string[] {
  const candidates = new Set<string>([path])

  // Some tenants currently resolve only lowercase RBAC nouns.
  candidates.add(path.replace('roleAssignments', 'roleassignments'))
  candidates.add(path.replace('roleDefinitions', 'roledefinitions'))

  return Array.from(candidates)
}

export async function proxyRbacRequest(options: {
  method: 'GET' | 'POST' | 'DELETE'
  path: string
  query?: URLSearchParams
  /** Pre-fetched token — pass this when calling inside unstable_cache to avoid cookies() inside cache */
  token?: string
  body?: unknown
}): Promise<NextResponse> {
  const token = options.token ?? (await getPowerPlatformTokenForUser())
  const pathCandidates = options.method === 'GET' ? getPathCandidates(options.path) : [options.path]
  const versionCandidates = options.method === 'GET' ? RBAC_API_VERSIONS : [API_VERSION]

  const attempts: Array<{ path: string; version: string }> = []
  for (const pathCandidate of pathCandidates) {
    for (const versionCandidate of versionCandidates) {
      attempts.push({ path: pathCandidate, version: versionCandidate })
    }
  }

  let response: Response | null = null
  for (let i = 0; i < attempts.length; i += 1) {
    const attempt = attempts[i]
    response = await fetch(buildUrl(attempt.path, attempt.version, options.query), {
      method: options.method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        'x-ms-client-request-id': crypto.randomUUID(),
        'x-ms-correlation-id': crypto.randomUUID(),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    })

    if (response.ok || response.status === 204) {
      break
    }

    const canFallback =
      options.method === 'GET' &&
      (response.status === 400 || response.status === 404) &&
      i < attempts.length - 1

    if (!canFallback) {
      break
    }
  }

  if (!response) {
    throw new Error('No response returned from Power Platform RBAC API')
  }

  if (response.status === 204) {
    return new NextResponse(null, { status: 204 })
  }

  const contentType = response.headers.get('content-type') || ''
  const isJson = contentType.includes('application/json')
  const payload = isJson ? await response.json() : await response.text()

  if (!response.ok) {
    return NextResponse.json(
      {
        error: `Power Platform API error: ${response.status}`,
        details: payload,
        status: response.status,
      },
      { status: response.status }
    )
  }

  return NextResponse.json(payload, { status: response.status })
}
