/**
 * Dataverse canvasapps enrichment route
 * Fetches additional metadata for a canvas app from the Dataverse canvasapps entity set.
 *
 * Entity reference: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/canvasapp?view=dataverse-latest
 *
 * @route GET /api/power-platform/dataverse/canvasapps?instanceUrl={url}&canvasappid={id}
 */

import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { NextRequest, NextResponse } from 'next/server'
import { cache10min, generateCacheKey, scopeCacheKey } from '@/lib/cache'
import { isValidDataverseUrl } from '@/lib/validators'
import { toClientError } from '@/lib/api-errors'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// Fields sourced from the official Dataverse canvasapp entity schema
const SELECT_FIELDS = [
  'canvasappid',
  'name',
  'displayname',
  'status',              // 0=Draft, 1=Published
  'appversion',          // current version
  'publishedappversion', // version at last publish
  'publisher',           // publisher name
  'description',
  'ismanaged',           // part of managed solution
  'iscdsupgraded',       // uses Dataverse (CDS-upgraded)
  'bypassconsent',       // bypasses consent — security-relevant
  'isfeaturedapp',       // shown as featured in catalog
  'isheroapp',           // shown as hero app
  'createdon',
  'modifiedon',
  'createdbyclientversion', // Power Apps Studio version
  'minappversion',          // minimum runtime version required
  'solutionid',             // solution GUID this app belongs to
  'appopenuriwebsite',      // URL to open in browser
  'documenturi',            // app package URI
].join(',')

export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { searchParams } = new URL(req.url)
  const instanceUrl = searchParams.get('instanceUrl')
  const canvasappid = searchParams.get('canvasappid')

  if (!instanceUrl) {
    return NextResponse.json({ error: 'Missing instanceUrl parameter' }, { status: 400 })
  }
  if (!isValidDataverseUrl(instanceUrl)) {
    return NextResponse.json({ error: 'Invalid instanceUrl. Expected canonical Dataverse URL.' }, { status: 400 })
  }
  if (!canvasappid) {
    return NextResponse.json({ error: 'Missing canvasappid parameter' }, { status: 400 })
  }

  // Basic GUID format validation
  if (!/^[0-9a-f-]{32,36}$/i.test(canvasappid)) {
    return NextResponse.json({ error: 'Invalid canvasappid format' }, { status: 400 })
  }

  try {
    const data = await cache10min(
      scopeCacheKey(generateCacheKey('pp:canvasapps', { instanceUrl, canvasappid }), session),
      async () => {
        const token = await getDataverseTokenForUser(instanceUrl)
        if (!token) {
          throw Object.assign(new Error('Failed to acquire Dataverse token'), { statusCode: 401 })
        }

        const base = instanceUrl.replace(/\/$/, '')
        const url = `${base}/api/data/v9.2/canvasapps(${canvasappid})?$select=${SELECT_FIELDS}`

        const res = await fetch(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            'OData-MaxVersion': '4.0',
            'OData-Version': '4.0',
            Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"',
          },
        })

        if (res.status === 404) {
          throw Object.assign(new Error('Not found'), { statusCode: 404 })
        }

        if (!res.ok) {
          const text = await res.text()
          console.error('[canvasapps route] Dataverse error', res.status, text)
          throw Object.assign(new Error(`Dataverse returned ${res.status}`), { statusCode: res.status, details: text })
        }

        return res.json()
      }
    )

    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'private, max-age=120' },
    })
  } catch (err: any) {
    if (err.statusCode === 404) {
      return NextResponse.json(null, { status: 404 })
    }
    if (err.statusCode === 401) {
      return toClientError(err, { fallback: 'Request failed', status: 401 })
    }
    console.error('[canvasapps route] error', err)
    return toClientError(err, { fallback: "Request failed" })
  }
}
