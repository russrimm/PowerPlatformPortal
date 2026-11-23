import { NextResponse } from 'next/server'
import { FORBIDDEN_RESPONSE, isAdmin, UNAUTHORIZED_RESPONSE, verifyAuth } from '@/lib/api-auth'
import { getDataverseTokenForUser } from '@/lib/dataverseToken'
import { getBapTokenForUser } from '@/lib/graphClient'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const CLIENT_ID = process.env.DATAVERSE_CLIENT_ID || process.env.AZURE_CLIENT_ID
const CLIENT_SECRET = process.env.DATAVERSE_CLIENT_SECRET || process.env.AZURE_CLIENT_SECRET
const TENANT_ID = process.env.DATAVERSE_TENANT_ID || process.env.AZURE_TENANT_ID

export async function GET() {
  // This endpoint enumerates every Power Platform environment and every bot in the
  // tenant, and echoes raw upstream error bodies. That is a tenant-wide recon
  // primitive, so it follows the same gate as the other debug routes: disabled in
  // production unless explicitly enabled, and admin-only everywhere else.
  if (process.env.NODE_ENV === 'production' && process.env.ENABLE_DEBUG_ENDPOINTS !== '1') {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const session = await verifyAuth()
  if (!session) return UNAUTHORIZED_RESPONSE()
  if (!isAdmin(session)) return FORBIDDEN_RESPONSE()

  const steps: Record<string, unknown> = {}

  // Step 1: which env vars are set?
  steps.config = {
    tenantId: TENANT_ID ? `${TENANT_ID!.slice(0, 8)}…` : '❌ MISSING',
    clientId: CLIENT_ID ? `${CLIENT_ID!.slice(0, 8)}…` : '❌ MISSING',
    clientSecret: CLIENT_SECRET ? '✅ set' : '❌ MISSING',
    usedVars: {
      DATAVERSE_CLIENT_ID: !!process.env.DATAVERSE_CLIENT_ID,
      AZURE_CLIENT_ID: !!process.env.AZURE_CLIENT_ID,
      DATAVERSE_CLIENT_SECRET: !!process.env.DATAVERSE_CLIENT_SECRET,
      AZURE_CLIENT_SECRET: !!process.env.AZURE_CLIENT_SECRET,
      DATAVERSE_TENANT_ID: !!process.env.DATAVERSE_TENANT_ID,
      AZURE_TENANT_ID: !!process.env.AZURE_TENANT_ID,
    },
  }

  // Step 2: acquire a delegated PowerApps Service token for the BAP endpoint
  let bapToken: string | null = null
  try {
    bapToken = await getBapTokenForUser()
    steps.bapToken = '✅ acquired'
  } catch (e) {
    steps.bapToken = { exception: String(e) }
  }

  if (!bapToken) {
    return NextResponse.json({ steps, stopped: 'BAP token failed — check config above' })
  }

  // Step 3: list environments
  let envs: Array<{ environmentId: string; displayName: string; instanceUrl: string }> = []
  try {
    const envRes = await fetch(
      'https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=2021-04-01',
      { headers: { Authorization: `Bearer ${bapToken}`, Accept: 'application/json' } }
    )
    const envBody = await envRes.json() as Record<string, unknown>
    if (envRes.ok) {
      const all = (envBody.value as Array<{ name: string; properties: { displayName: string; linkedEnvironmentMetadata?: { instanceUrl: string } } }>) ?? []
      envs = all
        .filter((e) => !!e.properties.linkedEnvironmentMetadata?.instanceUrl)
        .map((e) => ({
          environmentId: e.name,
          displayName: e.properties.displayName,
          instanceUrl: e.properties.linkedEnvironmentMetadata!.instanceUrl.replace(/\/$/, ''),
        }))
      steps.environments = {
        total: all.length,
        withDataverse: envs.length,
        list: envs.map((e) => ({ id: e.environmentId, name: e.displayName, url: e.instanceUrl })),
      }
    } else {
      steps.environments = { status: envRes.status, body: envBody }
    }
  } catch (e) {
    steps.environments = { exception: String(e) }
  }

  if (envs.length === 0) {
    return NextResponse.json({ steps, stopped: 'No environments found — SP may lack Power Platform Admin or Environment Admin role' })
  }

  // Step 4: fan-out — test every Dataverse environment (same logic as the agents route)
  const select = 'botid,name,schemaname,runtimeprovider,publishedon,statecode,statuscode,createdon,modifiedon'
  const envResults = await Promise.allSettled(
    envs.map(async (env) => {
      const dvToken = await getDataverseTokenForUser(env.instanceUrl)
      if (!dvToken) return { env: env.displayName, url: env.instanceUrl, status: 'token_failed', bots: 0 }

      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 10000)
      try {
        const botsRes = await fetch(
          `${env.instanceUrl}/api/data/v9.2/bots?$select=${select}&$top=50`,
          {
            headers: { Authorization: `Bearer ${dvToken}`, Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' },
            signal: controller.signal,
          }
        )
        clearTimeout(timeout)
        if (!botsRes.ok) {
          const errBody = await botsRes.text()
          return { env: env.displayName, url: env.instanceUrl, status: `http_${botsRes.status}`, bots: 0, error: errBody.slice(0, 200) }
        }
        const body = await botsRes.json() as { value?: Array<{ botid: string; name: string }> }
        const bots = body.value ?? []
        return { env: env.displayName, url: env.instanceUrl, status: 'ok', bots: bots.length, names: bots.map((b) => b.name) }
      } catch (e) {
        clearTimeout(timeout)
        return { env: env.displayName, url: env.instanceUrl, status: 'exception', bots: 0, error: String(e) }
      }
    })
  )

  const envSummary = envResults.map((r) =>
    r.status === 'fulfilled' ? r.value : { env: '?', status: 'rejected', error: String(r.reason), bots: 0 }
  )
  const totalBotsFound = envSummary.reduce((s, e) => s + (e.bots ?? 0), 0)
  steps.allEnvsTest = { totalBotsFound, envs: envSummary }

  return NextResponse.json({ steps })
}
