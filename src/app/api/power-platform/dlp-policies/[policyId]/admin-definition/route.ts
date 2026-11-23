// GET /api/power-platform/dlp-policies/[policyId]/admin-definition
// Proxy: GET https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/dataPolicies/{policyName}?api-version=2016-11-01

import { NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache5min, scopeCacheKey } from '@/lib/cache'
import { getBapTokenForUser } from '@/lib/graphClient'
import { toClientError } from '@/lib/api-errors'

const BAP_API_BASE = 'https://api.bap.microsoft.com'

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ policyId: string }> }
) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { policyId } = await params

  // Allow alphanumeric, hyphens, underscores — policy names are typically GUIDs
  if (!policyId || !/^[a-zA-Z0-9_-]{1,100}$/.test(policyId)) {
    return NextResponse.json({ error: 'Invalid policyId' }, { status: 400 })
  }

  try {
    const data = await cache5min(scopeCacheKey(`dlp-policy-admin:${policyId}`, session), async () => {
      const token = await getBapTokenForUser()
      const url = `${BAP_API_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/dataPolicies/${encodeURIComponent(policyId)}?api-version=2016-11-01`
      const apiResp = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      })
      // 404 means the policy doesn't exist in the 2016 admin API — return null gracefully
      if (apiResp.status === 404) {
        return null
      }
      if (!apiResp.ok) {
        const text = await apiResp.text()
        throw new Error(`Admin DLP policy fetch failed (${apiResp.status}): ${text}`)
      }
      return apiResp.json()
    })

    // Return 200 with null body when not found — the page handles this gracefully
    return NextResponse.json(data ?? null)
  } catch (err) {
    console.error('[DLP Admin Definition] Error:', err)
    return toClientError(err, { fallback: "Failed to fetch admin DLP policy definition", status: 500 })
  }
}
