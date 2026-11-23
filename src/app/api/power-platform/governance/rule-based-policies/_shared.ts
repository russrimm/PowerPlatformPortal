import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'

export const PP_API_BASE = 'https://api.powerplatform.com'
export const API_VERSION = '2024-10-01'

export const NonEmptyStringSchema = z.string().trim().min(1)

export const IncludeRuleSetCountsQuerySchema = z.object({
  includeRuleSetCounts: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
})

// `version` is optional: attaching an existing rule set to a policy only needs
// its id, and the service resolves the current version.
export const RuleSetSchema = z
  .object({
    id: NonEmptyStringSchema,
    version: NonEmptyStringSchema.optional(),
    inputs: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough()

export const PolicyRequestSchema = z
  .object({
    name: NonEmptyStringSchema,
    ruleSets: z.array(RuleSetSchema).optional(),
  })
  .passthrough()

export const PolicyAssignmentOverrideSchema = z
  .object({
    behaviorType: z.enum(['Exclude', 'Include', 'NotSpecified']).optional(),
    resourceId: NonEmptyStringSchema.optional(),
    resourceType: z
      .enum(['Environment', 'EnvironmentGroup', 'NotSpecified', 'Tenant'])
      .optional(),
  })
  .passthrough()

export const PolicyAssignmentRequestSchema = z
  .object({
    assignmentOverrides: z.array(PolicyAssignmentOverrideSchema).optional(),
  })
  .passthrough()

export function buildRuleBasedPoliciesUrl(
  path: string,
  query?: URLSearchParams,
  apiVersion: string = API_VERSION
): string {
  const queryParams = query ?? new URLSearchParams()
  queryParams.set('api-version', apiVersion)
  const queryString = queryParams.toString()
  return `${PP_API_BASE}${path}?${queryString}`
}

export async function getPowerPlatformTokenForUser(): Promise<string> {
  const { accessToken, idToken, refreshToken } = await getServerTokens()

  const ppToken = await getPowerPlatformDelegatedToken({
    userAccessToken: accessToken,
    userIdToken: idToken,
    refreshToken,
  })

  if (!ppToken) {
    throw new Error('Failed to obtain Power Platform delegated token')
  }

  return ppToken
}

/**
 * Same upstream call as `proxyRuleBasedPoliciesRequest`, but returns the parsed JSON
 * body so server-side aggregation routes can compose multiple Power Platform calls.
 * Throws on non-2xx so callers can use `Promise.allSettled` for partial results.
 */
export async function fetchRuleBasedPoliciesJson<T = unknown>(options: {
  method?: 'GET' | 'POST' | 'PATCH'
  path: string
  query?: URLSearchParams
  body?: unknown
  apiVersion?: string
  token?: string
}): Promise<T> {
  const token = options.token ?? (await getPowerPlatformTokenForUser())

  const response = await fetch(
    buildRuleBasedPoliciesUrl(options.path, options.query, options.apiVersion),
    {
      method: options.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(30_000),
    }
  )

  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(
      `Power Platform API ${response.status} for ${options.path}${detail ? `: ${detail.substring(0, 300)}` : ''}`
    )
  }

  if (response.status === 204) return {} as T
  return (await response.json()) as T
}

export async function proxyRuleBasedPoliciesRequest(options: {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  query?: URLSearchParams
  body?: unknown
  apiVersion?: string
}): Promise<NextResponse> {
  const token = await getPowerPlatformTokenForUser()

  const response = await fetch(
    buildRuleBasedPoliciesUrl(options.path, options.query, options.apiVersion),
    {
      method: options.method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    }
  )

  // DELETE assignments answers 204 No Content. The Response constructor rejects
  // a body on a null-body status, so return early before reading one.
  if (response.status === 204 || response.status === 205 || response.status === 304) {
    return new NextResponse(null, { status: response.status })
  }

  const contentType = response.headers.get('content-type') || ''
  const isJson = contentType.includes('application/json')
  const payload = isJson ? await response.json().catch(() => null) : await response.text()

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

  if (isJson) {
    return NextResponse.json(payload, { status: response.status })
  }

  return new NextResponse(typeof payload === 'string' ? payload : JSON.stringify(payload), {
    status: response.status,
    headers: {
      'Content-Type': contentType || 'application/json',
    },
  })
}
