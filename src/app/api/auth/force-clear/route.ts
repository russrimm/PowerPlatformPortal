import { cookies } from 'next/headers'
import { NextRequest, NextResponse } from 'next/server'
import { getAuthCleanupCookieNames } from '@/lib/authCookies'
import { isSameOriginRequest } from '@/lib/csrf'

export async function GET() {
  // SECURITY: do not allow GET-triggered cookie clearing — CSRF-able via <img>/<link>.
  return NextResponse.json({ error: 'Method Not Allowed' }, { status: 405 })
}

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'Cross-origin request rejected' }, { status: 403 })
  }

  const cookieStore = await cookies()
  const response = NextResponse.json({ ok: true })

  for (const name of getAuthCleanupCookieNames()) {
    cookieStore.delete(name)
    response.cookies.set(name, '', {
      path: '/',
      expires: new Date(0),
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 0,
    })
  }

  return response
}
