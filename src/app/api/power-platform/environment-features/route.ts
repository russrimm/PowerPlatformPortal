import { NextRequest, NextResponse } from 'next/server'
import { verifyAuth, UNAUTHORIZED_RESPONSE } from '@/lib/api-auth'
import { toClientError } from '@/lib/api-errors'
import { cache10min } from '@/lib/cache'
import { getPowerPlatformTokenForUser, getBapTokenForUser } from '@/lib/graphClient'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const BAP_BASE = 'https://api.bap.microsoft.com'
const BAP_API_VERSION = '2021-04-01'
const PP_API_BASE = 'https://api.powerplatform.com'
const PP_API_VERSION = '2022-03-01-preview'


/**
 * GET /api/power-platform/environment-features?environmentId={envId}
 *
 * Returns feature metadata for a single Power Platform environment,
 * including Copilot policy assignments from the governance API.
 *
 * Query params:
 *   environmentId  — BAP environment name (e.g. "Default-xxx" or GUID)
 *
 * Falls back gracefully: if the governance policy API is unavailable,
 * copilotPolicies will be an empty array.
 */
export async function GET(req: NextRequest) {
  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()

  const { searchParams } = new URL(req.url)
  const environmentId = searchParams.get('environmentId')?.trim()

  if (!environmentId) {
    return NextResponse.json(
      { error: 'environmentId query parameter is required' },
      { status: 400 }
    )
  }

  try {
    const bapToken = await getBapTokenForUser()

    // Fetch the environment detail from BAP
    const envUrl = `${BAP_BASE}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/${encodeURIComponent(environmentId)}?api-version=${BAP_API_VERSION}&$expand=properties.capacity,properties.addons,properties.linkedEnvironmentMetadata`

    const envRes = await fetch(envUrl, {
      headers: { Authorization: `Bearer ${bapToken}`, Accept: 'application/json' },
    })

    if (!envRes.ok) {
      const errText = await envRes.text()
      return NextResponse.json(
        { error: `Environment not found (${envRes.status})`, details: errText },
        { status: envRes.status }
      )
    }

    const env = await envRes.json()

    // Try to fetch Copilot policy assignments from the governance API
    let copilotPolicies: unknown[] = []
    try {
      const ppToken = await getPowerPlatformTokenForUser()
      const polUrl = `${PP_API_BASE}/governance/environments/${encodeURIComponent(environmentId)}/policyTemplates?api-version=${PP_API_VERSION}`
      const polRes = await fetch(polUrl, {
        headers: { Authorization: `Bearer ${ppToken}`, Accept: 'application/json' },
      })
      if (polRes.ok) {
        const polData = await polRes.json()
        copilotPolicies = polData.value ?? polData.policyTemplates ?? []
      }
    } catch {
      // Non-fatal — governance API may not be accessible with app-only credentials
    }

    // Merge copilot policies into the environment properties
    const enriched = {
      ...env,
      properties: {
        ...(env.properties ?? {}),
        copilotPolicies,
      },
    }

    return NextResponse.json({ value: [enriched] })
  } catch (error) {
    return toClientError(error, {
      fallback: 'Failed to fetch environment features',
      status: 500,
      logPrefix: 'GET /api/power-platform/environment-features',
    })
  }
}
