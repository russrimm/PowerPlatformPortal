/**
 * Organizational Branding Logo API
 * 
 * GET /api/graph/organizational-branding/logo
 * 
 * Fetches the banner logo from organizational branding
 * Returns the logo as base64 data URL for embedding in PowerPoint and dashboard
 * 
 * Documentation: https://learn.microsoft.com/en-us/graph/api/organizationalbranding-get?view=graph-rest-1.0
 */

import { getDelegatedGraphToken } from '@/lib/delegatedGraph'
import { NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache1hour } from '@/lib/cache'
import { toClientError } from '@/lib/api-errors'

export async function GET() {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    const accessToken = await getDelegatedGraphToken()

    // Get organization ID
    const orgRes = await fetch('https://graph.microsoft.com/v1.0/organization?$select=id', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    })

    if (!orgRes.ok) {
      const errorText = await orgRes.text()
      const err = new Error(`Graph API error: ${orgRes.status} - ${errorText}`) as Error & { statusCode?: number }
      err.statusCode = orgRes.status
      throw err
    }

    const orgs = (await orgRes.json()) as { value?: Array<{ id?: string }> }
    const orgId = orgs.value?.[0]?.id
    
    if (!orgId) {
      return NextResponse.json({
        success: true,
        hasLogo: false,
        message: 'No organization data available'
      })
    }

    try {
      // Fetch banner logo as binary data from default localization
      // Use locale '0' for the default organizational branding
      const logoRes = await fetch(
        `https://graph.microsoft.com/v1.0/organization/${orgId}/branding/localizations/0/bannerLogo`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'image/*',
          },
        }
      )

      if (!logoRes.ok) {
        const errText = await logoRes.text()
        const err = new Error(`Graph API error: ${logoRes.status} - ${errText}`) as Error & { statusCode?: number }
        err.statusCode = logoRes.status
        throw err
      }

      const contentType = logoRes.headers.get('content-type') || 'image/png'
      const arrayBuffer = await logoRes.arrayBuffer()
      const buffer = Buffer.from(arrayBuffer)
      
      // Convert to base64
      const base64 = buffer.toString('base64')
      
      // Return as data URL for easy embedding
      const dataUrl = `data:${contentType};base64,${base64}`

      return NextResponse.json({
        success: true,
        hasLogo: true,
        dataUrl,
        contentType,
        size: buffer.length,
      })

    } catch (err: any) {
      // If 404, no logo configured
      if (err.statusCode === 404) {
        return NextResponse.json({
          success: true,
          hasLogo: false,
          message: 'No banner logo configured'
        })
      }
      throw err
    }

  } catch (error: any) {
    console.error('[Logo] Error:', error)
    
    if (error.statusCode === 401) {
      return NextResponse.json(
        {
          error: 'Authentication token expired or invalid — will refresh on next request',
          hasLogo: false
        },
        { status: 401 }
      )
    }

    if (error.statusCode === 403) {
      return NextResponse.json(
        { 
          error: 'Forbidden: Insufficient permissions to read organizational branding',
          hasLogo: false
        },
        { status: 403 }
      )
    }

    return toClientError(error, { fallback: "Internal server error", status: 500, extra: { hasLogo: false } })
  }
}
