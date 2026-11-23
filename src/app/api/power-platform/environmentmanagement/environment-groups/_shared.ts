import { NextResponse } from 'next/server'
import { z } from 'zod'

import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'

export const API_BASE = 'https://api.powerplatform.com'
export const API_VERSION = '2022-03-01-preview'

export const NonEmptyStringSchema = z.string().trim().min(1)

export const EnvironmentGroupWriteSchema = z
  .object({
    id: z.string().trim().optional(),
    displayName: z.string().trim().optional(),
    description: z.string().trim().optional(),
    parentGroupId: z.string().trim().optional(),
    childrenGroupIds: z.array(z.string().trim()).optional(),
  })
  .passthrough()

async function getEnvironmentGroupsToken(): Promise<string> {
  const { accessToken, idToken, refreshToken } = await getServerTokens()
  const hasAnyToken = !!(accessToken || idToken || refreshToken)

  if (!hasAnyToken) {
    throw new Error('PP_DELEGATED_TOKEN_MISSING')
  }

  try {
    const delegatedToken = await getPowerPlatformDelegatedToken({
      userAccessToken: accessToken ?? undefined,
      userIdToken: idToken ?? undefined,
      refreshToken: refreshToken ?? undefined,
    })

    if (!delegatedToken) {
      throw new Error('PP_DELEGATED_TOKEN_ACQUIRE_FAILED')
    }

    return delegatedToken
  } catch {
    throw new Error('PP_DELEGATED_TOKEN_ACQUIRE_FAILED')
  }
}

export async function proxyEnvironmentGroupsRequest(options: {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  path: string
  body?: unknown
}): Promise<NextResponse> {
  let token: string
  try {
    token = await getEnvironmentGroupsToken()
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message === 'PP_DELEGATED_TOKEN_MISSING' || message === 'PP_DELEGATED_TOKEN_ACQUIRE_FAILED') {
      return NextResponse.json(
        {
          error: 'Power Platform delegated authentication is required. Please sign out and sign in again.',
          signInUrl: '/api/auth/signin',
          status: 401,
        },
        { status: 401 }
      )
    }

    throw error
  }
  const separator = options.path.includes('?') ? '&' : '?'
  const url = `${API_BASE}${options.path}${separator}api-version=${API_VERSION}`

  const response = await fetch(url, {
    method: options.method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'x-ms-client-request-id': crypto.randomUUID(),
      'x-ms-correlation-id': crypto.randomUUID(),
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  })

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

  if (response.status === 204) {
    return new NextResponse(null, { status: 204 })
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
