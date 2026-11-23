// API route for listing Power Platform DLP Policies
// GET https://api.bap.microsoft.com/providers/PowerPlatform.Governance/v1/policies?$top=100
//
// API Reference (related):
// https://learn.microsoft.com/en-us/rest/api/power-platform/governance/rule-based-policies/list-rule-based-policies

import { NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { cache10min, scopeCacheKey } from '@/lib/cache'
import { getBapTokenForUser } from '@/lib/graphClient'
import { toClientError } from '@/lib/api-errors'

const POWER_PLATFORM_API_BASE = 'https://api.bap.microsoft.com'
const CLIENT_ID = process.env.AZURE_CLIENT_ID
const CLIENT_SECRET = process.env.AZURE_CLIENT_SECRET
const TENANT_ID = process.env.AZURE_TENANT_ID

// (removed unused MOCK_DLP_POLICIES sample)

export async function GET() {
  // Verify authentication
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  try {
    if (!CLIENT_ID || !CLIENT_SECRET || !TENANT_ID) {
      return NextResponse.json({ error: 'Configuration error', details: 'Missing required env vars (AZURE_CLIENT_ID / AZURE_CLIENT_SECRET / AZURE_TENANT_ID)' }, { status: 500 })
    }

    const data = await cache10min(scopeCacheKey('power-platform:dlp-policies', session), async () => {
      const access_token = await getBapTokenForUser()
      if (!access_token) throw new Error('No access token returned')

      const url = `${POWER_PLATFORM_API_BASE}/providers/PowerPlatform.Governance/v1/policies?$top=100`
      const apiResp = await fetch(url, {
        headers: { 'Authorization': `Bearer ${access_token}`, 'Accept': 'application/json' }
      })
      if (!apiResp.ok) {
        const text = await apiResp.text()
        throw new Error(`DLP policies fetch failed: ${text}`)
      }
      const result = await apiResp.json()
      return Array.isArray(result?.value) ? result : { value: result?.value || [] }
    })
    return NextResponse.json(data)
  } catch (err) {
    console.error('DLP Policies API error', err)
    return toClientError(err, { fallback: "Unhandled server error", status: 500 })
  }
}
