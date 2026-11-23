import { NextResponse } from 'next/server'

import { getServerTokens } from '@/lib/getServerToken'
import { getPowerPlatformDelegatedToken } from '@/lib/ppToken'

const API_BASE = 'https://api.powerplatform.com'
const API_VERSION = '2022-03-01-preview'

async function getDelegatedToken(): Promise<string> {
  const { accessToken, idToken, refreshToken } = await getServerTokens()
  const token = await getPowerPlatformDelegatedToken({
    userAccessToken: accessToken,
    userIdToken: idToken,
    refreshToken,
  })

  if (!token) {
    throw new Error('Failed to obtain Power Platform delegated token')
  }

  return token
}

export async function proxyAppManagementRequest(options: {
  method: 'GET' | 'POST'
  path: string
  body?: unknown
}): Promise<NextResponse> {
  const token = await getDelegatedToken()
  const separator = options.path.includes('?') ? '&' : '?'
  const url = `${API_BASE}${options.path}${separator}api-version=${API_VERSION}`

  const response = await fetch(url, {
    method: options.method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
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