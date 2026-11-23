import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'

export const PP_API_BASE = 'https://api.powerplatform.com'
export const API_VERSION = '2022-03-01-preview'

export const NonEmptyStringSchema = z.string().trim().min(1)

export const RuleSetSchema = z
  .object({
    id: NonEmptyStringSchema.optional(),
    lastModified: z.string().datetime().optional(),
    environmentFilter: z
      .object({
        type: NonEmptyStringSchema.optional(),
        values: z
          .array(
            z
              .object({
                id: NonEmptyStringSchema.optional(),
                name: NonEmptyStringSchema.optional(),
                type: NonEmptyStringSchema.optional(),
              })
              .passthrough()
          )
          .optional(),
      })
      .passthrough()
      .optional(),
    parameters: z
      .array(
        z
          .object({
            resourceType: NonEmptyStringSchema.optional(),
            type: NonEmptyStringSchema.optional(),
            hasStagedChanges: z.boolean().optional(),
            value: z
              .array(
                z
                  .object({
                    id: NonEmptyStringSchema.optional(),
                    value: z.string().optional(),
                  })
                  .passthrough()
              )
              .optional(),
          })
          .passthrough()
      )
      .optional(),
  })
  .passthrough()

export function buildGovernanceUrl(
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
 * Same upstream call as `proxyGovernanceRequest`, but returns the parsed body so
 * server-side routes can compose multiple governance calls (for example creating
 * a rule set and then resolving the new rule set id).
 */
export async function fetchGovernanceJson<T = unknown>(options: {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  query?: URLSearchParams
  body?: unknown
  apiVersion?: string
  token?: string
}): Promise<{ ok: boolean; status: number; body: T | string | null }> {
  const token = options.token ?? (await getPowerPlatformTokenForUser())

  const response = await fetch(
    buildGovernanceUrl(options.path, options.query, options.apiVersion),
    {
      method: options.method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(30_000),
    }
  )

  if (response.status === 204) {
    return { ok: response.ok, status: response.status, body: null }
  }

  const contentType = response.headers.get('content-type') || ''
  const body = contentType.includes('application/json')
    ? ((await response.json().catch(() => null)) as T | null)
    : await response.text().catch(() => null)

  return { ok: response.ok, status: response.status, body }
}

export async function proxyGovernanceRequest(options: {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  query?: URLSearchParams
  body?: unknown
  apiVersion?: string
}): Promise<NextResponse> {
  const token = await getPowerPlatformTokenForUser()

  const response = await fetch(
    buildGovernanceUrl(options.path, options.query, options.apiVersion),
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
