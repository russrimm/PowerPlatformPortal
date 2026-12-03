import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { getGraphDelegatedToken } from '@/lib/graphClient'
import { getServerTokens } from '@/lib/getServerToken'
import { verifyAuth, UNAUTHORIZED_RESPONSE, requirePermission } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { GraphMePhotoUploadSchema } from '@/lib/schemas/remaining-validation'

/**
 * GET /api/graph/me/photo
 * Returns the current user's profile photo
 */
export async function GET(_request: NextRequest) {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  try {
    const session = await auth()
    
    if (!session?.user?.email) {
      return new NextResponse('Unauthorized', { status: 401 })
    }

    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken) {
      return new NextResponse('No access token available', { status: 401 })
    }

    // Get delegated token for Graph API
    const token = await getGraphDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken ?? undefined,
      refreshToken: refreshToken ?? undefined,
    })

    // Fetch user photo from Microsoft Graph
    const response = await fetch('https://graph.microsoft.com/v1.0/me/photo/$value', {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    })

    if (!response.ok) {
      // User might not have a photo set
      if (response.status === 404) {
        return new NextResponse('No photo found', { status: 404 })
      }
      console.error('[User Photo] Failed to fetch photo:', response.status, response.statusText)
      return new NextResponse('Failed to fetch photo', { status: response.status })
    }

    // Get the image blob
    const photoBlob = await response.blob()
    
    // Return the image with appropriate content type
    return new NextResponse(photoBlob, {
      headers: {
        'Content-Type': response.headers.get('Content-Type') || 'image/jpeg',
        'Cache-Control': 'private, max-age=3600', // The signed-in user's own photo: never share it between users
      },
    })
  } catch (error) {
    console.error('[User Photo] Error:', error)
    return new NextResponse('Internal server error', { status: 500 })
  }
}

/**
 * PUT /api/graph/me/photo
 * Uploads (replaces) the signed-in user's profile photo.
 *
 * Body: raw image bytes. Content-Type must be `image/jpeg`, `image/png`, or
 * `image/gif`. Microsoft Graph re-encodes the image to JPEG server-side.
 *
 * Required permission (delegated): User.ReadWrite (minimum).
 * https://learn.microsoft.com/graph/api/profilephoto-update
 */
const ALLOWED_PHOTO_CONTENT_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
])
export async function PUT(request: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const denied = requirePermission(session, 'portal.read')
  if (denied) return denied

  const contentType = (request.headers.get('content-type') || '').toLowerCase().split(';')[0].trim()
  if (!ALLOWED_PHOTO_CONTENT_TYPES.has(contentType)) {
    return NextResponse.json(
      { error: 'Unsupported image type. Use JPEG, PNG, or GIF.' },
      { status: 415 }
    )
  }

  const bytes = new Uint8Array(await request.arrayBuffer())
  const parsedBody = GraphMePhotoUploadSchema.safeParse({
    contentType,
    byteLength: bytes.byteLength,
  })
  if (!parsedBody.success) {
    if (parsedBody.error.issues.some(issue => issue.path[0] === 'byteLength' && issue.code === 'too_small')) {
      return NextResponse.json({ error: 'Empty request body' }, { status: 400 })
    }
    if (parsedBody.error.issues.some(issue => issue.path[0] === 'byteLength' && issue.code === 'too_big')) {
      return NextResponse.json(
        { error: 'Image exceeds 4 MB maximum' },
        { status: 413 }
      )
    }
    return NextResponse.json(
      { error: 'Unsupported image type. Use JPEG, PNG, or GIF.' },
      { status: 415 }
    )
  }

  try {
    const { accessToken, idToken, refreshToken } = await getServerTokens()
    if (!accessToken) {
      return NextResponse.json({ error: 'No access token available' }, { status: 401 })
    }

    const token = await getGraphDelegatedToken({
      userAccessToken: accessToken,
      userIdToken: idToken ?? undefined,
      refreshToken: refreshToken ?? undefined,
    })

    const response = await fetch('https://graph.microsoft.com/v1.0/me/photo/$value', {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': contentType === 'image/jpg' ? 'image/jpeg' : contentType,
      },
      body: bytes,
    })

    if (!response.ok) {
      const errorText = await response.text()
      console.error('[User Photo PUT] Graph error', response.status, errorText)
      const status = response.status === 403 || response.status === 401 ? response.status : 502
      return NextResponse.json({ error: 'Failed to update photo' }, { status })
    }

    return NextResponse.json({ ok: true })
  } catch (error) {
    return toClientError(error, { fallback: 'Failed to update photo', logPrefix: 'User Photo PUT' })
  }
}
