/**
 * Server-side helper to get access tokens from JWT
 * This avoids storing large tokens in session cookies which causes 431 errors
 */

import { auth } from './auth'
import { cookies } from 'next/headers'
import { tokenStore } from './tokenStore'
import { getSessionCookieCandidates } from './authCookies'
import { hasCurrentSessionAuthBinding } from './sessionAuthBinding'
import type { SessionAuthBinding } from './sessionAuthBinding'
import { logger } from '@/lib/logger'

function readSessionCookieValue(cookieStore: Awaited<ReturnType<typeof cookies>>): string | null {
  for (const name of getSessionCookieCandidates()) {
    const value = cookieStore.get(name)?.value
    if (value) return value
  }
  return null
}

/**
 * Verifying JWT decoder. The previous implementation used `JSON.parse(base64-decode(part[1]))`,
 * which treated the cookie as a trusted claims bag based on cookie presence alone — a defense-
 * in-depth violation. We now verify HS256 with the same AUTH_SECRET used to sign in the
 * auth.ts JWT encode callback. Any tampered or unsigned token returns null and the caller
 * treats the session as missing.
 */
async function decodeVerifiedJwt(token: string): Promise<Record<string, unknown> | null> {
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET
  if (!secret) {
    logger.error('[getServerToken] AUTH_SECRET not configured — cannot verify session JWT')
    return null
  }
  try {
    const jwt = await import('jsonwebtoken')
    const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] })
    if (decoded && typeof decoded === 'object' && !('value' in decoded)
      && !decoded.error && hasCurrentSessionAuthBinding(decoded)) return decoded
    return null
  } catch {
    // Invalid signature, expired, or malformed — treat as no session.
    logger.warn('[getServerToken] JWT verification failed')
    return null
  }
}

export async function getServerAccessToken(): Promise<string | null> {
  const session = await auth()
  if (!session?.user || session.error) return null

  const cookieStore = await cookies()
  const sessionToken = readSessionCookieValue(cookieStore)
  if (!sessionToken) return null

  const payload = await decodeVerifiedJwt(sessionToken)
  if (!payload) return null
  return (payload.accessToken as string | undefined) || null
}

export async function getServerIdToken(): Promise<string | null> {
  const session = await auth()
  if (!session?.user || session.error) return null

  const cookieStore = await cookies()
  const sessionToken = readSessionCookieValue(cookieStore)
  if (!sessionToken) return null

  const payload = await decodeVerifiedJwt(sessionToken)
  if (!payload) return null
  return (payload.idToken as string | undefined) || null
}

export async function getServerRefreshToken(): Promise<string | null> {
  const session = await auth()
  if (!session?.user || session.error) return null

  const cookieStore = await cookies()
  const sessionToken = readSessionCookieValue(cookieStore)
  if (!sessionToken) return null

  const payload = await decodeVerifiedJwt(sessionToken)
  if (!payload) return null
  return (payload.refreshToken as string | undefined) || null
}

/**
 * Get all tokens at once for efficiency
 */
export async function getServerTokens(): Promise<{
  accessToken: string | null
  idToken: string | null
  refreshToken: string | null
  authProvider: string | null
  authBinding?: SessionAuthBinding
}> {
  const session = await auth()
  if (!session?.user || session.error) {
    return { accessToken: null, idToken: null, refreshToken: null, authProvider: null }
  }

  const cookieStore = await cookies()
  const sessionToken = readSessionCookieValue(cookieStore)
  if (!sessionToken) {
    return { accessToken: null, idToken: null, refreshToken: null, authProvider: null }
  }

  const payload = await decodeVerifiedJwt(sessionToken)
  if (!payload) {
    return { accessToken: null, idToken: null, refreshToken: null, authProvider: null }
  }

  // Check if tokens are in JWT payload (legacy)
  if (payload.accessToken) {
    return {
      accessToken: (payload.accessToken as string) || null,
      idToken: (payload.idToken as string | undefined) || null,
      refreshToken: (payload.refreshToken as string | undefined) || null,
      authProvider: (payload.authProvider as string | undefined) || null,
    }
  }

  // Retrieve from server-side token store (current method)
  const jti = payload.jti as string | undefined
  if (jti) {
    const tokens = await tokenStore.get(jti)
    if (tokens && tokens.authProvider === payload.authProvider && tokens.accessToken
      && JSON.stringify(tokens.authBinding) === JSON.stringify(payload.authBinding)) {
      return {
        accessToken: tokens.accessToken || null,
        idToken: tokens.idToken || null,
        refreshToken: tokens.refreshToken || null,
        authProvider: tokens.authProvider || null,
        authBinding: tokens.authBinding,
      }
    } else {
      console.warn('[getServerTokens] No tokens found in store; user may need to sign in again')
    }
  } else {
    console.warn('[getServerTokens] No jti in JWT payload')
  }

  return { accessToken: null, idToken: null, refreshToken: null, authProvider: null }
}
