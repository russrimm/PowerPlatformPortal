// GET /api/power-platform/dlp-policies/[policyId]/connector-configurations
// Proxy: GET https://api.bap.microsoft.com/providers/PowerPlatform.Governance/v1/tenants/{tenantId}/policies/{policyId}/policyconnectorconfigurations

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

  if (!policyId || !/^[0-9a-f-]{36}$/i.test(policyId)) {
    return NextResponse.json({ error: 'Invalid policyId' }, { status: 400 })
  }

  const TENANT_ID = session.user?.tenantId
  if (!TENANT_ID) {
    return NextResponse.json({ error: 'Sign in again to establish the account organization.' }, { status: 401 })
  }

  try {
    const data = await cache5min(scopeCacheKey(`dlp-policy-connectors:${policyId}`, session), async () => {
      const token = await getBapTokenForUser()
      const url = `${BAP_API_BASE}/providers/PowerPlatform.Governance/v1/tenants/${TENANT_ID}/policies/${policyId}/policyconnectorconfigurations`
      const apiResp = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      })
      if (!apiResp.ok) {
        const text = await apiResp.text()
        throw new Error(`Connector configs fetch failed (${apiResp.status}): ${text}`)
      }
      return apiResp.json()
    })

    return NextResponse.json(data)
  } catch (err) {
    console.error('[DLP Connector Configs] Error:', err)
    return toClientError(err, { fallback: "Failed to fetch connector configurations", status: 500 })
  }
}
