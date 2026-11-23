/**
 * Session Debug Endpoint
 * Helps diagnose authentication issues in hosted environments
 */

import { NextResponse } from 'next/server'
import { FORBIDDEN_RESPONSE, isAdmin, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'

export async function GET() {
  try {
    if (process.env.NODE_ENV === 'production' && process.env.ENABLE_DEBUG_ENDPOINTS !== '1') {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
    }

    const session = await verifyAuth()
    if (!session) return UNAUTHORIZED_RESPONSE()
    if (!isAdmin(session)) return FORBIDDEN_RESPONSE()
    
    const debugInfo = {
      hasSession: !!session,
      hasUser: !!session?.user,
      // Do NOT echo userEmail or sessionKeys — this endpoint is for operators
      // verifying configuration, not for enumerating session contents.
      environment: {
        nodeEnv: process.env.NODE_ENV,
        hasAuthSecret: !!process.env.AUTH_SECRET,
        hasNextAuthSecret: !!process.env.NEXTAUTH_SECRET,
        hasAuthUrl: !!(process.env.AUTH_URL || process.env.NEXTAUTH_URL),
        hasClientId: !!(process.env.AUTH_AZURE_AD_CLIENT_ID || process.env.AZURE_CLIENT_ID),
        hasClientSecret: !!(process.env.AUTH_AZURE_AD_CLIENT_SECRET || process.env.AZURE_CLIENT_SECRET)
      }
    }
    
    return NextResponse.json(debugInfo)
  } catch (error) {
    // `toClientError` echoes message/stack only outside production, so this
    // endpoint no longer leaks a stack trace when ENABLE_DEBUG_ENDPOINTS is on
    // in a hosted environment.
    return toClientError(error, { fallback: 'Session diagnostics failed', logPrefix: 'Session Debug' })
  }
}
